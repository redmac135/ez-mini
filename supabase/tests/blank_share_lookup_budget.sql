-- Run in the disposable sharing fixture only. Roll back all fixture changes.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
do $$
begin
  -- Several full batches can be checked immediately, even with no refill.
  for i in 1..400 loop
    if blank.lookup_share_recipient(format('paste-%s@example.com', i)) <> '{"exists":false}'::jsonb then
      raise exception 'ordinary paste burst unexpectedly matched an account';
    end if;
  end loop;
end $$;
reset role;
-- Freeze refill to exercise the exact limit without sleeps or timing assumptions.
update blank.share_recipient_lookup_budget set tokens = 2, updated_at = clock_timestamp() + interval '1 day';
set local role authenticated;
do $$
begin
  if blank.share_existing_page('00000000-0000-0000-0000-000000000010', 'missing@example.com', 'view') <> '{"no_account":true}'::jsonb then
    raise exception 'missing account grant changed behavior';
  end if;
end $$;
reset role;
do $$
begin
  if (select tokens from blank.share_recipient_lookup_budget
        where user_id = '00000000-0000-0000-0000-000000000001') is distinct from 1 then
    raise exception 'missing grant did not debit the budget';
  end if;
end $$;
set local role authenticated;
do $$
begin
  if blank.lookup_share_recipient('viewer@example.com') <> '{"exists":true}'::jsonb then
    raise exception 'last available token did not return an exact match';
  end if;
  begin
    perform blank.lookup_share_recipient('missing@example.com');
    raise exception 'exhausted account lookup was allowed';
  exception when sqlstate 'PT429' then null; end;
  begin
    perform blank.share_existing_page('00000000-0000-0000-0000-000000000010', 'missing@example.com', 'view');
    raise exception 'grant recheck bypassed the lookup budget';
  exception when sqlstate 'PT429' then null; end;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', true);
  if blank.lookup_share_recipient('viewer@example.com') <> '{"exists":true}'::jsonb then
    raise exception 'one account exhausted another account''s budget';
  end if;
end $$;
reset role;
update blank.share_recipient_lookup_budget set updated_at = clock_timestamp() - interval '1 minute'
  where user_id = '00000000-0000-0000-0000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
do $$
begin
  if blank.lookup_share_recipient('missing@example.com') <> '{"exists":false}'::jsonb then
    raise exception 'exhausted account did not recover after refill';
  end if;
end $$;
rollback;
