\set ON_ERROR_STOP on
-- The security review asks that a released public username not be claimable by someone else.
begin;
do $$
declare
  first_user constant uuid := '10000000-0000-0000-0000-000000000001';
  second_user constant uuid := '10000000-0000-0000-0000-000000000002';
  original_slug text;
  result jsonb;
begin
  select slug into original_slug from blank.usernames where user_id = first_user;
  perform set_config('request.jwt.claim.sub', first_user::text, true);
  result := blank.claim_username('River Notes');
  if (result->>'claimed')::boolean is not true then raise exception 'first rename failed'; end if;

  perform set_config('request.jwt.claim.sub', second_user::text, true);
  result := blank.check_username(original_slug);
  if (result->>'available')::boolean is not false then raise exception 'released username appears available'; end if;
  result := blank.claim_username(original_slug);
  if (result->>'claimed')::boolean is not false then raise exception 'another account claimed a released username'; end if;

  perform set_config('request.jwt.claim.sub', first_user::text, true);
  result := blank.claim_username(original_slug);
  if (result->>'claimed')::boolean is not true then raise exception 'original owner could not reclaim username'; end if;
  result := blank.claim_username('River Notes');
  if (result->>'claimed')::boolean is not true then raise exception 'second rename failed'; end if;
  delete from auth.users where id = first_user;

  perform set_config('request.jwt.claim.sub', second_user::text, true);
  result := blank.claim_username(original_slug);
  if (result->>'claimed')::boolean is not false then raise exception 'deleted account username was reused'; end if;
  result := blank.claim_username('River Notes');
  if (result->>'claimed')::boolean is not false then raise exception 'deleted account current username was reused'; end if;
  if has_table_privilege('anon', 'blank.username_reservations', 'select')
    or has_table_privilege('authenticated', 'blank.username_reservations', 'select') then
    raise exception 'username reservations are directly readable';
  end if;
end;
$$;
insert into auth.users (id, email, raw_user_meta_data) values
  ('10000000-0000-0000-0000-000000000011', 'river@example.com', '{"display_name":"River Notes"}');
do $$
begin
  if (select slug from blank.usernames where user_id = '10000000-0000-0000-0000-000000000011') = 'river-notes' then
    raise exception 'default username reused a deleted account username';
  end if;
end;
$$;
rollback;
