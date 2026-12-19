\set ON_ERROR_STOP on
-- Issue #73: migrate missing usernames without changing existing claims.
alter table auth.users add column raw_user_meta_data jsonb default '{}'::jsonb;
alter table auth.users add column created_at timestamptz default now();
insert into auth.users (id, email, raw_user_meta_data) values
  ('10000000-0000-0000-0000-000000000001', 'one@example.com', '{"display_name":"Taylor Chen"}'),
  ('10000000-0000-0000-0000-000000000002', 'two@example.com', '{"display_name":"Taylor Chen"}'),
  ('10000000-0000-0000-0000-000000000003', 'alex.smith@example.com', '{}'),
  ('10000000-0000-0000-0000-000000000004', 'reserved@example.com', '{"display_name":"Share"}'),
  ('10000000-0000-0000-0000-000000000005', 'existing@example.com', '{"display_name":"New Name"}');
insert into blank.usernames (user_id, username, slug) values
  ('10000000-0000-0000-0000-000000000005', 'Kept Name', 'kept-name');
\ir ../migrations/20261217000000_blank_default_usernames.sql

do $$
begin
  if (select slug from blank.usernames where user_id = '10000000-0000-0000-0000-000000000001') <> 'taylor-chen' then raise exception 'display name not normalized'; end if;
  if (select slug from blank.usernames where user_id = '10000000-0000-0000-0000-000000000002') <> 'taylor-chen-2' then raise exception 'conflicting name not suffixed'; end if;
  if (select slug from blank.usernames where user_id = '10000000-0000-0000-0000-000000000003') <> 'alex-smith' then raise exception 'email local part not used'; end if;
  if (select slug from blank.usernames where user_id = '10000000-0000-0000-0000-000000000004') <> 'share-2' then raise exception 'reserved route not avoided'; end if;
  if (select slug from blank.usernames where user_id = '10000000-0000-0000-0000-000000000005') <> 'kept-name' then raise exception 'existing claim changed'; end if;
end $$;
insert into auth.users (id, email, raw_user_meta_data) values
  ('10000000-0000-0000-0000-000000000006', 'six@example.com', '{"display_name":"Taylor Chen"}');
do $$
begin
  if (select slug from blank.usernames where user_id = '10000000-0000-0000-0000-000000000006') <> 'taylor-chen-3' then raise exception 'new account did not receive a unique default'; end if;
  perform set_config('request.jwt.claim.sub', '10000000-0000-0000-0000-000000000006', true);
  if (blank.claim_username('api')->>'claimed')::boolean is not false or (blank.claim_username('share')->>'claimed')::boolean is not false then raise exception 'reserved names were not reported as taken'; end if;
end $$;
