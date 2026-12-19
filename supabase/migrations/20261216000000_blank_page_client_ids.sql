-- Which author first used each Yjs client id on a page. A Yjs client id is the author of
-- every struct it appears in, so the Worker records the first author of an id and flags
-- later updates that add structs under an id another author already used.
--
-- The author key is `user:<account id>` for a signed-in account and `device:<sha-256 hex of
-- the device cookie>` for an anonymous link visitor. Ids seen before this migration are
-- unattributed and are claimed by whoever uses them next.
create table if not exists blank.page_doc_client_ids (
  page_id uuid not null references blank.pages(id) on delete cascade,
  client_id bigint not null check (client_id between 0 and 4294967295),
  author_key text not null check (author_key ~ '^(user:[0-9a-f-]{36}|device:[0-9a-f]{64})$'),
  claimed_at timestamptz not null default now(),
  primary key (page_id, client_id)
);

alter table blank.page_doc_client_ids enable row level security;
revoke all privileges on table blank.page_doc_client_ids from public, anon, authenticated;

-- Claims every id in p_client_ids that has no author yet for p_author_key and returns the
-- ids another author already holds. Called only by the Worker, as the visitor's session or
-- anonymously, so a link visitor can use it too.
create or replace function blank.claim_page_doc_client_ids(
  p_page_id uuid,
  p_author_key text,
  p_client_ids bigint[],
  p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_conflicts bigint[];
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if p_page_id is null or p_client_ids is null or cardinality(p_client_ids) > 1000
    or p_author_key is null
    or p_author_key !~ '^(user:[0-9a-f-]{36}|device:[0-9a-f]{64})$'
    or exists (select 1 from unnest(p_client_ids) as id where id is null or id not between 0 and 4294967295) then
    raise exception 'invalid client id claim' using errcode = '22023';
  end if;
  insert into blank.page_doc_client_ids (page_id, client_id, author_key)
    select p_page_id, id, p_author_key from unnest(p_client_ids) as id
    on conflict (page_id, client_id) do nothing;
  select coalesce(array_agg(c.client_id order by c.client_id), '{}') into v_conflicts
    from blank.page_doc_client_ids c
    where c.page_id = p_page_id and c.client_id = any (p_client_ids) and c.author_key <> p_author_key;
  return jsonb_build_object('conflicts', to_jsonb(v_conflicts));
end;
$$;

revoke all on function blank.claim_page_doc_client_ids(uuid, text, bigint[], text) from public;
grant execute on function blank.claim_page_doc_client_ids(uuid, text, bigint[], text) to anon, authenticated;
