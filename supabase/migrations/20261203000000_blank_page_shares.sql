-- Stage 1 of sharing a Blank page with another account by email.
-- Apply after 20261117000000_blank_page_sync.sql. Shares are keyed by a normalized email
-- address so a page can be shared before the recipient signs up. Access is resolved at
-- request time from the caller's confirmed account email, so it follows that address.
-- Clients never touch the table directly: every read and write goes through the
-- security-definer functions below, which enforce owner, view and edit access.
create table if not exists blank.page_shares (
  page_id uuid not null references blank.pages(id) on delete cascade,
  email text not null
    check (email = lower(btrim(email)) and char_length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+$'),
  role text not null check (role in ('view', 'edit')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (page_id, email)
);
create index if not exists blank_page_shares_email_idx on blank.page_shares (email);
alter table blank.page_shares enable row level security;
revoke all privileges on table blank.page_shares from public, anon, authenticated;

-- Internal: the caller's confirmed email, or null for anonymous or unconfirmed accounts.
create or replace function blank.confirmed_email(p_user uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select lower(btrim(u.email)) from auth.users u
    where u.id = p_user and u.email_confirmed_at is not null and coalesce(btrim(u.email), '') <> '';
$$;
revoke all on function blank.confirmed_email(uuid) from public, anon, authenticated;

-- Internal: the page as a recipient sees it. The change sequence is the owner's cursor.
create or replace function blank.shared_page_json(p_page blank.pages, p_role text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select (to_jsonb(p_page) - 'change_seq') || jsonb_build_object(
    'role', p_role,
    'owner_email', (select lower(u.email) from auth.users u where u.id = p_page.user_id));
$$;
revoke all on function blank.shared_page_json(blank.pages, text) from public, anon, authenticated;

create or replace function blank.list_page_shares(p_page_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_shares jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  -- Report a missing page and another account's page identically.
  if not exists (select 1 from blank.pages where id = p_page_id and user_id = v_user) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  select coalesce(jsonb_agg(to_jsonb(s) - 'created_by' order by s.created_at, s.email), '[]'::jsonb)
    into v_shares from blank.page_shares s where s.page_id = p_page_id;
  return jsonb_build_object('shares', v_shares);
end;
$$;

create or replace function blank.share_page(p_page_id uuid, p_email text, p_role text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text := lower(btrim(p_email));
  v_page blank.pages%rowtype;
  v_share blank.page_shares%rowtype;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_role is null or p_role not in ('view', 'edit') then
    raise exception 'invalid share role' using errcode = '22023';
  end if;
  if v_email is null or char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'invalid email address' using errcode = '22023';
  end if;
  -- Lock the page so the share limit is checked against a stable set of shares.
  select * into v_page from blank.pages where id = p_page_id for update;
  if not found or v_page.user_id <> v_user or v_page.deleted_at is not null then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if exists (select 1 from auth.users u where u.id = v_user and lower(btrim(u.email)) = v_email) then
    raise exception 'a page cannot be shared with its owner' using errcode = '22023';
  end if;
  if not exists (select 1 from blank.page_shares where page_id = p_page_id and email = v_email)
    and (select count(*) from blank.page_shares where page_id = p_page_id) >= 100 then
    raise exception 'share limit reached' using errcode = 'P0001';
  end if;
  insert into blank.page_shares (page_id, email, role, created_by)
    values (p_page_id, v_email, p_role, v_user)
    on conflict (page_id, email) do update
      set role = excluded.role,
        updated_at = case when blank.page_shares.role = excluded.role
          then blank.page_shares.updated_at else now() end
    returning * into v_share;
  return jsonb_build_object('share', to_jsonb(v_share) - 'created_by');
end;
$$;

create or replace function blank.unshare_page(p_page_id uuid, p_email text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_removed boolean;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (select 1 from blank.pages where id = p_page_id and user_id = v_user) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  delete from blank.page_shares where page_id = p_page_id and email = lower(btrim(p_email));
  v_removed := found;
  return jsonb_build_object('removed', v_removed);
end;
$$;

create or replace function blank.shared_pages()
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
  select coalesce(jsonb_agg(blank.shared_page_json(p, s.role) order by p.updated_at desc, p.id), '[]'::jsonb)
    into v_pages
    from blank.page_shares s join blank.pages p on p.id = s.page_id
    where s.email = v_email and p.deleted_at is null and p.user_id <> v_user;
  return jsonb_build_object('pages', v_pages);
end;
$$;

-- Editors change a shared page's title and content with the same compare-and-swap
-- revision as the owner. The accepted write advances the owner's change cursor, so the
-- owner's next sync receives it. Deletion and ownership stay with the owner.
create or replace function blank.write_shared_page(p_page jsonb, p_expected_revision bigint)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text;
  v_id uuid := (p_page->>'id')::uuid;
  v_owner uuid;
  v_role text;
  v_current blank.pages%rowtype;
  v_seq bigint;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_expected_revision is null then
    raise exception 'expected revision required' using errcode = '22023';
  end if;
  v_email := blank.confirmed_email(v_user);
  -- Check access before taking any lock, so callers without access cannot hold the
  -- owner's change clock. Missing pages and pages without access look the same.
  select p.user_id, s.role into v_owner, v_role
    from blank.pages p join blank.page_shares s on s.page_id = p.id
    where p.id = v_id and s.email = v_email and p.deleted_at is null and p.user_id <> v_user;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  if v_role <> 'edit' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  -- Lock in write_page's order: the owner's change clock, then the page.
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0)
    on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_current from blank.pages where id = v_id for update;
  select s.role into v_role from blank.page_shares s where s.page_id = v_id and s.email = v_email;
  if not found or v_current.id is null or v_current.user_id is distinct from v_owner
    or v_current.deleted_at is not null then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if v_role <> 'edit' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  if v_current.revision <> p_expected_revision then
    return jsonb_build_object('conflict', true, 'page', blank.shared_page_json(v_current, v_role));
  end if;
  update blank.page_change_clock set value = value + 1
    where user_id = v_owner returning value into v_seq;
  update blank.pages set
      title = coalesce(p_page->>'title', v_current.title),
      content = coalesce(p_page->>'content', v_current.content),
      updated_at = coalesce((p_page->>'updated_at')::timestamptz, now()),
      revision = revision + 1, change_seq = v_seq
    where id = v_id returning * into v_current;
  return jsonb_build_object('conflict', false, 'page', blank.shared_page_json(v_current, v_role));
end;
$$;

revoke all on function blank.list_page_shares(uuid) from public, anon;
revoke all on function blank.share_page(uuid, text, text) from public, anon;
revoke all on function blank.unshare_page(uuid, text) from public, anon;
revoke all on function blank.shared_pages() from public, anon;
revoke all on function blank.write_shared_page(jsonb, bigint) from public, anon;
grant execute on function blank.list_page_shares(uuid) to authenticated;
grant execute on function blank.share_page(uuid, text, text) to authenticated;
grant execute on function blank.unshare_page(uuid, text) to authenticated;
grant execute on function blank.shared_pages() to authenticated;
grant execute on function blank.write_shared_page(jsonb, bigint) to authenticated;
