-- Five access levels for a page: private, public view, public edit, unlisted view, unlisted edit.
--
-- A page has one public setting (absent = private, 'view' or 'edit'): anyone who knows the
-- vanity path gets that role. It also has any number of unlisted links, each a random key
-- held only by whoever the owner gave the URL to. A key alone grants its role: the link does
-- not contain the account or page name, so renaming either never changes an unlisted link.
-- The owner can read a link's URL again later, so the key is stored next to its SHA-256, which
-- is what visitors are looked up by. Every key has its own role, label and revoke.
--
-- The previous model gave a page one view row and one edit row, both reachable by the vanity
-- path alone. Existing active rows become the public setting (edit wins when both are active),
-- so every URL that worked before keeps its access. blank.page_links is then retired in place
-- and no function reads it.
--
-- Deploy this migration and the Worker that sends x-ez-link-key together: the previous Worker
-- calls functions removed here, so link routes answer an error until both are live. Account
-- sharing and the page editor do not use these functions.

create table if not exists blank.page_public_access (
  page_id uuid primary key references blank.pages(id) on delete cascade,
  level text not null check (level in ('view', 'edit')),
  set_by uuid not null references auth.users(id) on delete cascade,
  updated_at timestamptz not null default now()
);

create table if not exists blank.page_link_keys (
  id uuid primary key default gen_random_uuid(),
  page_id uuid not null references blank.pages(id) on delete cascade,
  role text not null check (role in ('view', 'edit')),
  key_hash bytea not null unique check (octet_length(key_hash) = 32),
  key text not null check (key ~ '^[A-Za-z0-9_-]{22,86}$' and key_hash = sha256(convert_to(key, 'UTF8'))),
  label text not null default '' check (char_length(label) <= 48),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists blank_page_link_keys_page_idx on blank.page_link_keys (page_id) where revoked_at is null;
alter table blank.page_public_access enable row level security;
alter table blank.page_link_keys enable row level security;
revoke all privileges on table blank.page_public_access, blank.page_link_keys from public, anon, authenticated;

insert into blank.page_public_access (page_id, level, set_by)
  select l.page_id,
    case when bool_or(l.role = 'edit') then 'edit' else 'view' end,
    (array_agg(l.created_by order by l.created_at))[1]
  from blank.page_links l
  where l.active
  group by l.page_id
on conflict (page_id) do nothing;
update blank.page_links set active = false, revoked_at = coalesce(revoked_at, now()) where active;

drop function if exists blank.is_current_page_link(uuid, text, text, text);
drop function if exists blank.get_page_link_doc(uuid, text, text, text, bigint, text);
drop function if exists blank.append_page_link_update(uuid, text, text, text, text, bigint, text, text);
drop function if exists blank.project_page_link_doc(uuid, text, text, text, bigint, text, text, text);
drop function if exists blank.compact_page_link_doc(uuid, text, text, text, bigint, text, text);
drop function if exists blank.resolve_page_link(text, text, text);
drop function if exists blank.create_page_link(uuid, text);
drop function if exists blank.revoke_page_link(uuid, text);

-- The one place that decides what a visitor may do: the higher of the page's public level
-- (only when the vanity path matches the page) and the role of a live key (the key alone is
-- enough). A wrong or revoked key on a private page and a page that does not exist give the
-- same answer: null.
create or replace function blank.page_link_grant(
  p_page_id uuid, p_username_slug text, p_page_slug text, p_key_hash text
)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare v_public text; v_key text;
begin
  if not exists (select 1 from blank.pages p where p.id = p_page_id and p.deleted_at is null) then
    return null;
  end if;
  if p_username_slug is not null and p_page_slug is not null and exists (
    select 1 from blank.pages p
      join blank.usernames u on u.user_id = p.user_id
      join blank.page_slugs s on s.page_id = p.id and s.user_id = p.user_id
    where p.id = p_page_id and u.slug = p_username_slug and s.slug = p_page_slug
  ) then
    select a.level into v_public from blank.page_public_access a where a.page_id = p_page_id;
  end if;
  if p_key_hash is not null and p_key_hash ~ '^[0-9a-f]{64}$' then
    select k.role into v_key from blank.page_link_keys k
      where k.page_id = p_page_id and k.key_hash = decode(p_key_hash, 'hex') and k.revoked_at is null;
  end if;
  if v_public = 'edit' or v_key = 'edit' then return 'edit'; end if;
  if v_public = 'view' or v_key = 'view' then return 'view'; end if;
  return null;
end;
$$;
revoke all on function blank.page_link_grant(uuid, text, text, text) from public, anon, authenticated;

create or replace function blank.list_page_links(p_page_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_keys jsonb; v_level text;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (select 1 from blank.pages p where p.id = p_page_id and p.user_id = v_user and p.deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  select coalesce(a.level, 'private') into v_level
    from (select 1) x left join blank.page_public_access a on a.page_id = p_page_id;
  select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'role', k.role, 'label', k.label, 'key', k.key,
      'created_at', k.created_at, 'last_used_at', k.last_used_at) order by k.created_at), '[]'::jsonb)
    into v_keys from blank.page_link_keys k where k.page_id = p_page_id and k.revoked_at is null;
  return jsonb_build_object('public', v_level, 'keys', v_keys);
