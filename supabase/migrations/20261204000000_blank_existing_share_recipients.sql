-- The existing-account UI needs only an exact, confirmed-email match, never a user profile.
-- Keep the underlying share primitive available for the separately designed invitation flow.
create or replace function blank.lookup_share_recipient(p_email text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_email));
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_email is null or char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+$' then
    raise exception 'invalid email address' using errcode = '22023';
  end if;
  return jsonb_build_object('exists', exists (
    select 1 from auth.users u where lower(btrim(u.email)) = v_email and u.email_confirmed_at is not null
  ));
end;
$$;

create or replace function blank.share_existing_page(p_page_id uuid, p_email text, p_role text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
begin
  -- Treat someone else's page exactly like a missing page, as the base share RPC does.
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if not exists (select 1 from blank.pages where id = p_page_id and user_id = auth.uid() and deleted_at is null) then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  -- Recheck when granting, not just when the client creates an email chip.
  -- Lock the matched account through the grant so its email cannot change between them.
  perform 1 from auth.users u
    where lower(btrim(u.email)) = lower(btrim(p_email)) and u.email_confirmed_at is not null
    for share;
  if not found then raise exception 'No ez account' using errcode = 'PT422'; end if;
  return blank.share_page(p_page_id, p_email, p_role);
end;
$$;

revoke all on function blank.lookup_share_recipient(text) from public, anon;
revoke all on function blank.share_existing_page(uuid, text, text) from public, anon;
grant execute on function blank.lookup_share_recipient(text) to authenticated;
grant execute on function blank.share_existing_page(uuid, text, text) to authenticated;
