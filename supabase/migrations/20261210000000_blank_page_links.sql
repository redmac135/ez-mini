-- Capability links for Blank pages, plus globally unique username and per-user page slugs.
-- Existing account shares and page ownership remain unchanged. Link secrets are stored
-- only as SHA-256 hashes; the cleartext secret is returned only when a link is created.

create table if not exists blank.usernames (
  user_id uuid primary key references auth.users(id) on delete cascade,
  username text not null,
  slug text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint blank_username_slug_format check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 3 and 32)
);

create table if not exists blank.page_slugs (
  page_id uuid primary key references blank.pages(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) between 1 and 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, slug)
);
create index if not exists blank_page_slugs_user_idx on blank.page_slugs (user_id);

create table if not exists blank.page_links (
  page_id uuid not null references blank.pages(id) on delete cascade,
  role text not null check (role in ('view', 'edit')),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (page_id, role)
);
alter table blank.usernames enable row level security;
alter table blank.page_slugs enable row level security;
alter table blank.page_links enable row level security;
revoke all privileges on table blank.usernames, blank.page_slugs, blank.page_links from public, anon, authenticated;

-- Link edit authors may be unauthenticated. Preserve the existing actor ID when present,
-- and record a client-generated fruit label for anonymous capability-link edits.
alter table blank.page_doc_updates alter column author_id drop not null;
alter table blank.page_doc_updates add column if not exists author_label text;

