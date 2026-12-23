-- Run after 20261226000000_blank_page_docs_batch.sql on the bootstrap schema with a
-- disposable auth schema. Checks the batch document read and the titles in both page feeds.
\set ON_ERROR_STOP on
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000501', 'batch-owner@example.com', now()),
  ('00000000-0000-0000-0000-000000000502', 'batch-reader@example.com', now()),
  ('00000000-0000-0000-0000-000000000503', 'batch-stranger@example.com', now());
insert into blank.crdt_worker_keys values (sha256(convert_to('batch-worker-key', 'UTF8')), now());

-- The owner makes three pages. Yjs update for content 'A real saved page', client 7.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000501', false);
select blank.create_page_doc('00000000-0000-0000-0000-000000000551', now(), 'batch-worker-key');
select blank.create_page_doc('00000000-0000-0000-0000-000000000552', now(), 'batch-worker-key');
select blank.create_page_doc('00000000-0000-0000-0000-000000000553', now(), 'batch-worker-key');
select blank.append_page_update('00000000-0000-0000-0000-000000000551',
  'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 7, null, 'batch-worker-key');
select blank.append_page_update('00000000-0000-0000-0000-000000000552',
  'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 7, null, 'batch-worker-key');
select blank.append_page_update('00000000-0000-0000-0000-000000000552',
  'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 7, null, 'batch-worker-key');
select blank.project_page_doc('00000000-0000-0000-0000-000000000551', 1,
  'A real saved page', 'A real saved page', 'batch-worker-key');
-- Page 552 is compacted at its first update, so a device at seq 1 needs only the second.
select blank.compact_page_doc('00000000-0000-0000-0000-000000000552', 2,
  'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 'batch-worker-key');
insert into blank.page_shares (page_id, email, role, created_by)
  values ('00000000-0000-0000-0000-000000000551', 'batch-reader@example.com', 'view',
    '00000000-0000-0000-0000-000000000501');

do $$
declare
  v jsonb;
  v_pages jsonb;
begin
  -- The owner reads all three, from the start, in one call, in the order asked.
  v := blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000551","since_seq":"0"},
    {"id":"00000000-0000-0000-0000-000000000552","since_seq":"0"},
    {"id":"00000000-0000-0000-0000-000000000553"}]'::jsonb, null);
  v_pages := v->'pages';
  if jsonb_array_length(v_pages) <> 3 then raise exception 'FAIL: expected 3 entries, got %', v; end if;
  if v_pages->0->>'page_id' <> '00000000-0000-0000-0000-000000000551'
    or v_pages->0->>'role' <> 'owner' or v_pages->0->>'head_seq' <> '1'
    or jsonb_array_length(v_pages->0->'updates') <> 1 then
    raise exception 'FAIL: first page entry %', v_pages->0;
  end if;
  if v_pages->0 ? 'content' or v_pages->0 ? 'title' then
    raise exception 'FAIL: the batch must not carry the plain-text projection';
  end if;
  if v_pages->1->>'snapshot' is null or jsonb_array_length(v_pages->1->'updates') <> 0
    or v_pages->1->>'compacted_seq' <> '2' then
    raise exception 'FAIL: compacted page should come as its snapshot %', v_pages->1;
  end if;
  if v_pages->2->>'head_seq' <> '0' then raise exception 'FAIL: empty page %', v_pages->2; end if;

  -- A device at seq 2 of the compacted page gets nothing; one at seq 1 gets the snapshot.
  v := blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000552","since_seq":"2"}]'::jsonb);
  if v->'pages'->0->>'snapshot' is not null or jsonb_array_length(v->'pages'->0->'updates') <> 0 then
    raise exception 'FAIL: up-to-date device %', v;
  end if;
  v := blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000552","since_seq":"1"}]'::jsonb);
  if v->'pages'->0->>'snapshot' is null then raise exception 'FAIL: behind compaction %', v; end if;

  -- A cursor ahead of the server is reported, not served.
  v := blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000551","since_seq":"9"}]'::jsonb);
  if (v->'pages'->0->>'ahead')::boolean is not true then raise exception 'FAIL: ahead %', v; end if;

  -- A repeated id is answered once.
  v := blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000551"},
    {"id":"00000000-0000-0000-0000-000000000551"}]'::jsonb);
  if jsonb_array_length(v->'pages') <> 1 then raise exception 'FAIL: duplicate %', v; end if;

  -- Past the byte budget, the rest is deferred; the first entry is always served.
  v := blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000551"},
    {"id":"00000000-0000-0000-0000-000000000552"}]'::jsonb, null, 1);
  if v->'pages'->0->>'head_seq' <> '1' or (v->'pages'->1->>'deferred')::boolean is not true then
    raise exception 'FAIL: byte budget %', v;
  end if;

  -- Bad input is refused.
  begin
    perform blank.get_page_docs('[{"id":"not-a-uuid"}]'::jsonb);
    raise exception 'FAIL: bad id accepted';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform blank.get_page_docs((select jsonb_agg(jsonb_build_object('id', gen_random_uuid()))
      from generate_series(1, 101)));
    raise exception 'FAIL: 101 pages accepted';
  exception when sqlstate '22023' then null;
  end;

  -- The feed lists titles.
  v := blank.page_feed(null);
  if not exists (select 1 from jsonb_array_elements(v->'pages') p
      where p->>'id' = '00000000-0000-0000-0000-000000000551' and p->>'title' = 'A real saved page') then
    raise exception 'FAIL: page_feed title %', v;
  end if;
end $$;

-- The reader sees the shared page only, and only with the Worker's key.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000502', false);
do $$
declare v jsonb;
begin
  begin
    perform blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000551"}]'::jsonb, null);
    raise exception 'FAIL: recipient read without the Worker key';
  exception when sqlstate 'PT503' then null;
  end;
  v := blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000551","since_seq":"1"},
    {"id":"00000000-0000-0000-0000-000000000552"}]'::jsonb, 'batch-worker-key');
  -- A recipient always reads from the start, so the Worker can send the current state only.
  if v->'pages'->0->>'role' <> 'view' or jsonb_array_length(v->'pages'->0->'updates') <> 1 then
    raise exception 'FAIL: recipient entry %', v->'pages'->0;
  end if;
  if (v->'pages'->1->>'missing')::boolean is not true or v->'pages'->1 ? 'role' then
    raise exception 'FAIL: unshared page must look missing %', v->'pages'->1;
  end if;
  v := blank.shared_page_feed();
  if v->'pages'->0->>'title' <> 'A real saved page' then raise exception 'FAIL: shared title %', v; end if;
end $$;

-- A stranger gets nothing but missing entries, and anon cannot call it.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000503', false);
do $$
declare v jsonb;
begin
  v := blank.get_page_docs('[{"id":"00000000-0000-0000-0000-000000000551"}]'::jsonb, 'batch-worker-key');
  if (v->'pages'->0->>'missing')::boolean is not true then raise exception 'FAIL: stranger %', v; end if;
  if has_function_privilege('anon', 'blank.get_page_docs(jsonb, text, bigint)', 'execute') then
    raise exception 'FAIL: anon may call get_page_docs';
  end if;
end $$;
select 'blank_page_docs_batch ok';
