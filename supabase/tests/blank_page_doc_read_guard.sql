-- Run after 20261211000000_blank_page_doc_read_guard.sql in the disposable production
-- fixture, never production. Calls the read functions directly, as a client holding an
-- account token or only the publishable key could.
\set ON_ERROR_STOP on
do $$
declare f record;
begin
  if to_regprocedure('blank.get_page_doc(uuid,bigint)') is not null
    or to_regprocedure('blank.get_page_link_doc(uuid,text,text,text,bigint)') is not null then
    raise exception 'an unguarded read function remains';
  end if;
  for f in select oid, proname, prosecdef, proconfig, proowner from pg_proc where pronamespace = 'blank'::regnamespace
      and proname in ('assert_crdt_reader', 'get_page_doc', 'get_page_link_doc') loop
    if not f.prosecdef or pg_get_userbyid(f.proowner) <> 'postgres' or not ('search_path=""' = any(f.proconfig)) then
      raise exception 'unsafe function configuration: %', f.proname;
    end if;
    if has_function_privilege('anon', f.oid, 'EXECUTE') <> (f.proname = 'get_page_link_doc') then
      raise exception 'unexpected anon grant on %', f.proname;
    end if;
    if has_function_privilege('authenticated', f.oid, 'EXECUTE') <> (f.proname <> 'assert_crdt_reader') then
      raise exception 'unexpected authenticated grant on %', f.proname;
    end if;
  end loop;
end $$;

begin;
insert into blank.crdt_worker_keys (key_hash) values (sha256(convert_to('guard-test-worker-key', 'UTF8')));
-- A document written before the guard: its log still holds an update.
insert into blank.pages (id, user_id, title, content, revision, change_seq, crdt_enabled, crdt_seq) values
  ('00000000-0000-0000-0000-000000000200', '00000000-0000-0000-0000-000000000001', 'guarded', 'guarded', 1, 0, true, 1),
  ('00000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000001', 'plain', 'plain', 1, 0, false, 0);
insert into blank.page_docs (page_id, state) values ('00000000-0000-0000-0000-000000000200', '\x00');
insert into blank.page_doc_updates (page_id, seq, doc_update, author_id) values
  ('00000000-0000-0000-0000-000000000200', 1, '\x0102', '00000000-0000-0000-0000-000000000001');
insert into blank.page_shares (page_id, email, role, created_by) values
  ('00000000-0000-0000-0000-000000000200', 'viewer@example.com', 'view', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000200', 'editor@example.com', 'edit', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000201', 'viewer@example.com', 'view', '00000000-0000-0000-0000-000000000001');
insert into blank.usernames (user_id, username, slug) values
  ('00000000-0000-0000-0000-000000000001', 'Guard Owner', 'guard-owner');
insert into blank.page_slugs (page_id, user_id, slug) values
  ('00000000-0000-0000-0000-000000000200', '00000000-0000-0000-0000-000000000001', 'guarded');
insert into blank.page_links (page_id, role, created_by) values
  ('00000000-0000-0000-0000-000000000200', 'view', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000200', 'edit', '00000000-0000-0000-0000-000000000001');

set local role authenticated;
do $$
declare
  owner_id text := '00000000-0000-0000-0000-000000000001';
  outsider_id text := '00000000-0000-0000-0000-000000000003';
  viewer_id text := '00000000-0000-0000-0000-000000000004';
  editor_id text := '00000000-0000-0000-0000-000000000005';
  page_id uuid := '00000000-0000-0000-0000-000000000200';
  k text := 'guard-test-worker-key';
  bad_key text;
  who text;
  result jsonb;
begin
  -- The owner reads the log directly, and so does a previous Worker acting for the owner.
  perform set_config('request.jwt.claim.sub', owner_id, true);
  result := blank.get_page_doc(page_id, 0);
  if jsonb_array_length(result->'updates') <> 1 then raise exception 'owner read failed: %', result; end if;

  foreach who in array array[viewer_id, editor_id] loop
    perform set_config('request.jwt.claim.sub', who, true);
    begin perform blank.get_page_doc(page_id, 0); raise exception 'recipient read without a key: %', who;
    exception when sqlstate 'PT503' then null; end;
    foreach bad_key in array array[null, '', 'wrong-key', 'guard-test-worker-key '] loop
      begin perform blank.get_page_doc(page_id, 0, bad_key); raise exception 'recipient read with a bad key: %', who;
      exception when sqlstate 'PT503' then null; end;
    end loop;
    result := blank.get_page_doc(page_id, 0, k);
    if jsonb_array_length(result->'updates') <> 1 then raise exception 'Worker read failed: %', result; end if;
  end loop;

  -- A page without a document has no history, so no key is needed to learn that.
  perform set_config('request.jwt.claim.sub', viewer_id, true);
  result := blank.get_page_doc('00000000-0000-0000-0000-000000000201', 0);
  if (result->>'enabled')::boolean then raise exception 'plain page read failed: %', result; end if;

  -- The key grants no access of its own.
  perform set_config('request.jwt.claim.sub', outsider_id, true);
  begin perform blank.get_page_doc(page_id, 0, k); raise exception 'outsider read a document';
  exception when sqlstate 'PT404' then null; end;
end $$;
reset role;

set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare
  page_id uuid := '00000000-0000-0000-0000-000000000200';
  k text := 'guard-test-worker-key';
  access text;
  result jsonb;
begin
  foreach access in array array['view', 'edit'] loop
    begin
      perform blank.get_page_link_doc(page_id, access, 'guard-owner', 'guarded', 0);
      raise exception 'link read without a key: %', access;
    exception when sqlstate 'PT503' then null; end;
    begin
      perform blank.get_page_link_doc(page_id, access, 'guard-owner', 'guarded', 0, 'wrong-key');
      raise exception 'link read with a bad key: %', access;
    exception when sqlstate 'PT503' then null; end;
    result := blank.get_page_link_doc(page_id, access, 'guard-owner', 'guarded', 0, k);
    if jsonb_array_length(result->'updates') <> 1 then raise exception 'Worker link read failed: %', result; end if;
  end loop;
  begin
    perform blank.get_page_link_doc(page_id, 'view', 'guard-owner', 'not-shared', 0, k);
    raise exception 'an unshared path was read';
  exception when sqlstate 'PT404' then null; end;
end $$;
rollback;
