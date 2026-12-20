-- Run after 20261218000000_blank_page_doc_row.sql on the bootstrap schema with a
-- disposable auth schema. Reproduces a newly synced page's public link and compaction.
\set ON_ERROR_STOP on
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000401', 'doc-row@example.com', now());
insert into blank.crdt_worker_keys values (sha256(convert_to('doc-row-worker-key', 'UTF8')), now());
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000401', false);
select blank.create_page_doc('00000000-0000-0000-0000-000000000450', now(), 'doc-row-worker-key');
-- Yjs update for content 'A real saved page', client 7.
select blank.append_page_update('00000000-0000-0000-0000-000000000450',
  'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 7, null, 'doc-row-worker-key');
select blank.set_page_slug('00000000-0000-0000-0000-000000000450', 'doc-row-page');
do $$
begin
  if not exists (select 1 from blank.page_docs where page_id = '00000000-0000-0000-0000-000000000450') then
    raise exception 'FAIL: initial page_docs row missing';
  end if;
  perform blank.set_page_public_level('00000000-0000-0000-0000-000000000450', 'edit');
  perform blank.compact_page_doc('00000000-0000-0000-0000-000000000450', 1,
    'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 'doc-row-worker-key');
  if (select compacted_seq from blank.page_docs where page_id = '00000000-0000-0000-0000-000000000450') <> 1
    or (select encode(state, 'base64') from blank.page_docs where page_id = '00000000-0000-0000-0000-000000000450')
      <> 'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA' then
    raise exception 'FAIL: compaction did not store the snapshot';
  end if;
  -- A page that predates the row (as in production before the backfill) must also survive.
  delete from blank.page_docs where page_id = '00000000-0000-0000-0000-000000000450';
  insert into blank.page_doc_updates (page_id, seq, doc_update, author_id, client_id)
    values ('00000000-0000-0000-0000-000000000450', 2, decode('AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 'base64'), '00000000-0000-0000-0000-000000000401', 7);
  update blank.pages set crdt_seq = 2 where id = '00000000-0000-0000-0000-000000000450';
  perform blank.compact_page_doc('00000000-0000-0000-0000-000000000450', 2,
    'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 'doc-row-worker-key');
  if not exists (select 1 from blank.page_docs where page_id = '00000000-0000-0000-0000-000000000450' and compacted_seq = 2) then
    raise exception 'FAIL: compaction without a row discarded the updates';
  end if;
end $$;
select 'blank_page_doc_row ok';
