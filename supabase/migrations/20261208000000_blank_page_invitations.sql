-- Invitation delivery is Worker-only. These RPCs use the same owner authority as
-- email shares and do not provision accounts or issue login credentials.
alter table blank.page_shares add column invited_at timestamptz;

create table blank.page_invite_deliveries (
  page_id uuid not null references blank.pages(id) on delete cascade,
  email text not null,
  role text not null check (role in ('view', 'edit')),
  delivery_id uuid not null,
  lease_id uuid not null,
  started_at timestamptz not null,
  attempted_at timestamptz not null,
  primary key (page_id, email)
);
create index blank_page_invite_delivery_start_idx on blank.page_invite_deliveries (started_at);
create table blank.page_invite_attempts (
  attempted_at timestamptz not null,
  sender_id uuid not null,
  recipient_hash bytea not null
);
create index blank_page_invite_attempt_time_idx on blank.page_invite_attempts (attempted_at);
alter table blank.page_invite_deliveries enable row level security;
alter table blank.page_invite_attempts enable row level security;
revoke all on blank.page_invite_deliveries, blank.page_invite_attempts from public, anon, authenticated;

create or replace function blank.page_share_address_confirmed(p_email text)
returns boolean
language sql stable set search_path = ''
as $$
  select exists (select 1 from auth.users u
    where lower(btrim(u.email)) = p_email and u.email_confirmed_at is not null);
$$;
revoke all on function blank.page_share_address_confirmed(text) from public, anon, authenticated;

create or replace function blank.page_share_for_owner(p_share blank.page_shares)
returns jsonb
language sql stable set search_path = ''
as $$
  select (to_jsonb(p_share) - 'created_by' - 'invited_at') || jsonb_build_object(
    'pending', p_share.invited_at is not null and not blank.page_share_address_confirmed(p_share.email));
$$;
revoke all on function blank.page_share_for_owner(blank.page_shares) from public, anon, authenticated;

-- Shares and unexpired deliveries share one per-page recipient limit, checked under the page lock.
create or replace function blank.page_share_capacity_full(p_page_id uuid, p_email text)
returns boolean
language sql stable set search_path = ''
as $$
  select count(*) >= 100 from (
    select email from blank.page_shares where page_id = p_page_id and email <> p_email
    union
    select email from blank.page_invite_deliveries
      where page_id = p_page_id and email <> p_email and started_at > clock_timestamp() - interval '23 hours'
  ) recipients;
$$;
revoke all on function blank.page_share_capacity_full(uuid, text) from public, anon, authenticated;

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
  select * into v_page from blank.pages where id = p_page_id for update;
  if not found or v_page.user_id <> v_user or v_page.deleted_at is not null then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if exists (select 1 from auth.users u where u.id = v_user and lower(btrim(u.email)) = v_email) then
    raise exception 'a page cannot be shared with its owner' using errcode = '22023';
  end if;
  if not exists (select 1 from blank.page_shares where page_id = p_page_id and email = v_email)
    and blank.page_share_capacity_full(p_page_id, v_email) then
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