end;
$$;

-- Sharing needs a synced page. The vanity path is returned when set; only public access needs it.
create or replace function blank.assert_page_linkable(p_page_id uuid, p_user uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_page blank.pages%rowtype; v_username text; v_slug text;
begin
  select * into v_page from blank.pages where id = p_page_id for update;
  if not found or v_page.user_id <> p_user or v_page.deleted_at is not null then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if not v_page.crdt_enabled or not exists (select 1 from blank.page_docs d where d.page_id = p_page_id) then
    raise exception 'page must be synced before creating a link' using errcode = '22023';
  end if;
  select u.slug, s.slug into v_username, v_slug
    from blank.usernames u join blank.page_slugs s on s.user_id = u.user_id
    where u.user_id = p_user and s.page_id = p_page_id;
  return jsonb_build_object('username', v_username, 'slug', v_slug);
end;
$$;
revoke all on function blank.assert_page_linkable(uuid, uuid) from public, anon, authenticated;

create or replace function blank.set_page_public_level(p_page_id uuid, p_level text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_target jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_level not in ('private', 'view', 'edit') then
    raise exception 'invalid public access level' using errcode = '22023';
  end if;
  if p_level = 'private' then
    perform 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null for update;
    if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
    delete from blank.page_public_access where page_id = p_page_id;
    return jsonb_build_object('public', 'private');
  end if;
  v_target := blank.assert_page_linkable(p_page_id, v_user);
  if v_target->>'username' is null or v_target->>'slug' is null then
    raise exception 'username and page URL must be set before sharing' using errcode = '22023';
  end if;
  insert into blank.page_public_access (page_id, level, set_by) values (p_page_id, p_level, v_user)
    on conflict (page_id) do update set level = excluded.level, set_by = excluded.set_by, updated_at = now();
  return jsonb_build_object('public', p_level, 'username_slug', v_target->>'username', 'page_slug', v_target->>'slug');
end;
$$;

-- The Worker makes the key and sends it with its hash; the database checks they match.
create or replace function blank.create_page_link_key(
  p_page_id uuid, p_role text, p_label text, p_key text
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_id uuid; v_created timestamptz; v_label text := btrim(coalesce(p_label, ''));
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_role not in ('view', 'edit') or char_length(v_label) > 48
    or p_key is null or p_key !~ '^[A-Za-z0-9_-]{22,86}$' then
    raise exception 'invalid link' using errcode = '22023';
  end if;
  perform blank.assert_page_linkable(p_page_id, v_user);
  if (select count(*) from blank.page_link_keys k where k.page_id = p_page_id and k.revoked_at is null) >= 20 then
    raise exception 'a page can have at most 20 unlisted links' using errcode = '53400';
  end if;
  insert into blank.page_link_keys (page_id, role, key_hash, key, label, created_by)
    values (p_page_id, p_role, sha256(convert_to(p_key, 'UTF8')), p_key, v_label, v_user)
    returning id, created_at into v_id, v_created;
  return jsonb_build_object('id', v_id, 'role', p_role, 'label', v_label, 'key', p_key, 'created_at', v_created);
end;
$$;

create or replace function blank.revoke_page_link_key(p_page_id uuid, p_key_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_removed boolean;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  perform 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null for update;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  update blank.page_link_keys set revoked_at = now()
    where id = p_key_id and page_id = p_page_id and revoked_at is null;
  v_removed := found;
  return jsonb_build_object('removed', v_removed);
end;
$$;

-- Switches a live link between view and edit; the URL does not change.
create or replace function blank.set_page_link_key_role(p_page_id uuid, p_key_id uuid, p_role text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_changed boolean;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_role not in ('view', 'edit') then raise exception 'invalid link' using errcode = '22023'; end if;
  perform 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null for update;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  update blank.page_link_keys set role = p_role
    where id = p_key_id and page_id = p_page_id and revoked_at is null;
  v_changed := found;
  return jsonb_build_object('changed', v_changed, 'role', p_role);
end;
$$;

create or replace function blank.resolve_page_link(
  p_username_slug text default null, p_page_slug text default null, p_key_hash text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_page_id uuid; v_role text; v_result jsonb; v_username text; v_slug text;
begin
  if (p_username_slug is null) <> (p_page_slug is null) then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  if p_username_slug is not null then
    select p.id into v_page_id from blank.pages p
      join blank.usernames u on u.user_id = p.user_id
      join blank.page_slugs s on s.page_id = p.id and s.user_id = p.user_id
      where u.slug = p_username_slug and s.slug = p_page_slug and p.deleted_at is null;
  elsif p_key_hash ~ '^[0-9a-f]{64}$' then
    select k.page_id into v_page_id from blank.page_link_keys k
      where k.key_hash = decode(p_key_hash, 'hex') and k.revoked_at is null;
  end if;
  v_role := case when v_page_id is null then null
    else blank.page_link_grant(v_page_id, p_username_slug, p_page_slug, p_key_hash) end;
  if v_role is null then raise exception 'page link not found' using errcode = 'PT404'; end if;
  -- Throttled so a busy link does not write on every open.
  if p_key_hash ~ '^[0-9a-f]{64}$' then
    update blank.page_link_keys set last_used_at = now()
      where page_id = v_page_id and key_hash = decode(p_key_hash, 'hex') and revoked_at is null
        and (last_used_at is null or last_used_at < now() - interval '10 minutes');
  end if;
  select jsonb_build_object('page_id', p.id, 'role', v_role,
      'title', p.title, 'content', p.content, 'revision', p.revision,
      'updated_at', p.updated_at, 'crdt_enabled', p.crdt_enabled,
      'username_slug', p_username_slug, 'page_slug', p_page_slug)
    into v_result from blank.pages p where p.id = v_page_id;
  return v_result;
end;
$$;

create or replace function blank.get_page_link_doc(
  p_page_id uuid, p_username_slug text, p_page_slug text, p_key_hash text,
  p_since_seq bigint default 0, p_worker_key text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_role text; v_page blank.pages%rowtype; v_doc blank.page_docs%rowtype; v_updates jsonb;
begin
  if p_since_seq < 0 then raise exception 'invalid document cursor' using errcode = '22023'; end if;
  v_role := blank.page_link_grant(p_page_id, p_username_slug, p_page_slug, p_key_hash);
  if v_role is null then raise exception 'page link not found' using errcode = 'PT404'; end if;
  perform blank.assert_crdt_reader(p_worker_key);
  select * into v_page from blank.pages where id = p_page_id and deleted_at is null;
  select * into v_doc from blank.page_docs where page_id = p_page_id;
  select coalesce(jsonb_agg(jsonb_build_object('seq', u.seq::text, 'update', encode(u.doc_update, 'base64')) order by u.seq), '[]'::jsonb)
    into v_updates from blank.page_doc_updates u
    where u.page_id = p_page_id and u.seq > greatest(p_since_seq, coalesce(v_doc.compacted_seq, 0));
  return jsonb_build_object('page_id', v_page.id, 'role', v_role,
    'enabled', v_page.crdt_enabled, 'revision', v_page.revision, 'title', v_page.title, 'content', v_page.content,
    'head_seq', v_page.crdt_seq::text, 'compacted_seq', coalesce(v_doc.compacted_seq, 0)::text,
    'snapshot', case when v_doc.page_id is not null and (p_since_seq = 0 or p_since_seq < v_doc.compacted_seq)
      then encode(v_doc.state, 'base64') end, 'updates', v_updates);
end;
$$;

create or replace function blank.append_page_link_update(
  p_page_id uuid, p_username_slug text, p_page_slug text, p_key_hash text, p_update_base64 text, p_client_id bigint,
  p_author_label text, p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_page blank.pages%rowtype; v_owner uuid; v_change bigint; v_bytes bytea; v_role text;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if p_update_base64 is null
    or length(p_update_base64) > 5592408 or p_client_id is null or p_client_id < 0
    or p_author_label is null or char_length(p_author_label) > 48
    or p_author_label !~ '^[A-Za-z][A-Za-z -]*$' then
    raise exception 'invalid page link update' using errcode = '22023';
  end if;
  v_bytes := decode(p_update_base64, 'base64');
  if octet_length(v_bytes) not between 1 and 4194304 then raise exception 'invalid page link update' using errcode = '22023'; end if;
  v_role := blank.page_link_grant(p_page_id, p_username_slug, p_page_slug, p_key_hash);
  if v_role is null then raise exception 'page link not found' using errcode = 'PT404'; end if;
  if v_role <> 'edit' then raise exception 'page link is view only' using errcode = '22023'; end if;
  select user_id into v_owner from blank.pages where id = p_page_id and deleted_at is null;
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0) on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  -- Checked again under the lock so a revoke that committed while this waited still stops the write.
  if blank.page_link_grant(p_page_id, p_username_slug, p_page_slug, p_key_hash) is distinct from 'edit'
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

create or replace function blank.project_page_link_doc(
  p_page_id uuid, p_username_slug text, p_page_slug text, p_key_hash text, p_expected_head bigint,
  p_content text, p_title text, p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_page blank.pages%rowtype; v_owner uuid; v_change bigint;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if p_content is null or p_title is null or char_length(p_content) > 1000000 or char_length(p_title) > 48 then
    raise exception 'invalid CRDT projection' using errcode = '22023';
  end if;
  if blank.page_link_grant(p_page_id, p_username_slug, p_page_slug, p_key_hash) is distinct from 'edit' then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  select user_id into v_owner from blank.pages where id = p_page_id and deleted_at is null;
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0) on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  if blank.page_link_grant(p_page_id, p_username_slug, p_page_slug, p_key_hash) is distinct from 'edit'
    or v_page.deleted_at is not null or v_page.user_id is distinct from v_owner or not v_page.crdt_enabled then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  if v_page.crdt_seq <> p_expected_head then return jsonb_build_object('retry', true, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision); end if;
  if v_page.content = p_content and v_page.title = p_title then return jsonb_build_object('retry', false, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision); end if;
  update blank.page_change_clock set value = value + 1 where user_id = v_owner returning value into v_change;
  update blank.pages set title = p_title, content = p_content, revision = revision + 1, change_seq = v_change, updated_at = now()
    where id = p_page_id returning * into v_page;
  return jsonb_build_object('retry', false, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision);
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
  update blank.page_docs set state = decode(p_state_base64, 'base64'), compacted_seq = p_expected_head, updated_at = now()
    where page_id = p_page_id and compacted_seq < p_expected_head;
  delete from blank.page_doc_updates where page_id = p_page_id and seq <= p_expected_head;
  return jsonb_build_object('retry', false, 'compacted_seq', p_expected_head::text);
end;
$$;

revoke all on function blank.list_page_links(uuid) from public, anon;
revoke all on function blank.set_page_public_level(uuid, text) from public, anon;
revoke all on function blank.create_page_link_key(uuid, text, text, text) from public, anon;
revoke all on function blank.revoke_page_link_key(uuid, uuid) from public, anon;
revoke all on function blank.set_page_link_key_role(uuid, uuid, text) from public, anon;
revoke all on function blank.resolve_page_link(text, text, text) from public, authenticated;
revoke all on function blank.get_page_link_doc(uuid, text, text, text, bigint, text) from public, authenticated;
revoke all on function blank.append_page_link_update(uuid, text, text, text, text, bigint, text, text) from public, authenticated;
revoke all on function blank.project_page_link_doc(uuid, text, text, text, bigint, text, text, text) from public, authenticated;
revoke all on function blank.compact_page_link_doc(uuid, text, text, text, bigint, text, text) from public, authenticated;
grant execute on function blank.list_page_links(uuid) to authenticated;
grant execute on function blank.set_page_public_level(uuid, text) to authenticated;
grant execute on function blank.create_page_link_key(uuid, text, text, text) to authenticated;
grant execute on function blank.revoke_page_link_key(uuid, uuid) to authenticated;
grant execute on function blank.set_page_link_key_role(uuid, uuid, text) to authenticated;
grant execute on function blank.resolve_page_link(text, text, text) to anon, authenticated;
grant execute on function blank.get_page_link_doc(uuid, text, text, text, bigint, text) to anon, authenticated;
grant execute on function blank.append_page_link_update(uuid, text, text, text, text, bigint, text, text) to anon, authenticated;
grant execute on function blank.project_page_link_doc(uuid, text, text, text, bigint, text, text, text) to anon, authenticated;
grant execute on function blank.compact_page_link_doc(uuid, text, text, text, bigint, text, text) to anon, authenticated;
