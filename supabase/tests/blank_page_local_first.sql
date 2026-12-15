-- Run after 20261214000000_blank_local_first.sql, in a disposable database, never production.
-- Requires the users from the fixture, the realtime.send stub, and the Worker key hash that
-- blank_page_crdt.sql stores. Covers creating pages by their first document update, deleting
-- them, and listing owned and shared pages without their text.
do $$
declare f record;
begin
  for f in select oid, proname, prosecdef, proconfig, proowner from pg_proc
      where pronamespace = 'blank'::regnamespace
        and proname in ('page_feed', 'shared_page_feed', 'create_page_doc', 'delete_page') loop
    if not f.prosecdef or pg_get_userbyid(f.proowner) <> 'postgres' or not ('search_path=""' = any(f.proconfig)) then
      raise exception 'unsafe function configuration: %', f.proname;
    end if;
    if has_function_privilege('anon', f.oid, 'EXECUTE') then raise exception 'anon can execute %', f.proname; end if;
    if not has_function_privilege('authenticated', f.oid, 'EXECUTE') then
      raise exception 'authenticated cannot execute %', f.proname;
    end if;
  end loop;
end $$;

begin;
insert into blank.crdt_worker_keys (key_hash) values (sha256(convert_to('sql-test-worker-key', 'UTF8')))
  on conflict do nothing;
set local role authenticated;
do $$
declare
  owner_id text := '00000000-0000-0000-0000-000000000001';
  outsider_id text := '00000000-0000-0000-0000-000000000003';
  viewer_id text := '00000000-0000-0000-0000-000000000004';
  editor_id text := '00000000-0000-0000-0000-000000000005';
  new_page uuid := '00000000-0000-0000-0000-000000000050';
  other_page uuid := '00000000-0000-0000-0000-000000000051';
  k text := 'sql-test-worker-key';
  doc_update text := encode('\x01020304'::bytea, 'base64');
  big_update text := encode(convert_to(repeat('x', 1000000), 'UTF8'), 'base64');
  result jsonb;
  cursor_before text;
