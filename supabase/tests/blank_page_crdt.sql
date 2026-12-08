-- Run after every Blank migration, including 20261209000000_blank_page_crdt.sql, in a
-- disposable database, never production. Requires the users from the fixture and the
-- realtime.send stub it installs.
do $$
declare r text; p text; f record;
begin
  for r in select unnest(array['anon', 'authenticated']) loop
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] loop
      if has_table_privilege(r, 'blank.page_docs', p) then raise exception '% has page_docs %', r, p; end if;
      if has_table_privilege(r, 'blank.page_doc_updates', p) then raise exception '% has page_doc_updates %', r, p; end if;
    end loop;
  end loop;
  for f in select oid, proname, prosecdef, proconfig, proowner from pg_proc where pronamespace = 'blank'::regnamespace
      and proname in ('page_doc_role', 'get_page_doc', 'seed_page_doc', 'append_page_update', 'project_page_doc',
        'compact_page_doc', 'write_page', 'write_shared_page') loop
    if not f.prosecdef or pg_get_userbyid(f.proowner) <> 'postgres' or not ('search_path=""' = any(f.proconfig)) then
      raise exception 'unsafe function configuration: %', f.proname;
    end if;
    if has_function_privilege('anon', f.oid, 'EXECUTE') then raise exception 'anon can execute %', f.proname; end if;
    if has_function_privilege('authenticated', f.oid, 'EXECUTE') <> (f.proname <> 'page_doc_role') then
      raise exception 'unexpected authenticated grant on %', f.proname;
    end if;
  end loop;
end $$;

begin;
insert into blank.pages (id, user_id, title, content, revision, change_seq) values
  ('00000000-0000-0000-0000-000000000030', '00000000-0000-0000-0000-000000000001', 'hello', 'hello', 1, 0),
  ('00000000-0000-0000-0000-000000000031', '00000000-0000-0000-0000-000000000001', 'legacy', 'legacy', 1, 0);
insert into blank.page_shares (page_id, email, role, created_by) values
  ('00000000-0000-0000-0000-000000000030', 'viewer@example.com', 'view', '00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000030', 'editor@example.com', 'edit', '00000000-0000-0000-0000-000000000001');
set local role authenticated;
do $$
declare
  owner_id text := '00000000-0000-0000-0000-000000000001';
  outsider_id text := '00000000-0000-0000-0000-000000000003';
  viewer_id text := '00000000-0000-0000-0000-000000000004';
  editor_id text := '00000000-0000-0000-0000-000000000005';
  page_id uuid := '00000000-0000-0000-0000-000000000030';
  legacy_id uuid := '00000000-0000-0000-0000-000000000031';
  v_topic text := 'blank:p:AAAAAAAAAAAAAAAAAAAAAAAA';
  doc_update text := encode('\x01020304'::bytea, 'base64');
  seed text := encode('\x0a0b'::bytea, 'base64');
  result jsonb;
  cursor_before text;
  meta jsonb := '{"id":"00000000-0000-0000-0000-000000000030","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-03T00:00:00Z","deleted_at":null}';
