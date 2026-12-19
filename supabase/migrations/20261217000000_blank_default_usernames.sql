-- ez-phase: expand
-- Reserve application routes while reporting them as unavailable rather than malformed.
create or replace function blank.normalized_username(p_username text)
returns text language plpgsql immutable set search_path = '' as $$
declare v_slug text;
begin
  if p_username is null or char_length(btrim(p_username)) > 64
    or btrim(p_username) !~ '^[A-Za-z0-9 ._-]+$' then return null; end if;
  v_slug := trim(both '-' from regexp_replace(lower(btrim(p_username)), '[^a-z0-9]+', '-', 'g'));
  if char_length(v_slug) < 3 or char_length(v_slug) > 32 then return null; end if;
  return v_slug;
end;
$$;

create or replace function blank.username_reserved(p_slug text)
returns boolean language sql immutable set search_path = '' as $$
  select p_slug = any(array['admin','api','assets','auth','login','logout','pages','profile','settings','share','static','www']);
$$;
revoke all on function blank.username_reserved(text) from public, anon, authenticated;

create or replace function blank.check_username(p_username text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_slug text := blank.normalized_username(p_username);
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_slug is null then return jsonb_build_object('available', false, 'slug', null); end if;
  return jsonb_build_object('available', not blank.username_reserved(v_slug) and not exists (
    select 1 from blank.usernames u where u.slug = v_slug and u.user_id <> auth.uid()), 'slug', v_slug);
end;
$$;

create or replace function blank.claim_username(p_username text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_slug text := blank.normalized_username(p_username);
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_slug is null then raise exception 'username must normalize to 3-32 letters or numbers' using errcode = '22023'; end if;
  if blank.username_reserved(v_slug) then return jsonb_build_object('claimed', false, 'slug', v_slug); end if;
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

create or replace function blank.assign_default_username(p_user uuid, p_name text, p_email text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_base text;
  v_candidate text;
  v_suffix integer := 1;
  v_inserted integer;
begin
  if exists (select 1 from blank.usernames where user_id = p_user) then return; end if;
  v_base := coalesce(nullif(btrim(p_name), ''), nullif(btrim(p_email), ''), 'user');
  v_base := split_part(v_base, '@', 1);
  v_base := trim(both '-' from regexp_replace(lower(v_base), '[^a-z0-9]+', '-', 'g'));
  v_base := left(v_base, 32);
  v_base := trim(both '-' from v_base);
  if char_length(v_base) < 3 then v_base := 'user'; end if;
  loop
    v_candidate := case when v_suffix = 1 then v_base else
      rtrim(left(v_base, 32 - char_length(v_suffix::text) - 1), '-') || '-' || v_suffix::text end;
    if not blank.username_reserved(v_candidate) then
      insert into blank.usernames (user_id, username, slug) values (p_user, v_candidate, v_candidate)
        on conflict do nothing;
      get diagnostics v_inserted = row_count;
      if v_inserted = 1 or exists (select 1 from blank.usernames where user_id = p_user) then return; end if;
    end if;
    v_suffix := v_suffix + 1;
  end loop;
end;
$$;
revoke all on function blank.assign_default_username(uuid, text, text) from public, anon, authenticated;

-- Existing accounts retain any username they already chose.
do $$
declare account record;
begin
  for account in select id, coalesce(nullif(raw_user_meta_data->>'display_name', ''), nullif(raw_user_meta_data->>'user_name', ''), nullif(raw_user_meta_data->>'preferred_username', ''), nullif(raw_user_meta_data->>'full_name', ''), nullif(raw_user_meta_data->>'name', '')) as display_name, email from auth.users order by created_at, id loop
    perform blank.assign_default_username(account.id, account.display_name, account.email);
  end loop;
end;
$$;

create or replace function blank.assign_new_user_username()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform blank.assign_default_username(new.id, coalesce(nullif(new.raw_user_meta_data->>'display_name', ''), nullif(new.raw_user_meta_data->>'user_name', ''), nullif(new.raw_user_meta_data->>'preferred_username', ''), nullif(new.raw_user_meta_data->>'full_name', ''), nullif(new.raw_user_meta_data->>'name', '')), new.email);
  return new;
end;
$$;
revoke all on function blank.assign_new_user_username() from public, anon, authenticated;
create trigger blank_assign_new_user_username after insert on auth.users
for each row execute function blank.assign_new_user_username();
