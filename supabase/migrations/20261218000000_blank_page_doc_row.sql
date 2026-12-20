-- ez-phase: expand
-- create_page_doc inserted a page without its page_docs row, so assert_page_linkable
-- refused public links for newly synced pages, and a compaction's UPDATE matched nothing
-- while its DELETE still dropped the page's only updates.
--
-- Every document-enabled page now has a row. 'AAA=' is the base64 of Yjs's empty update
-- (no structs, empty delete set), a valid snapshot for a document with no history.

insert into blank.page_docs (page_id, state)
select p.id, decode('AAA=', 'base64') from blank.pages p
where p.crdt_enabled and not exists (select 1 from blank.page_docs d where d.page_id = p.id);

create or replace function blank.create_page_doc(
  p_page_id uuid,
  p_created_at timestamptz,
  p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_page blank.pages%rowtype;
  v_seq bigint;
  v_created timestamptz := least(coalesce(p_created_at, now()), now());
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  insert into blank.page_change_clock (user_id, value) values (v_user, 0)
    on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_user for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  if found then
    if v_page.user_id <> v_user or v_page.deleted_at is not null then
      raise exception 'page not found' using errcode = 'PT404';
    end if;
    return jsonb_build_object('created', false, 'enabled', v_page.crdt_enabled);
  end if;
  update blank.page_change_clock set value = value + 1 where user_id = v_user returning value into v_seq;
  insert into blank.pages (id, user_id, title, content, created_at, updated_at, deleted_at,
      revision, change_seq, crdt_enabled)
    values (p_page_id, v_user, 'Untitled', '', v_created, now(), null, 1, v_seq, true)
    on conflict (id) do nothing;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  insert into blank.page_docs (page_id, state) values (p_page_id, decode('AAA=', 'base64'));
  return jsonb_build_object('created', true, 'enabled', true);
end;
$$;

-- Compaction stores the snapshot whether or not a row exists, so it can never delete
-- the updates it folds without keeping their state.
create or replace function blank.compact_page_doc(
  p_page_id uuid,
  p_expected_head bigint,
  p_state_base64 text,
  p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_page blank.pages%rowtype;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_state_base64 is null or length(p_state_base64) > 4194304 then
    raise exception 'invalid CRDT snapshot' using errcode = '22023';
  end if;
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null then raise exception 'page not found' using errcode = 'PT404'; end if;
  if v_role = 'view' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  select * into v_page from blank.pages where id = p_page_id for update;
  if v_page.crdt_seq <> p_expected_head then
    return jsonb_build_object('retry', true, 'head_seq', v_page.crdt_seq::text);
  end if;
  insert into blank.page_docs (page_id, state, compacted_seq)
    values (p_page_id, decode(p_state_base64, 'base64'), p_expected_head)
    on conflict (page_id) do update set state = excluded.state, compacted_seq = excluded.compacted_seq,
      updated_at = now() where blank.page_docs.compacted_seq < excluded.compacted_seq;
  delete from blank.page_doc_updates where page_id = p_page_id and seq <= p_expected_head;
  return jsonb_build_object('retry', false, 'compacted_seq', p_expected_head::text);
end;
$$;

create or replace function blank.compact_page_link_doc(
  p_page_id uuid, p_username_slug text, p_page_slug text, p_key_hash text, p_expected_head bigint,
  p_state_base64 text, p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_page blank.pages%rowtype;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if p_state_base64 is null or length(p_state_base64) > 4194304 then
    raise exception 'invalid CRDT snapshot' using errcode = '22023';
  end if;
  if blank.page_link_grant(p_page_id, p_username_slug, p_page_slug, p_key_hash) is distinct from 'edit' then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  select * into v_page from blank.pages where id = p_page_id and deleted_at is null for update;
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  if blank.page_link_grant(p_page_id, p_username_slug, p_page_slug, p_key_hash) is distinct from 'edit' then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  if v_page.crdt_seq <> p_expected_head then return jsonb_build_object('retry', true, 'head_seq', v_page.crdt_seq::text); end if;
  insert into blank.page_docs (page_id, state, compacted_seq)
    values (p_page_id, decode(p_state_base64, 'base64'), p_expected_head)
    on conflict (page_id) do update set state = excluded.state, compacted_seq = excluded.compacted_seq,
      updated_at = now() where blank.page_docs.compacted_seq < excluded.compacted_seq;
  delete from blank.page_doc_updates where page_id = p_page_id and seq <= p_expected_head;
  return jsonb_build_object('retry', false, 'compacted_seq', p_expected_head::text);
end;
$$;
