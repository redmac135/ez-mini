-- ez-phase: expand
-- Keep names reserved even after an account changes its public URL or is deleted.
create table blank.username_reservations (
  slug text primary key,
  user_id uuid references auth.users(id) on delete set null
);
alter table blank.username_reservations enable row level security;
revoke all privileges on table blank.username_reservations from public, anon, authenticated;

-- Block username writes until both the backfill and its trigger are installed.
lock table blank.usernames in share row exclusive mode;
insert into blank.username_reservations (slug, user_id)
select slug, user_id from blank.usernames;

create function blank.reserve_username_slug()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_reserved integer;
begin
  insert into blank.username_reservations (slug, user_id) values (new.slug, new.user_id)
    on conflict (slug) do update set user_id = excluded.user_id
    where blank.username_reservations.user_id = excluded.user_id;
  get diagnostics v_reserved = row_count;
  if v_reserved = 0 then
    raise exception 'username unavailable' using errcode = '23505';
  end if;
  return new;
end;
$$;
revoke all on function blank.reserve_username_slug() from public, anon, authenticated;
create trigger blank_reserve_username_slug after insert or update of slug, user_id on blank.usernames
for each row execute function blank.reserve_username_slug();

create or replace function blank.check_username(p_username text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_slug text := blank.normalized_username(p_username);
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_slug is null then return jsonb_build_object('available', false, 'slug', null); end if;
  return jsonb_build_object('available', not blank.username_reserved(v_slug) and not exists (
    select 1 from blank.username_reservations r where r.slug = v_slug and r.user_id is distinct from auth.uid()), 'slug', v_slug);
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
  v_base := trim(both '-' from left(v_base, 32));
  if char_length(v_base) < 3 then v_base := 'user'; end if;
  loop
    v_candidate := case when v_suffix = 1 then v_base else
      rtrim(left(v_base, 32 - char_length(v_suffix::text) - 1), '-') || '-' || v_suffix::text end;
    if not blank.username_reserved(v_candidate) and not exists (
      select 1 from blank.username_reservations r where r.slug = v_candidate and r.user_id is distinct from p_user
    ) then
      begin
        insert into blank.usernames (user_id, username, slug) values (p_user, v_candidate, v_candidate)
          on conflict do nothing;
        get diagnostics v_inserted = row_count;
        if v_inserted = 1 or exists (select 1 from blank.usernames where user_id = p_user) then return; end if;
      exception when unique_violation then
        null;
      end;
    end if;
    v_suffix := v_suffix + 1;
  end loop;
end;
$$;