create or replace function blank.list_page_shares(p_page_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_shares jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (select 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  select coalesce(jsonb_agg(blank.page_share_for_owner(s) order by s.created_at, s.email), '[]'::jsonb)
    into v_shares from blank.page_shares s where s.page_id = p_page_id;
  return jsonb_build_object('shares', v_shares);
end;
$$;

create or replace function blank.share_existing_page(p_page_id uuid, p_email text, p_role text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text := lower(btrim(p_email));
  v_share blank.page_shares%rowtype;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (select 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  perform blank.charge_share_recipient_lookup(v_user);
  begin
    perform blank.share_page(p_page_id, v_email, p_role);
    select * into strict v_share from blank.page_shares where page_id = p_page_id and email = v_email;
    if v_share.invited_at is null then
      perform 1 from auth.users u where lower(btrim(u.email)) = v_email and u.email_confirmed_at is not null for share;
      if not found then raise exception 'No ez account' using errcode = 'PT422'; end if;
    end if;
  exception when sqlstate 'PT422' then
    return jsonb_build_object('no_account', true);
  end;
  return jsonb_build_object('share', blank.page_share_for_owner(v_share));
end;
$$;

create or replace function blank.unshare_page(p_page_id uuid, p_email text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text := lower(btrim(p_email));
  v_removed boolean;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  perform 1 from blank.pages where id = p_page_id and user_id = v_user for update;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  delete from blank.page_invite_deliveries where page_id = p_page_id and email = v_email;
  v_removed := found;
  delete from blank.page_shares where page_id = p_page_id and email = v_email;
  return jsonb_build_object('removed', v_removed or found);
end;
$$;

create or replace function blank.reserve_page_invitation(p_page_id uuid, p_email text, p_role text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_sender text := blank.confirmed_email(v_user);
  v_email text := lower(btrim(p_email));
  v_hash bytea;
  v_now timestamptz;
  v_delivery blank.page_invite_deliveries%rowtype;
  v_share blank.page_shares%rowtype;
  v_sender_count bigint;
  v_recipient_count bigint;
  v_total_count bigint;
begin
  if v_sender is null then raise exception 'Verify your email before inviting people.' using errcode = '42501'; end if;
  if p_role is null or p_role not in ('view', 'edit') then raise exception 'invalid share role' using errcode = '22023'; end if;
  if v_email is null or char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'invalid email address' using errcode = '22023';
  end if;
  if v_email = v_sender then raise exception 'a page cannot be shared with its owner' using errcode = '22023'; end if;
  if not exists (select 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  -- This is also an account check. Use the existing per-user lookup budget.
  perform blank.charge_share_recipient_lookup(v_user);
  perform 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null for update;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  if exists (select 1 from blank.page_shares s where s.page_id = p_page_id and s.email = v_email)
    or blank.page_share_address_confirmed(v_email) then
    perform blank.share_page(p_page_id, v_email, p_role);
    select * into strict v_share from blank.page_shares where page_id = p_page_id and email = v_email;
    return jsonb_build_object('share', blank.page_share_for_owner(v_share));
  end if;
  -- Serialize only the short reservation transaction, never the provider call.
  -- One rolling window covers different pages, sessions and senders.
  perform pg_advisory_xact_lock(191734522, 1208);
  v_now := clock_timestamp();
  v_hash := sha256(convert_to(v_email, 'UTF8'));
  delete from blank.page_invite_attempts where attempted_at <= v_now - interval '1 hour';
  select count(*) filter (where sender_id = v_user), count(*) filter (where recipient_hash = v_hash), count(*)
    into v_sender_count, v_recipient_count, v_total_count from blank.page_invite_attempts;
  if v_sender_count >= 10 or v_recipient_count >= 3 or v_total_count >= 100 then
    return jsonb_build_object('limited', true);
  end if;
  -- Retry with the same Resend idempotency key, within its 24-hour window.
  delete from blank.page_invite_deliveries where started_at <= v_now - interval '23 hours';
  select * into v_delivery from blank.page_invite_deliveries where page_id = p_page_id and email = v_email;
  if v_delivery.attempted_at > v_now - interval '1 minute' then
    return jsonb_build_object('limited', true);
  end if;
  if blank.page_share_capacity_full(p_page_id, v_email) then
    raise exception 'share limit reached' using errcode = 'P0001';
  end if;
  insert into blank.page_invite_attempts values (v_now, v_user, v_hash);
  insert into blank.page_invite_deliveries (page_id, email, role, delivery_id, lease_id, started_at, attempted_at)
    values (p_page_id, v_email, p_role, gen_random_uuid(), gen_random_uuid(), v_now, v_now)
    on conflict (page_id, email) do update
      set role = excluded.role, lease_id = excluded.lease_id, attempted_at = excluded.attempted_at
    returning * into v_delivery;
  return jsonb_build_object('delivery_id', v_delivery.delivery_id, 'lease_id', v_delivery.lease_id);
end;
$$;

create or replace function blank.finish_page_invitation(p_page_id uuid, p_email text, p_lease_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text := lower(btrim(p_email));
  v_role text;
  v_share blank.page_shares%rowtype;
begin
  if blank.confirmed_email(v_user) is null then raise exception 'authentication required' using errcode = '42501'; end if;
  perform 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null for update;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  delete from blank.page_invite_deliveries
    where page_id = p_page_id and email = v_email and lease_id = p_lease_id
      and attempted_at > clock_timestamp() - interval '1 minute'
    returning role into v_role;
  if not found then raise exception 'Invitation changed. Check access and try again.' using errcode = 'PT409'; end if;
  -- Never overwrite a share that appeared while the mail request was in flight.
  if not exists (select 1 from blank.page_shares where page_id = p_page_id and email = v_email) then
    perform blank.share_page(p_page_id, v_email, v_role);
  end if;
  update blank.page_shares set invited_at = coalesce(invited_at, now())
    where page_id = p_page_id and email = v_email returning * into strict v_share;
  return jsonb_build_object('share', blank.page_share_for_owner(v_share));
end;
$$;

revoke all on function blank.reserve_page_invitation(uuid, text, text) from public, anon;
revoke all on function blank.finish_page_invitation(uuid, text, uuid) from public, anon;
grant execute on function blank.reserve_page_invitation(uuid, text, text) to authenticated;
grant execute on function blank.finish_page_invitation(uuid, text, uuid) to authenticated;
