-- Run on the disposable fixture only. Never contacts the mail provider.
begin;
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000008', 'invitee@example.com', null);
do $$
declare
  owner_id constant uuid := '00000000-0000-0000-0000-000000000001';
  outsider_id constant uuid := '00000000-0000-0000-0000-000000000003';
  invitee_id constant uuid := '00000000-0000-0000-0000-000000000008';
  page_id constant uuid := '00000000-0000-0000-0000-000000000010';
  email constant text := 'invitee@example.com';
  reservation jsonb;
  retry jsonb;
  response jsonb;
  i int;
begin
  if has_function_privilege('anon', 'blank.reserve_page_invitation(uuid,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'blank.finish_page_invitation(uuid,text,uuid)', 'EXECUTE')
    or has_function_privilege('authenticated', 'blank.page_share_address_confirmed(text)', 'EXECUTE') then
    raise exception 'invitation RPC privileges are too broad';
  end if;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', invitee_id::text, true);
  begin
    perform blank.reserve_page_invitation(page_id, 'other@example.com', 'view');
    raise exception 'unconfirmed account could send mail';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', outsider_id::text, true);
  begin
    perform blank.reserve_page_invitation(page_id, email, 'view');
    raise exception 'nonowner could reserve an invitation';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform 1 from blank.page_invite_deliveries;
    raise exception 'client could see private delivery state';
  exception when insufficient_privilege then null; end;
  begin
    insert into blank.page_invite_attempts values (now(), outsider_id, '\x00');
    raise exception 'client could modify private attempt state';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  response := blank.reserve_page_invitation(page_id, ' Viewer@Example.com ', 'view');
  if response->'share'->>'email' is distinct from 'viewer@example.com' or response ? 'delivery_id' then
    raise exception 'registered user should get a share without any mail: %', response;
  end if;
  reservation := blank.reserve_page_invitation(page_id, ' Invitee@Example.com ', 'view');
  if reservation->>'delivery_id' is null or reservation->>'lease_id' is null then
    raise exception 'missing delivery reservation: %', reservation;
  end if;
  if jsonb_array_length(blank.list_page_shares(page_id)->'shares') <> 1 then
    raise exception 'a reservation granted access before accepted delivery';
  end if;
  if blank.reserve_page_invitation(page_id, email, 'edit') <> '{"limited":true}'::jsonb then
    raise exception 'simultaneous retry allowed a second send';
  end if;
  perform set_config('request.jwt.claim.sub', outsider_id::text, true);
  begin
    perform blank.finish_page_invitation(page_id, email, (reservation->>'lease_id')::uuid);
    raise exception 'nonowner finalized an invitation';
  exception when sqlstate 'PT404' then null; end;

  reset role;
  update blank.page_invite_deliveries set attempted_at = clock_timestamp() - interval '61 seconds';
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  retry := blank.reserve_page_invitation(page_id, email, 'view');
  if retry->>'delivery_id' is distinct from reservation->>'delivery_id'
    or retry->>'lease_id' is null or retry->>'lease_id' = reservation->>'lease_id' then
    raise exception 'retry did not preserve the provider idempotency key and renew the lease: %', retry;
  end if;
  begin
    perform blank.finish_page_invitation(page_id, email, (reservation->>'lease_id')::uuid);
    raise exception 'old delivery worker finalized a newer attempt';
  exception when sqlstate 'PT409' then null; end;
  response := blank.finish_page_invitation(page_id, email, (retry->>'lease_id')::uuid);
  if response->'share'->>'pending' is distinct from 'true' or response->'share'->>'role' is distinct from 'view' then
    raise exception 'unconfirmed recipient must be listed as invited: %', response;
  end if;
  response := blank.share_existing_page(page_id, email, 'edit');
  if response->'share'->>'pending' is distinct from 'true' or response->'share'->>'role' is distinct from 'edit' then
    raise exception 'pending access update should not need resending: %', response;
  end if;
  if not (blank.reserve_page_invitation(page_id, email, 'edit') ? 'share') then
    raise exception 'repeated Invite should return the existing share without sending';
  end if;
  perform set_config('request.jwt.claim.sub', invitee_id::text, true);
  if blank.shared_pages() <> '{"pages":[]}'::jsonb then raise exception 'unconfirmed recipient got access'; end if;
  perform set_config('request.jwt.claim.sub', outsider_id::text, true);
  if blank.shared_pages() <> '{"pages":[]}'::jsonb then raise exception 'unrelated user got access'; end if;

  reset role;
  update auth.users set email_confirmed_at = now() where id = invitee_id;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', invitee_id::text, true);
  response := blank.shared_pages()->'pages'->0;
  if response->>'id' is distinct from page_id::text or response->>'role' is distinct from 'edit' then
    raise exception 'confirmed matching user did not receive intended access: %', response;
  end if;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  if not exists (select 1 from jsonb_array_elements(blank.list_page_shares(page_id)->'shares') s
    where s->>'email' = email and s->>'pending' = 'false') then raise exception 'row did not convert after signup'; end if;
  perform blank.unshare_page(page_id, email);
  perform set_config('request.jwt.claim.sub', invitee_id::text, true);
  if blank.shared_pages() <> '{"pages":[]}'::jsonb then raise exception 'removed invitation still granted access'; end if;

  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  for i in 1..3 loop
    reservation := blank.reserve_page_invitation(page_id, 'cancelled@example.com', 'view');
    if reservation->>'lease_id' is null then raise exception 'unexpected recipient quota: %', reservation; end if;
    perform blank.unshare_page(page_id, 'cancelled@example.com');
    begin
      perform blank.finish_page_invitation(page_id, 'cancelled@example.com', (reservation->>'lease_id')::uuid);
      raise exception 'a revoked in-flight invitation was restored';
    exception when sqlstate 'PT409' then null; end;
  end loop;
  if blank.reserve_page_invitation(page_id, 'Cancelled@Example.com', 'view') <> '{"limited":true}'::jsonb then
    raise exception 'recipient budget bypassed by cancelling and resending';
  end if;
  for i in 1..5 loop
    reservation := blank.reserve_page_invitation(page_id, 'new' || i || '@example.com', 'view');
    if reservation->>'lease_id' is null then raise exception 'unexpected sender quota: %', reservation; end if;
  end loop;
  if blank.reserve_page_invitation(page_id, 'over-limit@example.com', 'view') <> '{"limited":true}'::jsonb then
    raise exception 'sender budget bypassed with unique recipients';
  end if;

  reset role;
  update blank.pages set deleted_at = now() where id = page_id;
  set local role authenticated;
  begin
    perform blank.reserve_page_invitation(page_id, 'deleted@example.com', 'view');
    raise exception 'deleted page allowed new invitation';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.finish_page_invitation(page_id, 'new5@example.com', (reservation->>'lease_id')::uuid);
    raise exception 'deleted page allowed invitation completion';
  exception when sqlstate 'PT404' then null; end;
end $$;
do $$
declare
  owner_id constant uuid := '00000000-0000-0000-0000-000000000003';
  page_id constant uuid := '00000000-0000-0000-0000-000000000020';
  first jsonb;
  retry jsonb;
  response jsonb;
begin
  reset role;
  insert into blank.pages (id, user_id) values (page_id, owner_id);
  insert into blank.page_shares (page_id, email, role, created_by)
    select page_id, 'held' || i || '@example.com', 'view', owner_id from generate_series(1, 98) i;
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', owner_id::text, true);
  first := blank.reserve_page_invitation(page_id, 'slot-a@example.com', 'view');
  if first->>'lease_id' is null then raise exception 'slot 99 was not reserved: %', first; end if;
  response := blank.reserve_page_invitation(page_id, 'slot-b@example.com', 'view');
  if response->>'lease_id' is null then raise exception 'slot 100 was not reserved: %', response; end if;
  begin
    perform blank.reserve_page_invitation(page_id, 'slot-c@example.com', 'view');
    raise exception 'an invitation was sent past the page limit';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'share limit reached' then raise; end if;
  end;
  begin
    perform blank.share_page(page_id, 'viewer@example.com', 'view');
    raise exception 'a direct share took an in-flight invitation slot';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'share limit reached' then raise; end if;
  end;
  begin
    perform blank.share_existing_page(page_id, 'viewer@example.com', 'view');
    raise exception 'an existing-account share took an in-flight invitation slot';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'share limit reached' then raise; end if;
  end;
  if (blank.share_page(page_id, 'held1@example.com', 'edit'))->'share'->>'role' is distinct from 'edit' then
    raise exception 'an existing role could not change at the page limit';
  end if;

  reset role;
  update blank.page_invite_deliveries set attempted_at = clock_timestamp() - interval '61 seconds'
    where email = 'slot-a@example.com';
  set local role authenticated;
  retry := blank.reserve_page_invitation(page_id, 'slot-a@example.com', 'view');
  if retry->>'delivery_id' is distinct from first->>'delivery_id' then
    raise exception 'a retry at the page limit did not reuse its slot: %', retry;
  end if;
  perform blank.finish_page_invitation(page_id, 'slot-a@example.com', (retry->>'lease_id')::uuid);
  perform blank.finish_page_invitation(page_id, 'slot-b@example.com', (response->>'lease_id')::uuid);
  if jsonb_array_length(blank.list_page_shares(page_id)->'shares') <> 100 then
    raise exception 'accepted deliveries did not all become shares';
  end if;

  perform blank.unshare_page(page_id, 'held2@example.com');
  reset role;
  insert into blank.page_invite_deliveries (page_id, email, role, delivery_id, lease_id, started_at, attempted_at)
    values (page_id, 'stale@example.com', 'view', gen_random_uuid(), gen_random_uuid(),
      clock_timestamp() - interval '24 hours', clock_timestamp() - interval '24 hours');
  set local role authenticated;
  if blank.share_page(page_id, 'viewer@example.com', 'view')->'share'->>'email' is distinct from 'viewer@example.com' then
    raise exception 'an expired delivery kept holding a page slot';
  end if;
end $$;
rollback;