begin
  perform set_config('request.jwt.claim.sub', owner_id, true);
  -- Only the Worker creates pages, and only from a validated first update.
  begin
    perform blank.create_page_doc(new_page, '2026-01-01T00:00:00Z', 'wrong-key');
    raise exception 'create without the Worker key was accepted';
  exception when insufficient_privilege then null; end;
  cursor_before := blank.page_feed(null)->>'cursor';
  result := blank.create_page_doc(new_page, '2026-01-01T00:00:00Z', k);
  if result <> '{"created": true, "enabled": true}'::jsonb then raise exception 'create failed: %', result; end if;
  -- A retried first push changes nothing.
  result := blank.create_page_doc(new_page, '2026-01-01T00:00:00Z', k);
  if result <> '{"created": false, "enabled": true}'::jsonb then raise exception 'create not idempotent: %', result; end if;
  -- A creation time in the future is not trusted.
  perform blank.create_page_doc(other_page, '2999-01-01T00:00:00Z', k);
  if (select (page->>'created_at')::timestamptz > now()
      from jsonb_array_elements(blank.page_feed(null)->'pages') page where page->>'id' = other_page::text) then
    raise exception 'a future creation time was stored';
  end if;
  result := blank.append_page_update(new_page, doc_update, 7, null, k);
  if result->>'seq' <> '1' then raise exception 'first append failed: %', result; end if;
  -- A large paste fits in one update.
  result := blank.append_page_update(new_page, big_update, 7, null, k);
  if result->>'seq' <> '2' then raise exception 'large append failed: %', result; end if;

  -- The feed lists the page without its text, after the old cursor only.
  result := blank.page_feed(cursor_before);
  if jsonb_array_length(result->'pages') <> 2 then raise exception 'feed missed pages: %', result; end if;
  if (select bool_or(page ? 'title' or page ? 'content') from jsonb_array_elements(result->'pages') page) then
    raise exception 'feed carried page text: %', result;
  end if;
  if (select page->>'head_seq' from jsonb_array_elements(result->'pages') page where page->>'id' = new_page::text) <> '2' then
    raise exception 'feed head is wrong: %', result;
  end if;
  if jsonb_array_length(blank.page_feed(result->>'cursor')->'pages') <> 0 then
    raise exception 'feed repeated pages after its cursor';
  end if;
  begin
    perform blank.page_feed('not-a-cursor');
    raise exception 'invalid cursor was accepted';
  exception when invalid_parameter_value then null; end;

  -- Another account cannot create or delete over the owner's page.
  perform set_config('request.jwt.claim.sub', outsider_id, true);
  begin
    perform blank.create_page_doc(new_page, '2026-01-01T00:00:00Z', k);
    raise exception 'outsider created over the owner''s page';
  exception when sqlstate 'PT404' then null; end;
  if blank.delete_page(new_page) <> '{"deleted": false}'::jsonb then raise exception 'outsider delete reported success'; end if;
  if jsonb_array_length(blank.shared_page_feed()->'pages') <> 0 then raise exception 'outsider sees shared pages'; end if;

  -- Recipients see the page with their role and without its text.
  perform set_config('request.jwt.claim.sub', owner_id, true);
  perform blank.share_page(new_page, 'viewer@example.com', 'view');
  perform blank.share_page(new_page, 'editor@example.com', 'edit');
  perform set_config('request.jwt.claim.sub', viewer_id, true);
  result := blank.shared_page_feed();
  if (select count(*) from jsonb_array_elements(result->'pages') page where page->>'id' = new_page::text and page->>'role' = 'view') <> 1 then
    raise exception 'viewer feed is wrong: %', result;
  end if;
  if (select bool_or(page ? 'title' or page ? 'content') from jsonb_array_elements(result->'pages') page) then
    raise exception 'shared feed carried page text: %', result;
  end if;
  perform set_config('request.jwt.claim.sub', editor_id, true);
  result := blank.shared_page_feed();
  if (select page->>'role' from jsonb_array_elements(result->'pages') page where page->>'id' = new_page::text) <> 'edit' then
    raise exception 'editor feed is wrong: %', result;
  end if;
  -- Editors cannot create or delete the owner's page.
  begin
    perform blank.create_page_doc(new_page, '2026-01-01T00:00:00Z', k);
    raise exception 'editor created over the owner''s page';
  exception when sqlstate 'PT404' then null; end;
  if blank.delete_page(new_page) <> '{"deleted": false}'::jsonb then raise exception 'editor deleted the page'; end if;

  -- A revoked share leaves the recipient's feed.
  perform set_config('request.jwt.claim.sub', owner_id, true);
  perform blank.unshare_page(new_page, 'viewer@example.com');
  perform set_config('request.jwt.claim.sub', viewer_id, true);
  if (select count(*) from jsonb_array_elements(blank.shared_page_feed()->'pages') page where page->>'id' = new_page::text) <> 0 then
    raise exception 'revoked share still listed';
  end if;

  -- Deleting wins: the page leaves every feed, refuses updates, and stays deleted.
  perform set_config('request.jwt.claim.sub', owner_id, true);
  cursor_before := blank.page_feed(null)->>'cursor';
  if blank.delete_page(new_page) <> '{"deleted": true}'::jsonb then raise exception 'owner delete failed'; end if;
  if blank.delete_page(new_page) <> '{"deleted": true}'::jsonb then raise exception 'repeated delete failed'; end if;
  if blank.delete_page('00000000-0000-0000-0000-0000000000ff') <> '{"deleted": false}'::jsonb then
    raise exception 'deleting a page the server never had reported success';
  end if;
  result := blank.page_feed(cursor_before);
  if (select page->>'deleted_at' from jsonb_array_elements(result->'pages') page where page->>'id' = new_page::text) is null then
    raise exception 'delete not in the feed: %', result;
  end if;
  begin
    perform blank.append_page_update(new_page, doc_update, 7, null, k);
    raise exception 'append to a deleted page was accepted';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.create_page_doc(new_page, '2026-01-01T00:00:00Z', k);
    raise exception 'a deleted page was created again';
  exception when sqlstate 'PT404' then null; end;
  perform set_config('request.jwt.claim.sub', editor_id, true);
  if (select count(*) from jsonb_array_elements(blank.shared_page_feed()->'pages') page where page->>'id' = new_page::text) <> 0 then
    raise exception 'deleted page still shared';
  end if;
end $$;
rollback;
