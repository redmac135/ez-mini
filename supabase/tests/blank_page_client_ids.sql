-- Run after 20261216000000_blank_page_client_ids.sql, with blank_page_link_keys_seed.sql applied (page ...304, worker key).
\set ON_ERROR_STOP on
begin;
set local role anon;
do $$
declare
  v_page uuid := '00000000-0000-0000-0000-000000000304';
  v_alice text := 'user:00000000-0000-0000-0000-0000000000a1';
  v_dev text := 'device:' || repeat('ab', 32);
  v jsonb;
begin
  -- The first author keeps an id; claiming again, even with others, reports no conflict.
  v := blank.claim_page_doc_client_ids(v_page, v_alice, array[1, 4294967295]::bigint[], 'link-keys-worker-key');
  if v->'conflicts' <> '[]'::jsonb then raise exception 'first claim reported conflicts: %', v; end if;
  v := blank.claim_page_doc_client_ids(v_page, v_alice, array[1, 2]::bigint[], 'link-keys-worker-key');
  if v->'conflicts' <> '[]'::jsonb then raise exception 'repeat claim by the same author conflicted: %', v; end if;
  -- Another author gets back exactly the ids someone else holds, and claims the free one.
  v := blank.claim_page_doc_client_ids(v_page, v_dev, array[2, 3, 4294967295]::bigint[], 'link-keys-worker-key');
  if v->'conflicts' <> '[2, 4294967295]'::jsonb then raise exception 'other author conflicts wrong: %', v; end if;
  reset role;
  if (select author_key from blank.page_doc_client_ids where page_id = v_page and client_id = 3) is distinct from v_dev
    or (select author_key from blank.page_doc_client_ids where page_id = v_page and client_id = 2) is distinct from v_alice then
    raise exception 'an id changed author';
  end if;
  -- An empty list is allowed and has no conflicts.
  if blank.claim_page_doc_client_ids(v_page, v_dev, array[]::bigint[], 'link-keys-worker-key')->'conflicts' <> '[]'::jsonb then
    raise exception 'empty claim conflicted';
  end if;
end $$;
rollback;

-- Refusals: wrong or missing worker key, malformed author or ids, direct table access.
do $$
declare v_page uuid := '00000000-0000-0000-0000-000000000304'; v_dev text := 'device:' || repeat('ab', 32); r text; bad boolean;
begin
  foreach r in array array['anon', 'authenticated'] loop
    execute format('set local role %I', r);
    bad := false;
    begin perform blank.claim_page_doc_client_ids(v_page, v_dev, array[9]::bigint[], 'wrong'); exception when sqlstate '42501' then bad := true; end;
    if not bad then raise exception '% claimed with a wrong worker key', r; end if;
    bad := false;
    begin perform blank.claim_page_doc_client_ids(v_page, v_dev, array[9]::bigint[]); exception when sqlstate '42501' then bad := true; end;
    if not bad then raise exception '% claimed without a worker key', r; end if;
    bad := false;
    begin perform blank.claim_page_doc_client_ids(v_page, 'device:xyz', array[9]::bigint[], 'link-keys-worker-key'); exception when sqlstate '22023' then bad := true; end;
    if not bad then raise exception '% claimed with a malformed author', r; end if;
    bad := false;
    begin perform blank.claim_page_doc_client_ids(v_page, v_dev, array[-1]::bigint[], 'link-keys-worker-key'); exception when sqlstate '22023' then bad := true; end;
    if not bad then raise exception '% claimed a negative id', r; end if;
    bad := false;
    begin perform blank.claim_page_doc_client_ids(v_page, v_dev, array[4294967296]::bigint[], 'link-keys-worker-key'); exception when sqlstate '22023' then bad := true; end;
    if not bad then raise exception '% claimed an id past 32 bits', r; end if;
    if has_table_privilege(r, 'blank.page_doc_client_ids', 'select')
      or has_table_privilege(r, 'blank.page_doc_client_ids', 'insert')
      or has_table_privilege(r, 'blank.page_doc_client_ids', 'update')
      or has_table_privilege(r, 'blank.page_doc_client_ids', 'delete') then
      raise exception '% has direct access to the client id table', r;
    end if;
  end loop;
  reset role;
  if (select count(*) from blank.page_doc_client_ids) <> 0 then raise exception 'a refused or rolled back claim was stored'; end if;
end $$;
