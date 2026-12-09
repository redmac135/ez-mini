-- Run after 20261210000000_blank_page_links.sql in the disposable production fixture.
\set ON_ERROR_STOP on
do $$ begin
  if not has_schema_privilege('anon', 'blank', 'USAGE') then raise exception 'anon cannot access link RPC schema'; end if;
end $$;
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000009', 'owner@example.com', now()),
  ('00000000-0000-0000-0000-000000000008', 'second@example.com', now())
on conflict (id) do nothing;
insert into blank.pages (id, user_id, title, content, revision, change_seq, crdt_enabled) values
  ('00000000-0000-0000-0000-000000000100', '00000000-0000-0000-0000-000000000009', 'Shared', 'shared text', 1, 0, true),
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000009', 'Other', 'other text', 1, 0, true),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000008', 'Second', 'second text', 1, 0, true);
insert into blank.page_docs (page_id, state) values
  ('00000000-0000-0000-0000-000000000100', '\x00'),
  ('00000000-0000-0000-0000-000000000101', '\x00'),
  ('00000000-0000-0000-0000-000000000102', '\x00');
insert into blank.crdt_worker_keys (key_hash) values (sha256(convert_to('links-test-worker-key', 'UTF8')))
on conflict do nothing;

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000009', true);
do $$
declare v jsonb;
begin
  v := blank.claim_username('Bob Marley');
  if v->>'slug' <> 'bob-marley' or (v->>'claimed')::boolean is not true then raise exception 'first username claim failed: %', v; end if;
  v := blank.check_username('BOB-MARLEY');
  if (v->>'available')::boolean is not true or v->>'slug' <> 'bob-marley' then raise exception 'same-account normalized username check failed: %', v; end if;
  v := blank.set_page_slug('00000000-0000-0000-0000-000000000100', 'A Page');
  if v->>'slug' <> 'a-page' then raise exception 'page slug normalization failed: %', v; end if;
  v := blank.check_page_slug('00000000-0000-0000-0000-000000000101', 'A-Page');
  if (v->>'available')::boolean is not false then raise exception 'page slug conflict was not detected: %', v; end if;
  v := blank.create_page_link('00000000-0000-0000-0000-000000000100', 'view');
  v := blank.create_page_link('00000000-0000-0000-0000-000000000100', 'edit');
  if v->>'username_slug' <> 'bob-marley' or v->>'page_slug' <> 'a-page' then raise exception 'edit URL setup failed: %', v; end if;
  v := blank.list_page_links('00000000-0000-0000-0000-000000000100');
  if jsonb_array_length(v->'links') <> 2 then raise exception 'owner could not list active links: %', v; end if;
  if exists (select 1 from jsonb_array_elements(v->'links') as items(link) where items.link ? 'token') then raise exception 'link listing exposed a token'; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000008', true);
do $$
declare v jsonb;
begin
  v := blank.claim_username('BOB-MARLEY');
  if (v->>'claimed')::boolean is not false or v->>'slug' <> 'bob-marley' then raise exception 'normalized username collision was not rejected: %', v; end if;
  v := blank.set_page_slug('00000000-0000-0000-0000-000000000102', 'A Page');
  if v->>'slug' <> 'a-page' then raise exception 'same slug should be allowed under a different username: %', v; end if;
  begin
    perform blank.list_page_links('00000000-0000-0000-0000-000000000100');
    raise exception 'another user listed page links';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.create_page_link('00000000-0000-0000-0000-000000000100', 'view');
    raise exception 'another user created a public link';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.revoke_page_link('00000000-0000-0000-0000-000000000100', 'view');
    raise exception 'another user revoked a public link';
  exception when sqlstate 'PT404' then null; end;
end $$;
commit;

-- Public resolution is deliberately guessable, but active roles are required and no owner ID is returned.
begin;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare v jsonb; v_page uuid := '00000000-0000-0000-0000-000000000100';
begin
  v := blank.resolve_page_link('bob-marley', 'a-page', 'view');
  if v->>'page_id' <> v_page::text or v->>'role' <> 'view' or v ? 'owner_id' then
    raise exception 'view URL did not resolve to only its page: %', v;
  end if;
  v := blank.get_page_link_doc(v_page, 'view', 'bob-marley', 'a-page', 0);
  if v->>'role' <> 'view' or v->>'page_id' <> v_page::text then raise exception 'view document isolation failed: %', v; end if;
  v := blank.resolve_page_link('bob-marley', 'a-page', 'edit');
  if v->>'role' <> 'edit' then raise exception 'active edit URL did not resolve: %', v; end if;
  begin
    perform blank.resolve_page_link('bob-marley', 'not-shared', 'view');
    raise exception 'an unshared page resolved';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.get_page_link_doc('00000000-0000-0000-0000-000000000101', 'view', 'bob-marley', 'a-page', 0);
    raise exception 'a public URL read another page';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.append_page_link_update(v_page, 'view', 'bob-marley', 'a-page', 'AA==', 41, 'Mango', 'links-test-worker-key');
    raise exception 'view URL appended an update';
  exception when sqlstate '22023' then null; end;
  v := blank.append_page_link_update(v_page, 'edit', 'bob-marley', 'a-page', 'AA==', 42, 'Mango', 'links-test-worker-key');
  if v->>'seq' <> '1' then raise exception 'edit URL append failed: %', v; end if;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from blank.page_doc_updates where page_id = '00000000-0000-0000-0000-000000000100' and author_id is null and author_label = 'Mango') then
    raise exception 'anonymous fruit attribution was not retained';
  end if;
