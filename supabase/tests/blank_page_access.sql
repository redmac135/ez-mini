-- Run after 20261228000000_blank_page_access.sql on the bootstrap schema with a disposable
-- auth schema. Checks what get_page_access grants to accounts, public addresses and link keys.
\set ON_ERROR_STOP on
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000601', 'access-owner@example.com', now()),
  ('00000000-0000-0000-0000-000000000602', 'access-reader@example.com', now()),
  ('00000000-0000-0000-0000-000000000603', 'access-stranger@example.com', now());
insert into blank.crdt_worker_keys values (sha256(convert_to('access-worker-key', 'UTF8')), now());

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000601', false);
select blank.create_page_doc('00000000-0000-0000-0000-000000000651', now(), 'access-worker-key');
select blank.create_page_doc('00000000-0000-0000-0000-000000000652', now(), 'access-worker-key');
select blank.append_page_update('00000000-0000-0000-0000-000000000651',
  'AQEHAAQBB2NvbnRlbnQRQSByZWFsIHNhdmVkIHBhZ2UA', 7, null, 'access-worker-key');
select blank.project_page_doc('00000000-0000-0000-0000-000000000651', 1,
  E'Recipes\n![](photo:a1b2c3d4e5f6g7h8i9j0)', 'Recipes', 'access-worker-key');
select blank.create_page_link_key('00000000-0000-0000-0000-000000000651', 'edit', '', repeat('e', 40));
select blank.create_page_link_key('00000000-0000-0000-0000-000000000651', 'view', '', repeat('v', 40));
insert into blank.page_shares (page_id, email, role, created_by)
  values ('00000000-0000-0000-0000-000000000651', 'access-reader@example.com', 'view',
    '00000000-0000-0000-0000-000000000601');

create function pg_temp.access(p_key text default null, p_photo text default null,
  p_page uuid default '00000000-0000-0000-0000-000000000651', p_worker text default 'access-worker-key')
returns jsonb language sql as $$
  select blank.get_page_access(p_page, null, null,
    encode(sha256(convert_to(p_key, 'UTF8')), 'hex'), p_photo, p_worker)
$$;

-- As the owner: the role, the owner and the page's position, never its text.
do $$
declare v jsonb := pg_temp.access();
begin
  if v->>'role' <> 'owner' or v->>'owner_id' <> '00000000-0000-0000-0000-000000000601'
    or v->>'head_seq' <> '1' or (v->>'enabled')::boolean is not true
    or (v->>'shows_photo')::boolean is not false or v ? 'content' or v ? 'title' then
    raise exception 'FAIL: owner access %', v;
  end if;
end $$;

-- An account the page is shared with, view only. An edit link it also holds gives it more.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000602', false);
do $$
begin
  if pg_temp.access()->>'role' <> 'view' then raise exception 'FAIL: share recipient'; end if;
  if pg_temp.access(repeat('v', 40))->>'role' <> 'view' then raise exception 'FAIL: view key'; end if;
  if pg_temp.access(repeat('e', 40))->>'role' <> 'edit' then raise exception 'FAIL: best grant'; end if;
end $$;

-- A visitor without an account, as the Worker calls it for one.
begin;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare v jsonb; v_hash text := encode(sha256(convert_to(repeat('e', 40), 'UTF8')), 'hex');
begin
  v := blank.get_page_access('00000000-0000-0000-0000-000000000651', null, null, v_hash,
    'a1b2c3d4e5f6g7h8i9j0', 'access-worker-key');
  if v->>'role' <> 'edit' or (v->>'shows_photo')::boolean is not true then
    raise exception 'FAIL: visitor access %', v;
  end if;
  begin
    perform blank.get_page_access('00000000-0000-0000-0000-000000000651', null, null, v_hash);
    raise exception 'FAIL: a visitor asked without the Worker';
  exception when sqlstate 'PT503' then null; end;
end $$;
commit;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000603', false);
do $$
begin
  -- A photo the page does not show is not confirmed, even to someone with the link.
  if (pg_temp.access(repeat('e', 40), 'zzzzzzzzzzzzzzzzzzzz')->>'shows_photo')::boolean then
    raise exception 'FAIL: a photo of another page';
  end if;
  begin
    perform pg_temp.access(repeat('e', 40), 'a%');
    raise exception 'FAIL: a photo id that is a pattern was accepted';
  exception when sqlstate '22023' then null; end;
  -- No link, a wrong key, and a key for another page all look like a missing page.
  begin
    perform pg_temp.access();
    raise exception 'FAIL: a stranger got access';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform pg_temp.access(repeat('x', 40));
    raise exception 'FAIL: a wrong key got access';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform pg_temp.access(repeat('e', 40), null, '00000000-0000-0000-0000-000000000652');
    raise exception 'FAIL: a key opened another page';
  exception when sqlstate 'PT404' then null; end;
end $$;

-- A revoked key and a deleted page open nothing.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000601', false);
select blank.revoke_page_link_key('00000000-0000-0000-0000-000000000651', k.id)
  from blank.page_link_keys k where k.key = repeat('e', 40);
select set_config('request.jwt.claim.sub', '', false);
do $$
begin
  perform pg_temp.access(repeat('e', 40));
  raise exception 'FAIL: a revoked key got access';
exception when sqlstate 'PT404' then null; end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000601', false);
select blank.delete_page('00000000-0000-0000-0000-000000000651');
do $$
begin
  perform pg_temp.access(repeat('v', 40));
  raise exception 'FAIL: a deleted page got access';
exception when sqlstate 'PT404' then null; end $$;
select 'blank_page_access ok';
