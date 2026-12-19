-- A page document's update log keeps text that was typed and then deleted until the log is
-- compacted. Apply after 20261210000000_blank_page_links.sql and before the Worker.
-- Only the page's owner may read a stored document directly. Share recipients and link
-- visitors read it through the Worker, which sends the current state without that history,
-- so the two read functions now take the Worker's key as the document writes already do.
-- No stored data changes, so documents written before this migration are covered too.
-- Until the new Worker is deployed, the previous one cannot read documents of pages shared
-- with the signed-in account: that sync fails, keeps local drafts and retries.

-- Internal: refuses a document read that did not come through the Worker. It raises 503,
-- not 403, because the app treats 403 as lost access and forks the local draft.
create or replace function blank.assert_crdt_reader(p_worker_key text)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_worker_key is null or not exists (
    select 1 from blank.crdt_worker_keys k
      where k.key_hash = pg_catalog.sha256(pg_catalog.convert_to(p_worker_key, 'UTF8'))
  ) then
    raise exception 'page documents are read through the API' using errcode = 'PT503';
  end if;
end;
$$;
revoke all on function blank.assert_crdt_reader(text) from public, anon, authenticated;

-- The key defaults to null so the previous Worker's calls still resolve.
drop function if exists blank.get_page_doc(uuid, bigint);
create or replace function blank.get_page_doc(
  p_page_id uuid,
  p_since_seq bigint default 0,
  p_worker_key text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_role text;
  v_page blank.pages%rowtype;
  v_doc blank.page_docs%rowtype;
  v_since bigint := coalesce(p_since_seq, 0);
  v_updates jsonb;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_since < 0 then raise exception 'invalid document cursor' using errcode = '22023'; end if;
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null then raise exception 'page not found' using errcode = 'PT404'; end if;
  select * into v_page from blank.pages where id = p_page_id;
  -- A page without a document has no history to protect.
  if v_role <> 'owner' and v_page.crdt_enabled then
    perform blank.assert_crdt_reader(p_worker_key);
  end if;
  select * into v_doc from blank.page_docs where page_id = p_page_id;
  select coalesce(jsonb_agg(jsonb_build_object('seq', u.seq::text, 'update', encode(u.doc_update, 'base64'))
      order by u.seq), '[]'::jsonb)
    into v_updates
    from blank.page_doc_updates u
    where u.page_id = p_page_id and u.seq > greatest(v_since, coalesce(v_doc.compacted_seq, 0));
  return jsonb_build_object(
    'page_id', v_page.id,
    'owner_id', v_page.user_id,
    'role', v_role,
    'enabled', v_page.crdt_enabled,
    'revision', v_page.revision,
    'title', v_page.title,
    'content', v_page.content,
    'head_seq', v_page.crdt_seq::text,
    'compacted_seq', coalesce(v_doc.compacted_seq, 0)::text,
    'snapshot', case when v_doc.page_id is not null and (v_since = 0 or v_since < v_doc.compacted_seq)
      then encode(v_doc.state, 'base64') end,
    'updates', v_updates);
end;
$$;

drop function if exists blank.get_page_link_doc(uuid, text, text, text, bigint);
create or replace function blank.get_page_link_doc(
  p_page_id uuid,
  p_role text,
  p_username_slug text,
  p_page_slug text,
  p_since_seq bigint default 0,
  p_worker_key text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_page blank.pages%rowtype; v_doc blank.page_docs%rowtype; v_updates jsonb;
begin
  if p_since_seq < 0 or p_role not in ('view', 'edit') then
    raise exception 'invalid document cursor' using errcode = '22023';
  end if;
  if not blank.is_current_page_link(p_page_id, p_role, p_username_slug, p_page_slug) then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  -- Every link read is someone other than the owner reading through the Worker.
  perform blank.assert_crdt_reader(p_worker_key);
  select * into v_page from blank.pages where id = p_page_id and deleted_at is null;
  select * into v_doc from blank.page_docs where page_id = p_page_id;
  select coalesce(jsonb_agg(jsonb_build_object('seq', u.seq::text, 'update', encode(u.doc_update, 'base64')) order by u.seq), '[]'::jsonb)
    into v_updates from blank.page_doc_updates u
    where u.page_id = p_page_id and u.seq > greatest(p_since_seq, coalesce(v_doc.compacted_seq, 0));
  return jsonb_build_object('page_id', v_page.id, 'role', p_role,
    'enabled', v_page.crdt_enabled, 'revision', v_page.revision, 'title', v_page.title, 'content', v_page.content,
    'head_seq', v_page.crdt_seq::text, 'compacted_seq', coalesce(v_doc.compacted_seq, 0)::text,
    'snapshot', case when v_doc.page_id is not null and (p_since_seq = 0 or p_since_seq < v_doc.compacted_seq)
      then encode(v_doc.state, 'base64') end, 'updates', v_updates);
end;
$$;

revoke all on function blank.get_page_doc(uuid, bigint, text) from public, anon;
grant execute on function blank.get_page_doc(uuid, bigint, text) to authenticated;
revoke all on function blank.get_page_link_doc(uuid, text, text, text, bigint, text) from public, authenticated;
grant execute on function blank.get_page_link_doc(uuid, text, text, text, bigint, text) to anon, authenticated;
