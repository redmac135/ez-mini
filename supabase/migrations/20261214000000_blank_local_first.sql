-- Blank protocol 4: pages are Yjs documents end to end. Apply after
-- 20261211000000_blank_page_doc_read_guard.sql and before deploying the protocol 4 Worker.
-- This migration only adds functions and widens limits, so the previous Worker keeps working
-- until the new one is live. 20261214000001_blank_retire_text_sync.sql then removes the
-- whole-text functions that only the previous Worker calls.
--
-- A page is created by its first document update (create_page_doc), deleted by its owner
-- (delete_page), and listed without its text (page_feed, shared_page_feed). Clients never
-- send or receive whole page text; blank.pages.title and content stay a Worker-written
-- projection for search, export and invitation emails.

-- A single update can carry a large paste. 4 MiB covers the 1,000,000 character page limit
-- in any script, so every page that fits can be created in one update.
alter table blank.page_doc_updates drop constraint if exists page_doc_update_size;
alter table blank.page_doc_updates add constraint page_doc_update_size
  check (octet_length(doc_update) between 1 and 4194304);

-- Pages written before documents existed have no document; devices never see them.

-- Owned pages changed after the caller's cursor, without their text. The cursor is the
-- account's change clock, which every accepted write, update and delete advances.
create or replace function blank.page_feed(p_since text default null)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_cursor bigint;
  v_pages jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_since is not null and p_since !~ '^[0-9]{1,18}$' then
    raise exception 'invalid cursor' using errcode = '22023';
  end if;
  select coalesce((select value from blank.page_change_clock where user_id = v_user), 0)
    into v_cursor;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'created_at', p.created_at,
      'updated_at', p.updated_at,
      'deleted_at', p.deleted_at,
      'head_seq', p.crdt_seq::text,
      'enabled', p.crdt_enabled
    ) order by p.change_seq, p.id), '[]'::jsonb)
    into v_pages from blank.pages p
    where p.user_id = v_user and p.crdt_enabled and (p_since is null or p.change_seq > p_since::bigint)
      and p.change_seq <= v_cursor;
  return jsonb_build_object('pages', v_pages, 'cursor', v_cursor::text);
end;
$$;

-- Every live page shared with the caller's confirmed email, without its text. The caller
-- compares this list with its cached shared pages; a page that left the list lost access.
create or replace function blank.shared_page_feed()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text;
  v_pages jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  v_email := blank.confirmed_email(v_user);
  if v_email is null then return jsonb_build_object('pages', '[]'::jsonb); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'role', s.role,
      'created_at', p.created_at,
      'updated_at', p.updated_at,
      'head_seq', p.crdt_seq::text,
      'enabled', p.crdt_enabled
    ) order by p.updated_at desc, p.id), '[]'::jsonb)
    into v_pages
    from blank.page_shares s join blank.pages p on p.id = s.page_id
    where s.email = v_email and p.deleted_at is null and p.user_id <> v_user and p.crdt_enabled;
  return jsonb_build_object('pages', v_pages);
end;
$$;

-- Creates the caller's page as an empty document, ready for its first update. Repeating it
-- for a page the caller already owns changes nothing, so a retried first push is safe.
-- Another account's page id, or a deleted page, looks missing. Only the Worker calls it,
-- immediately before appending the page's first validated update.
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
  return jsonb_build_object('created', true, 'enabled', true);
end;
$$;

