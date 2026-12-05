-- Store one private token bucket per account, not per tab, session or address.
create table if not exists blank.share_recipient_lookup_budget (
  user_id uuid primary key references auth.users(id) on delete cascade,
  tokens numeric not null check (tokens >= 0),
  updated_at timestamptz not null
);
alter table blank.share_recipient_lookup_budget enable row level security;
revoke all privileges on table blank.share_recipient_lookup_budget from public, anon, authenticated;

create or replace function blank.charge_share_recipient_lookup(p_user uuid)
returns void
language plpgsql set search_path = ''
as $$
declare
  -- A burst covers several full 100-recipient pages, including rechecks when granting.
  v_capacity constant numeric := 1000;
  v_refill_per_second constant numeric := 2;
  v_budget blank.share_recipient_lookup_budget%rowtype;
  v_now timestamptz;
  v_available numeric;
begin
  insert into blank.share_recipient_lookup_budget (user_id, tokens, updated_at)
    values (p_user, v_capacity, clock_timestamp()) on conflict (user_id) do nothing;
  select * into strict v_budget from blank.share_recipient_lookup_budget
    where user_id = p_user for update;
  -- Sample after taking the row lock so parallel sessions cannot double-count refill.
  v_now := greatest(clock_timestamp(), v_budget.updated_at);
  v_available := least(v_capacity, v_budget.tokens +
    extract(epoch from v_now - v_budget.updated_at) * v_refill_per_second);
  if v_available < 1 then
    raise exception 'Too many account checks. Wait a moment and try again.' using errcode = 'PT429';
  end if;
  update blank.share_recipient_lookup_budget set tokens = v_available - 1, updated_at = v_now
    where user_id = p_user;
end;
$$;
revoke all on function blank.charge_share_recipient_lookup(uuid) from public, anon, authenticated;

-- The existing-account UI needs only an exact, confirmed-email match, never a user profile.
-- Keep the underlying share primitive available for the separately designed invitation flow.
create or replace function blank.lookup_share_recipient(p_email text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text := lower(btrim(p_email));
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_email is null or char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'invalid email address' using errcode = '22023';
  end if;
  perform blank.charge_share_recipient_lookup(v_user);
  return jsonb_build_object('exists', exists (
    select 1 from auth.users u where lower(btrim(u.email)) = v_email and u.email_confirmed_at is not null
  ));
end;
$$;

create or replace function blank.share_existing_page(p_page_id uuid, p_email text, p_role text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_share jsonb;
begin
  -- Treat someone else's page exactly like a missing page, as the base share RPC does.
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (select 1 from blank.pages where id = p_page_id and user_id = v_user and deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  -- Charge grant rechecks too, or this RPC would be an unmetered lookup.
  perform blank.charge_share_recipient_lookup(v_user);
  begin
    -- Apply role and page limits before checking existence. If no account
    -- matches, roll back only the provisional grant, not the debit.
    v_share := blank.share_page(p_page_id, p_email, p_role);
    perform 1 from auth.users u
      where lower(btrim(u.email)) = lower(btrim(p_email)) and u.email_confirmed_at is not null
      for share;
    if not found then raise exception 'No ez account' using errcode = 'PT422'; end if;
  exception when sqlstate 'PT422' then
    return jsonb_build_object('no_account', true);
  end;
  return v_share;
end;
$$;

revoke all on function blank.lookup_share_recipient(text) from public, anon;
revoke all on function blank.share_existing_page(uuid, text, text) from public, anon;
grant execute on function blank.lookup_share_recipient(text) to authenticated;
grant execute on function blank.share_existing_page(uuid, text, text) to authenticated;