end $$;
rollback;

-- Changing a slug invalidates its previous vanity path; revocation invalidates all roles immediately.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000009', true);
do $$ declare v jsonb; begin
  v := blank.create_page_link('00000000-0000-0000-0000-000000000100', 'edit');
  if v->>'role' <> 'edit' then raise exception 'edit link setup failed'; end if;
  perform blank.set_page_slug('00000000-0000-0000-0000-000000000100', 'new-page-name');
  perform blank.revoke_page_link('00000000-0000-0000-0000-000000000100', 'edit');
end $$;
reset role;
set local role anon;
do $$ begin
  begin
    perform blank.resolve_page_link('bob-marley', 'a-page', 'view');
    raise exception 'old page slug remained valid';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.resolve_page_link('bob-marley', 'new-page-name', 'edit');
    raise exception 'revoked edit role remained valid';
  exception when sqlstate 'PT404' then null; end;
  if blank.resolve_page_link('bob-marley', 'new-page-name', 'view')->>'role' <> 'view' then
    raise exception 'active view role did not follow the changed page slug';
  end if;
end $$;
rollback;

-- A visitor who already resolved a path cannot keep reading or writing the document through it
-- once the owner changes the page slug or username, or revokes that role.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000009', true);
do $$ begin
  perform blank.create_page_link('00000000-0000-0000-0000-000000000100', 'edit');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$ declare v_page uuid := '00000000-0000-0000-0000-000000000100'; begin
  if blank.get_page_link_doc(v_page, 'edit', 'bob-marley', 'a-page', 0)->>'role' <> 'edit' then
    raise exception 'current edit path could not read its document';
  end if;
  if blank.append_page_link_update(v_page, 'edit', 'bob-marley', 'a-page', 'AA==', 50, 'Mango', 'links-test-worker-key')->>'seq' is null then
    raise exception 'current edit path could not append';
  end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000009', true);
do $$ begin
  perform blank.set_page_slug('00000000-0000-0000-0000-000000000100', 'renamed-page');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$ declare v_page uuid := '00000000-0000-0000-0000-000000000100'; begin
  begin
    perform blank.get_page_link_doc(v_page, 'edit', 'bob-marley', 'a-page', 0);
    raise exception 'old page slug still read the document';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.append_page_link_update(v_page, 'edit', 'bob-marley', 'a-page', 'AA==', 51, 'Mango', 'links-test-worker-key');
    raise exception 'old page slug still appended an update';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.project_page_link_doc(v_page, 'edit', 'bob-marley', 'a-page', 1, 'stale', 'Stale', 'links-test-worker-key');
    raise exception 'old page slug still projected the document';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.compact_page_link_doc(v_page, 'edit', 'bob-marley', 'a-page', 1, 'AA==', 'links-test-worker-key');
    raise exception 'old page slug still compacted the document';
  exception when sqlstate 'PT404' then null; end;
  if blank.get_page_link_doc(v_page, 'edit', 'bob-marley', 'renamed-page', 0)->>'role' <> 'edit' then
    raise exception 'current page slug lost document access';
  end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000009', true);
do $$ begin
  perform blank.claim_username('Robert Marley');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$ declare v_page uuid := '00000000-0000-0000-0000-000000000100'; begin
  begin
    perform blank.get_page_link_doc(v_page, 'edit', 'bob-marley', 'renamed-page', 0);
    raise exception 'old username still read the document';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.append_page_link_update(v_page, 'edit', 'bob-marley', 'renamed-page', 'AA==', 52, 'Mango', 'links-test-worker-key');
    raise exception 'old username still appended an update';
  exception when sqlstate 'PT404' then null; end;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000009', true);
do $$ begin
  perform blank.revoke_page_link('00000000-0000-0000-0000-000000000100', 'edit');
end $$;
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$ declare v_page uuid := '00000000-0000-0000-0000-000000000100'; begin
  begin
    perform blank.get_page_link_doc(v_page, 'edit', 'robert-marley', 'renamed-page', 0);
    raise exception 'revoked edit path still read the document';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.append_page_link_update(v_page, 'edit', 'robert-marley', 'renamed-page', 'AA==', 53, 'Mango', 'links-test-worker-key');
    raise exception 'revoked edit path still appended an update';
  exception when sqlstate 'PT404' then null; end;
  if blank.get_page_link_doc(v_page, 'view', 'robert-marley', 'renamed-page', 0)->>'role' <> 'view' then
    raise exception 'revoking edit removed the current view path';
  end if;
end $$;
rollback;

do $$ begin
  if has_table_privilege('anon', 'blank.page_links', 'SELECT') or has_table_privilege('authenticated', 'blank.page_links', 'SELECT') then
    raise exception 'clients can read public-link control storage directly';
  end if;
  if has_table_privilege('anon', 'blank.usernames', 'SELECT') or has_table_privilege('authenticated', 'blank.usernames', 'SELECT') then
    raise exception 'clients can read username ownership directly';
  end if;
end $$;

delete from blank.pages where id in (
  '00000000-0000-0000-0000-000000000100',
  '00000000-0000-0000-0000-000000000101',
  '00000000-0000-0000-0000-000000000102'
);
delete from auth.users where id in (
  '00000000-0000-0000-0000-000000000008',
  '00000000-0000-0000-0000-000000000009'
);
delete from blank.crdt_worker_keys where key_hash = sha256(convert_to('links-test-worker-key', 'UTF8'));