-- The owner deletes a page. Deleting wins over every other device's edits: later updates
-- are refused and every device removes its copy on its next sync. Repeating it is harmless.
create or replace function blank.delete_page(p_page_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_page blank.pages%rowtype;
  v_seq bigint;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  insert into blank.page_change_clock (user_id, value) values (v_user, 0)
    on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_user for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  if not found or v_page.user_id <> v_user then
    -- Nothing to delete: the page never reached the server, or belongs to someone else.
    return jsonb_build_object('deleted', false);
  end if;
  if v_page.deleted_at is not null then return jsonb_build_object('deleted', true); end if;
  update blank.page_change_clock set value = value + 1 where user_id = v_user returning value into v_seq;
  update blank.pages set deleted_at = now(), updated_at = now(), revision = revision + 1,
      change_seq = v_seq
    where id = p_page_id;
  return jsonb_build_object('deleted', true);
end;
$$;

-- Same as before, with the larger update limit.
create or replace function blank.append_page_update(
  p_page_id uuid,
  p_update_base64 text,
  p_client_id bigint,
  p_topic text default null,
  p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_owner uuid;
  v_page blank.pages%rowtype;
  v_bytes bytea;
  v_change bigint;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_update_base64 is null or length(p_update_base64) > 5592408 or p_client_id is null or p_client_id < 0
    or (p_topic is not null and p_topic !~ '^blank:p:[A-Za-z0-9_-]{16,64}$') then
    raise exception 'invalid CRDT update' using errcode = '22023';
  end if;
  v_bytes := decode(p_update_base64, 'base64');
  if octet_length(v_bytes) not between 1 and 4194304 then
    raise exception 'invalid CRDT update' using errcode = '22023';
  end if;
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null then raise exception 'page not found' using errcode = 'PT404'; end if;
  if v_role = 'view' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  select user_id into v_owner from blank.pages where id = p_page_id;
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0) on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  -- Re-check after locking: access can be revoked or the page deleted meanwhile.
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null or v_page.user_id is distinct from v_owner then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if v_role = 'view' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  if not v_page.crdt_enabled then raise exception 'page document is not seeded' using errcode = '22023'; end if;
  update blank.page_change_clock set value = value + 1 where user_id = v_owner returning value into v_change;
  update blank.pages set crdt_seq = crdt_seq + 1, revision = revision + 1, change_seq = v_change,
      updated_at = now()
    where id = p_page_id returning * into v_page;
  insert into blank.page_doc_updates (page_id, seq, doc_update, author_id, client_id)
    values (p_page_id, v_page.crdt_seq, v_bytes, auth.uid(), p_client_id);
  if p_topic is not null then
    perform realtime.send(jsonb_build_object('page_id', p_page_id::text, 'head_seq', v_page.crdt_seq::text),
      'doc', p_topic, false);
  end if;
  return jsonb_build_object('seq', v_page.crdt_seq::text, 'revision', v_page.revision);
end;
$$;

-- Same as before, with the larger update limit, so a public edit link takes what an account can.
create or replace function blank.append_page_link_update(
  p_page_id uuid, p_role text, p_username_slug text, p_page_slug text, p_update_base64 text, p_client_id bigint,
  p_author_label text, p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_page blank.pages%rowtype; v_owner uuid; v_change bigint; v_bytes bytea;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if p_role <> 'edit' or p_update_base64 is null
    or length(p_update_base64) > 5592408 or p_client_id is null or p_client_id < 0
    or p_author_label is null or char_length(p_author_label) > 48
    or p_author_label !~ '^[A-Za-z][A-Za-z -]*$' then
    raise exception 'invalid page link update' using errcode = '22023';
  end if;
  v_bytes := decode(p_update_base64, 'base64');
  if octet_length(v_bytes) not between 1 and 4194304 then raise exception 'invalid page link update' using errcode = '22023'; end if;
  if not blank.is_current_page_link(p_page_id, 'edit', p_username_slug, p_page_slug) then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  select user_id into v_owner from blank.pages where id = p_page_id and deleted_at is null;
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0) on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  if not blank.is_current_page_link(p_page_id, 'edit', p_username_slug, p_page_slug)
    or v_page.deleted_at is not null or v_page.user_id is distinct from v_owner then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  if not v_page.crdt_enabled then raise exception 'page document is not seeded' using errcode = '22023'; end if;
  update blank.page_change_clock set value = value + 1 where user_id = v_owner returning value into v_change;
  update blank.pages set crdt_seq = crdt_seq + 1, revision = revision + 1, change_seq = v_change, updated_at = now()
    where id = p_page_id returning * into v_page;
  insert into blank.page_doc_updates (page_id, seq, doc_update, author_id, author_label, client_id)
    values (p_page_id, v_page.crdt_seq, v_bytes, auth.uid(), case when auth.uid() is null then p_author_label end, p_client_id);
  return jsonb_build_object('seq', v_page.crdt_seq::text, 'revision', v_page.revision);
end;
$$;

revoke all on function blank.page_feed(text) from public, anon;
revoke all on function blank.shared_page_feed() from public, anon;
revoke all on function blank.create_page_doc(uuid, timestamptz, text) from public, anon;
revoke all on function blank.delete_page(uuid) from public, anon;
grant execute on function blank.page_feed(text) to authenticated;
grant execute on function blank.shared_page_feed() to authenticated;
grant execute on function blank.create_page_doc(uuid, timestamptz, text) to authenticated;
grant execute on function blank.delete_page(uuid) to authenticated;