begin
  -- Direct reads of document tables are denied even for the owner.
  perform set_config('request.jwt.claim.sub', owner_id, true);
  begin perform 1 from blank.page_docs; raise exception 'direct page_docs read succeeded';
  exception when insufficient_privilege then null; end;
  begin perform 1 from blank.page_doc_updates; raise exception 'direct update log read succeeded';
  exception when insufficient_privilege then null; end;

  -- Before seeding there is no document, and appends are refused.
  result := blank.get_page_doc(page_id, 0);
  if (result->>'enabled')::boolean or result->>'snapshot' is not null or result->>'role' <> 'owner' then
    raise exception 'unseeded read failed: %', result;
  end if;
  begin perform blank.append_page_update(page_id, doc_update, 1, null); raise exception 'unseeded append accepted';
  exception when invalid_parameter_value then null; end;

  -- Seeding is guarded by the expected revision and happens once.
  result := blank.seed_page_doc(page_id, 2, seed);
  if not (result->>'conflict')::boolean or (result->>'enabled')::boolean then raise exception 'stale seed accepted: %', result; end if;
  result := blank.seed_page_doc(page_id, 1, seed);
  if (result->>'conflict')::boolean or not (result->>'enabled')::boolean then raise exception 'seed failed: %', result; end if;
  result := blank.seed_page_doc(page_id, 1, encode('\xff'::bytea, 'base64'));
  if (result->>'conflict')::boolean or blank.get_page_doc(page_id, 0)->>'snapshot' <> seed then
    raise exception 'second seed replaced the base: %', result;
  end if;

  -- Whole-text writes cannot replace a document's text; metadata-only writes can delete.
  result := blank.write_page(meta || '{"title":"x","content":"overwrite"}', 1);
  if not (result->>'conflict')::boolean then raise exception 'legacy text write accepted on a document page'; end if;
  result := blank.write_page(jsonb_set(meta, '{id}', to_jsonb(legacy_id::text)), 1);
  if not (result->>'conflict')::boolean then raise exception 'metadata-only write accepted without a document'; end if;
  result := blank.write_page(jsonb_set(meta, '{id}', '"00000000-0000-0000-0000-000000000039"'), null);
  if not (result->>'conflict')::boolean then raise exception 'metadata-only create accepted'; end if;

  -- An append serializes on the change clock, so the change feed reports it.
  cursor_before := blank.sync_pages(null)->>'cursor';
  begin perform blank.append_page_update(page_id, doc_update, 1, 'realtime:other'); raise exception 'bad topic accepted';
  exception when invalid_parameter_value then null; end;
  begin perform blank.append_page_update(page_id, '', 1, null); raise exception 'empty update accepted';
  exception when invalid_parameter_value then null; end;
  begin perform blank.append_page_update(page_id, encode(decode(repeat('00', 262145), 'hex'), 'base64'), 1, null);
    raise exception 'oversized update accepted';
  exception when invalid_parameter_value then null; end;
  result := blank.append_page_update(page_id, doc_update, 1, v_topic);
  if result->>'seq' <> '1' or (result->>'revision')::int <> 2 then raise exception 'owner append failed: %', result; end if;
  result := blank.sync_pages(cursor_before);
  if jsonb_array_length(result->'pages') <> 1 or result->'pages'->0->>'crdt_seq' <> '1'
    or not (result->'pages'->0->>'crdt_enabled')::boolean then
    raise exception 'append missing from change feed: %', result;
  end if;
  if (select count(*) from realtime.sent s where s.topic = v_topic and s.event = 'doc'
      and not s.private and s.payload = jsonb_build_object('page_id', page_id::text, 'head_seq', '1')) <> 1 then
    raise exception 'doorbell not sent as a content-free public broadcast';
  end if;

  -- Other accounts: outsiders see nothing, viewers read only, editors append.
  perform set_config('request.jwt.claim.sub', outsider_id, true);
  begin perform blank.get_page_doc(page_id, 0); raise exception 'outsider read a document';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.append_page_update(page_id, doc_update, 2, null); raise exception 'outsider appended';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.seed_page_doc(page_id, 2, seed); raise exception 'outsider seeded';
  exception when sqlstate 'PT404' then null; end;
  perform set_config('request.jwt.claim.sub', viewer_id, true);
  result := blank.get_page_doc(page_id, 0);
  if result->>'role' <> 'view' or jsonb_array_length(result->'updates') <> 1 then raise exception 'viewer read failed: %', result; end if;
  begin perform blank.append_page_update(page_id, doc_update, 3, null); raise exception 'viewer appended';
  exception when insufficient_privilege then null; end;
  begin perform blank.project_page_doc(page_id, 1, 'x', 'x'); raise exception 'viewer projected';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', editor_id, true);
  result := blank.append_page_update(page_id, doc_update, 4, null);
  if result->>'seq' <> '2' then raise exception 'editor append failed: %', result; end if;
  result := blank.write_shared_page('{"id":"00000000-0000-0000-0000-000000000030","content":"x"}', 3);
  if not (result->>'conflict')::boolean then raise exception 'shared text write accepted: %', result; end if;

  -- Projection is head-guarded and moves the change feed.
  result := blank.project_page_doc(page_id, 1, 'stale', 'stale');
  if not (result->>'retry')::boolean then raise exception 'stale projection accepted: %', result; end if;
  perform set_config('request.jwt.claim.sub', owner_id, true);
  cursor_before := blank.sync_pages(null)->>'cursor';
  result := blank.project_page_doc(page_id, 2, 'hello world', 'hello world');
  if (result->>'retry')::boolean then raise exception 'projection failed: %', result; end if;
  result := blank.sync_pages(cursor_before);
  if result->'pages'->0->>'content' <> 'hello world' or result->'pages'->0->>'title' <> 'hello world' then
    raise exception 'projection missing from change feed: %', result;
  end if;
  begin perform blank.project_page_doc(page_id, 2, 'x', repeat('t', 49)); raise exception 'long title projected';
  exception when invalid_parameter_value then null; end;

  -- Compaction folds the log into the snapshot; old cursors get the snapshot.
  result := blank.compact_page_doc(page_id, 1, seed);
  if not (result->>'retry')::boolean then raise exception 'stale compaction accepted'; end if;
  result := blank.compact_page_doc(page_id, 2, encode('\x0c'::bytea, 'base64'));
  if (result->>'retry')::boolean then raise exception 'compaction failed: %', result; end if;
  result := blank.get_page_doc(page_id, 1);
  if result->>'snapshot' <> encode('\x0c'::bytea, 'base64') or jsonb_array_length(result->'updates') <> 0
    or result->>'compacted_seq' <> '2' then raise exception 'compacted read failed: %', result; end if;
  result := blank.get_page_doc(page_id, 2);
  if result->>'snapshot' is not null then raise exception 'current cursor received a snapshot'; end if;
  begin perform blank.get_page_doc(page_id, -1); raise exception 'negative cursor accepted';
  exception when invalid_parameter_value then null; end;

  -- Deleting through metadata keeps the projection; a deleted page takes no appends.
  result := blank.write_page(meta || '{"deleted_at":"2026-01-03T00:00:00Z"}',
    (blank.get_page_doc(page_id, 0)->>'revision')::bigint);
  if (result->>'conflict')::boolean or result->'page'->>'deleted_at' is null
    or result->'page'->>'content' <> 'hello world' then raise exception 'metadata delete failed: %', result; end if;
  perform set_config('request.jwt.claim.sub', editor_id, true);
  begin perform blank.append_page_update(page_id, doc_update, 4, null); raise exception 'append to deleted page';
  exception when sqlstate 'PT404' then null; end;

  perform set_config('request.jwt.claim.sub', '', true);
  begin perform blank.get_page_doc(page_id, 0); raise exception 'unauthenticated read';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