create or replace function blank.normalized_username(p_username text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare v_slug text;
begin
  if p_username is null or char_length(btrim(p_username)) > 64
    or btrim(p_username) !~ '^[A-Za-z0-9 ._-]+$' then return null; end if;
  v_slug := trim(both '-' from regexp_replace(lower(btrim(p_username)), '[^a-z0-9]+', '-', 'g'));
  if char_length(v_slug) < 3 or char_length(v_slug) > 32
    or v_slug = any(array['admin','api','assets','auth','login','logout','pages','profile','settings','share','static','www'])
  then return null; end if;
  return v_slug;
end;
$$;
revoke all on function blank.normalized_username(text) from public, anon, authenticated;

create or replace function blank.normalized_page_slug(p_slug text)
returns text
language plpgsql immutable set search_path = ''
as $$
declare v_slug text;
begin
  if p_slug is null or char_length(btrim(p_slug)) > 96
    or btrim(p_slug) !~ '^[A-Za-z0-9 ._-]+$' then return null; end if;
  v_slug := trim(both '-' from regexp_replace(lower(btrim(p_slug)), '[^a-z0-9]+', '-', 'g'));
  if char_length(v_slug) < 1 or char_length(v_slug) > 64 then return null; end if;
  return v_slug;
end;
$$;
revoke all on function blank.normalized_page_slug(text) from public, anon, authenticated;

create or replace function blank.get_username()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce((select jsonb_build_object('username', u.username, 'slug', u.slug)
    from blank.usernames u where u.user_id = auth.uid()), '{}'::jsonb);
$$;

create or replace function blank.check_username(p_username text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_slug text := blank.normalized_username(p_username);
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_slug is null then return jsonb_build_object('available', false, 'slug', null); end if;
  return jsonb_build_object('available', not exists (
    select 1 from blank.usernames u where u.slug = v_slug and u.user_id <> auth.uid()), 'slug', v_slug);
end;
$$;

create or replace function blank.claim_username(p_username text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_slug text := blank.normalized_username(p_username);
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_slug is null then raise exception 'username must normalize to 3-32 letters or numbers' using errcode = '22023'; end if;
  -- Serialize normalized-name claims. The unique index remains the final race-safe guard.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('blank.username:' || v_slug, 0));
  if exists (select 1 from blank.usernames u where u.slug = v_slug and u.user_id <> v_user) then
    return jsonb_build_object('claimed', false, 'slug', v_slug);
  end if;
  insert into blank.usernames (user_id, username, slug) values (v_user, btrim(p_username), v_slug)
    on conflict (user_id) do update set username = excluded.username, slug = excluded.slug, updated_at = now();
  return jsonb_build_object('claimed', true, 'username', btrim(p_username), 'slug', v_slug);
exception when unique_violation then
  return jsonb_build_object('claimed', false, 'slug', v_slug);
end;
$$;

create or replace function blank.check_page_slug(p_page_id uuid, p_slug text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_slug text := blank.normalized_page_slug(p_slug);
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_slug is null then return jsonb_build_object('available', false, 'slug', null); end if;
  if not exists (select 1 from blank.pages p where p.id = p_page_id and p.user_id = v_user and p.deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  return jsonb_build_object('available', not exists (
    select 1 from blank.page_slugs s join blank.pages p on p.id = s.page_id
      where s.user_id = v_user and s.slug = v_slug and s.page_id <> p_page_id and p.deleted_at is null), 'slug', v_slug);
end;
$$;

create or replace function blank.set_page_slug(p_page_id uuid, p_slug text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_slug text := blank.normalized_page_slug(p_slug);
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_slug is null then raise exception 'page link must contain 1-64 letters or numbers' using errcode = '22023'; end if;
  if not exists (select 1 from blank.pages p where p.id = p_page_id and p.user_id = v_user and p.deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('blank.page-slug:' || v_user::text || ':' || v_slug, 0));
  -- Slugs for deleted pages can be reused by the same account.
  delete from blank.page_slugs s using blank.pages p
    where s.page_id = p.id and s.user_id = v_user and s.slug = v_slug and p.deleted_at is not null;
  insert into blank.page_slugs (page_id, user_id, slug) values (p_page_id, v_user, v_slug)
    on conflict (page_id) do update set user_id = excluded.user_id, slug = excluded.slug, updated_at = now();
  return jsonb_build_object('slug', v_slug);
exception when unique_violation then
  raise exception 'page link is already in use' using errcode = '23505';
end;
$$;

create or replace function blank.get_page_slug(p_page_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_result jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (select 1 from blank.pages p where p.id = p_page_id and p.user_id = v_user and p.deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  select jsonb_build_object('slug', s.slug, 'username_slug', u.slug) into v_result
    from blank.usernames u left join blank.page_slugs s on s.user_id = u.user_id and s.page_id = p_page_id
    where u.user_id = v_user;
  return coalesce(v_result, jsonb_build_object('slug', null, 'username_slug', null));
end;
$$;

create or replace function blank.list_page_links(p_page_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_links jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (select 1 from blank.pages p where p.id = p_page_id and p.user_id = v_user and p.deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('role', l.role, 'created_at', l.created_at)
    order by l.role), '[]'::jsonb) into v_links from blank.page_links l where l.page_id = p_page_id;
  return jsonb_build_object('links', v_links);
end;
$$;

create or replace function blank.create_page_link(p_page_id uuid, p_role text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_page blank.pages%rowtype; v_token text; v_username text; v_slug text;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_role not in ('view', 'edit') then raise exception 'invalid link role' using errcode = '22023'; end if;
  select * into v_page from blank.pages where id = p_page_id for update;
  if not found or v_page.user_id <> v_user or v_page.deleted_at is not null then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if not v_page.crdt_enabled or not exists (select 1 from blank.page_docs d where d.page_id = p_page_id) then
    raise exception 'page must be synced before creating a link' using errcode = '22023';
  end if;
  v_token := replace(pg_catalog.gen_random_uuid()::text, '-', '') || replace(pg_catalog.gen_random_uuid()::text, '-', '');
  insert into blank.page_links (page_id, role, token_hash, created_by)
    values (p_page_id, p_role, pg_catalog.sha256(pg_catalog.convert_to(v_token, 'UTF8')), v_user)
    on conflict (page_id, role) do update set token_hash = excluded.token_hash, created_by = excluded.created_by, created_at = now();
  select u.slug into v_username from blank.usernames u where u.user_id = v_user;
  select s.slug into v_slug from blank.page_slugs s where s.page_id = p_page_id and s.user_id = v_user;
  return jsonb_build_object('role', p_role, 'token', v_token, 'username_slug', v_username, 'page_slug', v_slug);
end;
$$;

create or replace function blank.revoke_page_link(p_page_id uuid, p_role text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_user uuid := auth.uid(); v_removed boolean;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_role not in ('view', 'edit') then raise exception 'invalid link role' using errcode = '22023'; end if;
  perform 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null for update;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  delete from blank.page_links where page_id = p_page_id and role = p_role;
  v_removed := found;
  return jsonb_build_object('removed', v_removed);
end;
$$;

-- This resolver exposes only the page the valid bearer link authorizes. It never returns
-- other pages, owner account metadata, or the stored token hash.
create or replace function blank.resolve_page_link(p_token text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_result jsonb;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception 'page link not found' using errcode = 'PT404'; end if;
  select jsonb_build_object('page_id', p.id, 'owner_id', p.user_id, 'role', l.role,
      'title', p.title, 'content', p.content, 'revision', p.revision,
      'updated_at', p.updated_at, 'crdt_enabled', p.crdt_enabled,
      'username_slug', u.slug, 'page_slug', s.slug)
    into v_result
    from blank.page_links l join blank.pages p on p.id = l.page_id
      left join blank.usernames u on u.user_id = p.user_id
      left join blank.page_slugs s on s.page_id = p.id and s.user_id = p.user_id
    where l.token_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8')) and p.deleted_at is null;
  if v_result is null then raise exception 'page link not found' using errcode = 'PT404'; end if;
  return v_result;
end;
$$;

create or replace function blank.get_page_link_doc(p_page_id uuid, p_token text, p_since_seq bigint default 0)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare v_link blank.page_links%rowtype; v_page blank.pages%rowtype; v_doc blank.page_docs%rowtype; v_updates jsonb;
begin
  if p_since_seq < 0 or p_token is null or p_token !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid document cursor' using errcode = '22023';
  end if;
  select l.* into v_link from blank.page_links l where l.page_id = p_page_id
    and l.token_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  select * into v_page from blank.pages where id = p_page_id and deleted_at is null;
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  select * into v_doc from blank.page_docs where page_id = p_page_id;
  select coalesce(jsonb_agg(jsonb_build_object('seq', u.seq::text, 'update', encode(u.doc_update, 'base64')) order by u.seq), '[]'::jsonb)
    into v_updates from blank.page_doc_updates u
    where u.page_id = p_page_id and u.seq > greatest(p_since_seq, coalesce(v_doc.compacted_seq, 0));
  return jsonb_build_object('page_id', v_page.id, 'owner_id', v_page.user_id, 'role', v_link.role,
    'enabled', v_page.crdt_enabled, 'revision', v_page.revision, 'title', v_page.title, 'content', v_page.content,
    'head_seq', v_page.crdt_seq::text, 'compacted_seq', coalesce(v_doc.compacted_seq, 0)::text,
    'snapshot', case when v_doc.page_id is not null and (p_since_seq = 0 or p_since_seq < v_doc.compacted_seq)
      then encode(v_doc.state, 'base64') end, 'updates', v_updates);
end;
$$;

create or replace function blank.append_page_link_update(
  p_page_id uuid, p_token text, p_update_base64 text, p_client_id bigint,
  p_author_label text, p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_link blank.page_links%rowtype; v_page blank.pages%rowtype; v_owner uuid; v_change bigint; v_bytes bytea;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' or p_update_base64 is null
    or length(p_update_base64) > 349528 or p_client_id is null or p_client_id < 0
    or p_author_label is null or char_length(p_author_label) > 48
    or p_author_label !~ '^[A-Za-z][A-Za-z -]*$' then
    raise exception 'invalid page link update' using errcode = '22023';
  end if;
  v_bytes := decode(p_update_base64, 'base64');
  if octet_length(v_bytes) not between 1 and 262144 then raise exception 'invalid page link update' using errcode = '22023'; end if;
  select l.* into v_link from blank.page_links l where l.page_id = p_page_id
    and l.token_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  if v_link.role <> 'edit' then raise exception 'page link is view only' using errcode = '42501'; end if;
  select user_id into v_owner from blank.pages where id = p_page_id and deleted_at is null;
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0) on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  select l.* into v_link from blank.page_links l where l.page_id = p_page_id
    and l.token_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  if not found or v_page.deleted_at is not null or v_page.user_id is distinct from v_owner then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  if v_link.role <> 'edit' then raise exception 'page link is view only' using errcode = '42501'; end if;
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
  p_page_id uuid, p_token text, p_expected_head bigint, p_content text, p_title text, p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_link blank.page_links%rowtype; v_page blank.pages%rowtype; v_owner uuid; v_change bigint;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if p_content is null or p_title is null or char_length(p_content) > 1000000 or char_length(p_title) > 48 then
    raise exception 'invalid CRDT projection' using errcode = '22023';
  end if;
  select l.* into v_link from blank.page_links l where l.page_id = p_page_id
    and l.token_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  if v_link.role <> 'edit' then raise exception 'page link is view only' using errcode = '42501'; end if;
  select user_id into v_owner from blank.pages where id = p_page_id and deleted_at is null;
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0) on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  select l.* into v_link from blank.page_links l where l.page_id = p_page_id
    and l.token_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  if not found or v_page.deleted_at is not null or v_page.user_id is distinct from v_owner or not v_page.crdt_enabled then
    raise exception 'page link not found' using errcode = 'PT404';
  end if;
  if v_link.role <> 'edit' then raise exception 'page link is view only' using errcode = '42501'; end if;
  if v_page.crdt_seq <> p_expected_head then return jsonb_build_object('retry', true, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision); end if;
  if v_page.content = p_content and v_page.title = p_title then return jsonb_build_object('retry', false, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision); end if;
  update blank.page_change_clock set value = value + 1 where user_id = v_owner returning value into v_change;
  update blank.pages set title = p_title, content = p_content, revision = revision + 1, change_seq = v_change, updated_at = now()
    where id = p_page_id returning * into v_page;
  return jsonb_build_object('retry', false, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision);
end;
$$;

create or replace function blank.compact_page_link_doc(
  p_page_id uuid, p_token text, p_expected_head bigint, p_state_base64 text, p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare v_link blank.page_links%rowtype; v_page blank.pages%rowtype;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if p_state_base64 is null or length(p_state_base64) > 4194304 then raise exception 'invalid CRDT snapshot' using errcode = '22023'; end if;
  select l.* into v_link from blank.page_links l where l.page_id = p_page_id
    and l.token_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  if v_link.role <> 'edit' then raise exception 'page link is view only' using errcode = '42501'; end if;
  select * into v_page from blank.pages where id = p_page_id and deleted_at is null for update;
  if not found then raise exception 'page link not found' using errcode = 'PT404'; end if;
  select l.* into v_link from blank.page_links l where l.page_id = p_page_id
    and l.token_hash = pg_catalog.sha256(pg_catalog.convert_to(p_token, 'UTF8'));
  if not found or v_link.role <> 'edit' then raise exception 'page link not found' using errcode = 'PT404'; end if;
  if v_page.crdt_seq <> p_expected_head then return jsonb_build_object('retry', true, 'head_seq', v_page.crdt_seq::text); end if;
  update blank.page_docs set state = decode(p_state_base64, 'base64'), compacted_seq = p_expected_head, updated_at = now()
    where page_id = p_page_id and compacted_seq < p_expected_head;
  delete from blank.page_doc_updates where page_id = p_page_id and seq <= p_expected_head;
  return jsonb_build_object('retry', false, 'compacted_seq', p_expected_head::text);
end;
$$;

revoke all on function blank.get_username() from public, anon;
revoke all on function blank.check_username(text) from public, anon;
revoke all on function blank.claim_username(text) from public, anon;
revoke all on function blank.check_page_slug(uuid, text) from public, anon;
revoke all on function blank.set_page_slug(uuid, text) from public, anon;
revoke all on function blank.get_page_slug(uuid) from public, anon;
revoke all on function blank.list_page_links(uuid) from public, anon;
revoke all on function blank.create_page_link(uuid, text) from public, anon;
revoke all on function blank.revoke_page_link(uuid, text) from public, anon;
revoke all on function blank.resolve_page_link(text) from public, authenticated;
revoke all on function blank.get_page_link_doc(uuid, text, bigint) from public, authenticated;
revoke all on function blank.append_page_link_update(uuid, text, text, bigint, text, text) from public, authenticated;
revoke all on function blank.project_page_link_doc(uuid, text, bigint, text, text, text) from public, authenticated;
revoke all on function blank.compact_page_link_doc(uuid, text, bigint, text, text) from public, authenticated;
grant usage on schema blank to anon;
grant execute on function blank.get_username() to authenticated;
grant execute on function blank.check_username(text) to authenticated;
grant execute on function blank.claim_username(text) to authenticated;
grant execute on function blank.check_page_slug(uuid, text) to authenticated;
grant execute on function blank.set_page_slug(uuid, text) to authenticated;
grant execute on function blank.get_page_slug(uuid) to authenticated;
grant execute on function blank.list_page_links(uuid) to authenticated;
grant execute on function blank.create_page_link(uuid, text) to authenticated;
grant execute on function blank.revoke_page_link(uuid, text) to authenticated;
grant execute on function blank.resolve_page_link(text) to anon, authenticated;
grant execute on function blank.get_page_link_doc(uuid, text, bigint) to anon, authenticated;
grant execute on function blank.append_page_link_update(uuid, text, text, bigint, text, text) to anon, authenticated;
grant execute on function blank.project_page_link_doc(uuid, text, bigint, text, text, text) to anon, authenticated;
grant execute on function blank.compact_page_link_doc(uuid, text, bigint, text, text) to anon, authenticated;
