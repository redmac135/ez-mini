-- Run after 20261215000000_blank_link_levels_and_keys.sql, with blank_page_link_keys_seed.sql applied first.
\set ON_ERROR_STOP on
do $$
declare p_ids uuid[] := array[
  '00000000-0000-0000-0000-000000000300', '00000000-0000-0000-0000-000000000301',
  '00000000-0000-0000-0000-000000000302', '00000000-0000-0000-0000-000000000303'];
begin
  -- Migration of the old rows: active view -> view, active edit -> edit, both -> edit, revoked -> private.
  if (select level from blank.page_public_access where page_id = p_ids[1]) <> 'view'
    or (select level from blank.page_public_access where page_id = p_ids[2]) <> 'edit'
    or (select level from blank.page_public_access where page_id = p_ids[3]) <> 'edit'
    or exists (select 1 from blank.page_public_access where page_id = p_ids[4])
    or (select count(*) from blank.page_public_access) <> 3 then
    raise exception 'old link rows did not migrate to the public setting';
  end if;
  if exists (select 1 from blank.page_links where active) then raise exception 'the retired table still has active rows'; end if;
  if to_regprocedure('blank.is_current_page_link(uuid,text,text,text)') is not null
    or to_regprocedure('blank.create_page_link(uuid,text)') is not null
    or to_regprocedure('blank.revoke_page_link(uuid,text)') is not null
    or to_regprocedure('blank.resolve_page_link(text,text,text)') is null
    or to_regprocedure('blank.set_page_link_key_role(uuid,uuid,text)') is null then
    raise exception 'old link functions survived or the new resolver is missing';
  end if;
  if has_function_privilege('anon', 'blank.page_link_grant(uuid,text,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'blank.page_link_grant(uuid,text,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'blank.create_page_link_key(uuid,text,text,text)', 'EXECUTE')
    or has_function_privilege('anon', 'blank.set_page_link_key_role(uuid,uuid,text)', 'EXECUTE')
    or not has_function_privilege('anon', 'blank.append_page_link_update(uuid,text,text,text,text,bigint,text,text)', 'EXECUTE') then
    raise exception 'unexpected function privileges';
  end if;
end $$;

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000030', true);
do $$
declare v jsonb; vk text := 'view-key-0123456789abcdef'; ek text := 'edit-key-0123456789abcdef'; i int;
begin
  v := blank.create_page_link_key('00000000-0000-0000-0000-000000000304', 'view', '  Reviewers ', vk);
  if v->>'role' <> 'view' or v->>'label' <> 'Reviewers' or v->>'key' <> vk then
    raise exception 'view key creation failed: %', v;
  end if;
  perform blank.create_page_link_key('00000000-0000-0000-0000-000000000304', 'edit', 'Team', ek);
  v := blank.list_page_links('00000000-0000-0000-0000-000000000304');
  if v->>'public' <> 'private' or jsonb_array_length(v->'keys') <> 2 or v::text !~ vk or v::text ~* 'key_hash' then
    raise exception 'listing is wrong, lacks the key the owner shares, or exposes a hash: %', v;
  end if;
  begin perform blank.create_page_link_key('00000000-0000-0000-0000-000000000304', 'edit', 'dup', ek);
    raise exception 'a duplicate key was accepted';
  exception when unique_violation then null; end;
  begin perform blank.create_page_link_key('00000000-0000-0000-0000-000000000304', 'edit', 'short', 'abc');
    raise exception 'a short key was accepted';
  exception when sqlstate '22023' then null; end;
  -- An unlisted link names neither account nor page, so a page without a URL can have one.
  perform blank.create_page_link_key('00000000-0000-0000-0000-000000000305', 'view', '', repeat('a', 40));
  begin perform blank.create_page_link_key('00000000-0000-0000-0000-000000000306', 'view', '', repeat('b', 40));
    raise exception 'a link was created for another owner''s page';
  exception when sqlstate 'PT404' then null; end;
  -- /share#KEY is the unlisted link path, so no account may take that name.
  if (blank.check_username('Share')->>'available')::boolean is not false then raise exception 'the username share is available'; end if;
  begin perform blank.claim_username('share'); raise exception 'the username share was claimed';
  exception when sqlstate '22023' then null; end;
  begin perform blank.set_page_public_level('00000000-0000-0000-0000-000000000304', 'everyone');
    raise exception 'an unknown public level was accepted';
  exception when sqlstate '22023' then null; end;
end $$;
commit;

-- Unlisted keys: role and page come from the key, and nothing else opens a private page.
begin;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare v jsonb; vk text := encode(sha256(convert_to('view-key-0123456789abcdef','UTF8')),'hex'); ek text := encode(sha256(convert_to('edit-key-0123456789abcdef','UTF8')),'hex'); wk text := encode(sha256(convert_to('wrong-key-0123456789abcdef','UTF8')),'hex'); w text := 'link-keys-worker-key';
  p uuid := '00000000-0000-0000-0000-000000000304';
begin
  begin perform blank.resolve_page_link('key-owner', 'p304', null); raise exception 'vanity path alone opened an unlisted page';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.resolve_page_link('key-owner', 'p304', wk); raise exception 'a wrong key opened a page';
  exception when sqlstate 'PT404' then null; end;
  if (blank.resolve_page_link('key-owner', 'p300', wk))->>'role' <> 'view' then raise exception 'a stale key broke a public page'; end if;
  v := blank.resolve_page_link('key-owner', 'p304', vk);
  if v->>'role' <> 'view' or v->>'page_id' <> p::text or v ? 'owner_id' then raise exception 'view key resolve: %', v; end if;
  v := blank.resolve_page_link('key-owner', 'p304', ek);
  if v->>'role' <> 'edit' then raise exception 'edit key resolve: %', v; end if;
  begin perform blank.get_page_link_doc(p, 'key-owner', 'p304', null, 0, w); raise exception 'read without a key';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.get_page_link_doc(p, 'key-owner', 'p304', vk, 0, null); raise exception 'read without the Worker key';
  exception when sqlstate 'PT503' then null; end;
  begin perform blank.get_page_link_doc('00000000-0000-0000-0000-000000000306', 'key-owner', 'p304', vk, 0, w);
    raise exception 'a key read another page';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.get_page_link_doc('00000000-0000-0000-0000-000000000300', 'key-owner', 'p304', vk, 0, w);
    raise exception 'a key with a mismatched page id and path read';
  exception when sqlstate 'PT404' then null; end;
  if (blank.get_page_link_doc(p, 'key-owner', 'p304', vk, 0, w))->>'role' <> 'view' then raise exception 'view key read'; end if;
  begin perform blank.append_page_link_update(p, 'key-owner', 'p304', vk, 'AA==', 1, 'Mango', w);
    raise exception 'a view key appended';
  exception when sqlstate '22023' then null; end;
  begin perform blank.append_page_link_update(p, 'key-owner', 'p304', null, 'AA==', 1, 'Mango', w);
    raise exception 'an append without a key was accepted';
  exception when sqlstate 'PT404' then null; end;
  v := blank.append_page_link_update(p, 'key-owner', 'p304', ek, 'AA==', 2, 'Mango', w);
  if v->>'seq' <> '1' then raise exception 'edit key append: %', v; end if;
  begin perform 1 from blank.page_link_keys; raise exception 'anon read the key table';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  if (select last_used_at from blank.page_link_keys where key_hash = decode(encode(sha256(convert_to('edit-key-0123456789abcdef','UTF8')),'hex'), 'hex')) is null then
    raise exception 'use of a key was not recorded';
  end if;
end $$;
commit;

-- A key alone opens its page, and renaming the account or the page changes nothing about it.
begin;
set local role anon;
do $$
declare v jsonb; vk text := encode(sha256(convert_to('view-key-0123456789abcdef','UTF8')),'hex'); wk text := encode(sha256(convert_to('wrong-key-0123456789abcdef','UTF8')),'hex'); w text := 'link-keys-worker-key';
  p uuid := '00000000-0000-0000-0000-000000000304';
begin
  v := blank.resolve_page_link(null, null, vk);
  if v->>'role' <> 'view' or v->>'page_id' <> p::text then raise exception 'key-only resolve: %', v; end if;
  begin perform blank.resolve_page_link(null, null, wk); raise exception 'a wrong key resolved alone';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.resolve_page_link(null, null, null); raise exception 'resolve with nothing succeeded';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.resolve_page_link('key-owner', null, vk); raise exception 'half a vanity path succeeded';
  exception when sqlstate 'PT404' then null; end;
  if (blank.get_page_link_doc(p, null, null, vk, 0, w))->>'role' <> 'view' then raise exception 'key-only read'; end if;
  begin perform blank.get_page_link_doc('00000000-0000-0000-0000-000000000300', null, null, vk, 0, w);
    raise exception 'a key read a different page';
  exception when sqlstate 'PT404' then null; end;
end $$;
reset role;
update blank.page_slugs set slug = 'renamed-page' where page_id = '00000000-0000-0000-0000-000000000304';
update blank.usernames set slug = 'renamed-owner' where user_id = '00000000-0000-0000-0000-000000000030';
set local role anon;
do $$
declare vk text := encode(sha256(convert_to('view-key-0123456789abcdef','UTF8')),'hex');
begin
  if (blank.resolve_page_link(null, null, vk))->>'role' <> 'view' then raise exception 'a rename broke an unlisted link'; end if;
  if (blank.resolve_page_link('renamed-owner', 'p300', null))->>'role' <> 'view' then raise exception 'a rename broke a public page'; end if;
end $$;
reset role;
rollback;

-- The owner switches a link between view and edit without changing its URL.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000030', true);
do $$
declare id uuid; v jsonb;
begin
  select (k->>'id')::uuid into id from jsonb_array_elements(blank.list_page_links('00000000-0000-0000-0000-000000000304')->'keys') k where k->>'role' = 'view';
  perform blank.set_page_link_key_role('00000000-0000-0000-0000-000000000304', id, 'edit');
  select k into v from jsonb_array_elements(blank.list_page_links('00000000-0000-0000-0000-000000000304')->'keys') k where (k->>'id')::uuid = id;
  if v->>'role' <> 'edit' or v->>'key' <> 'view-key-0123456789abcdef' then raise exception 'role change: %', v; end if;
  begin perform blank.set_page_link_key_role('00000000-0000-0000-0000-000000000304', id, 'owner'); raise exception 'invalid role accepted';
  exception when sqlstate '22023' then null; end;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000031', true);
do $$ begin
  begin perform blank.set_page_link_key_role('00000000-0000-0000-0000-000000000304', gen_random_uuid(), 'edit'); raise exception 'a non-owner changed a link';
  exception when sqlstate 'PT404' then null; end;
end $$;
set local role anon;
do $$ begin
  begin perform blank.set_page_link_key_role('00000000-0000-0000-0000-000000000304', gen_random_uuid(), 'edit'); raise exception 'anon changed a link';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
rollback;

-- Revoking one key stops it on the next read and write and leaves other keys working.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000030', true);
do $$
declare v jsonb; id uuid;
begin
  select (k->>'id')::uuid into id from jsonb_array_elements(blank.list_page_links('00000000-0000-0000-0000-000000000304')->'keys') k where k->>'role' = 'edit';
  v := blank.revoke_page_link_key('00000000-0000-0000-0000-000000000304', id);
  if (v->>'removed')::boolean is not true then raise exception 'revoke failed: %', v; end if;
  if (blank.revoke_page_link_key('00000000-0000-0000-0000-000000000304', id)->>'removed')::boolean is not false then raise exception 'second revoke removed again'; end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000031', true);
do $$
begin
  begin perform blank.revoke_page_link_key('00000000-0000-0000-0000-000000000304', gen_random_uuid());
    raise exception 'a non-owner revoked a key';
  exception when sqlstate 'PT404' then null; end;
end $$;
commit;
reset role;
set local role anon;
do $$
declare ek text := encode(sha256(convert_to('edit-key-0123456789abcdef','UTF8')),'hex'); vk text := encode(sha256(convert_to('view-key-0123456789abcdef','UTF8')),'hex'); p uuid := '00000000-0000-0000-0000-000000000304'; w text := 'link-keys-worker-key';
begin
  begin perform blank.append_page_link_update(p, 'key-owner', 'p304', ek, 'AA==', 3, 'Mango', w); raise exception 'a revoked key appended';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.get_page_link_doc(p, 'key-owner', 'p304', ek, 0, w); raise exception 'a revoked key read';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.resolve_page_link('key-owner', 'p304', ek); raise exception 'a revoked key resolved';
  exception when sqlstate 'PT404' then null; end;
  if (blank.resolve_page_link('key-owner', 'p304', vk))->>'role' <> 'view' then raise exception 'revoking one key broke another'; end if;
end $$;
reset role;

-- Public levels: migrated pages, then the owner moving a page through all three.
begin;
set local role anon;
do $$
declare w text := 'link-keys-worker-key'; v jsonb;
begin
  if (blank.resolve_page_link('key-owner', 'p300', null))->>'role' <> 'view' then raise exception 'migrated public view'; end if;
  if (blank.resolve_page_link('key-owner', 'p301', null))->>'role' <> 'edit' then raise exception 'migrated public edit'; end if;
  begin perform blank.append_page_link_update('00000000-0000-0000-0000-000000000300', 'key-owner', 'p300', null, 'AA==', 4, 'Mango', w);
    raise exception 'public view accepted a write';
  exception when sqlstate '22023' then null; end;
  v := blank.append_page_link_update('00000000-0000-0000-0000-000000000301', 'key-owner', 'p301', null, 'AA==', 5, 'Mango', w);
  if v->>'seq' <> '1' then raise exception 'public edit write: %', v; end if;
  begin perform blank.resolve_page_link('key-owner', 'p303', null); raise exception 'a revoked old link opened a page';
  exception when sqlstate 'PT404' then null; end;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000030', true);
do $$
declare v jsonb; p uuid := '00000000-0000-0000-0000-000000000303';
begin
  v := blank.set_page_public_level(p, 'edit');
  if v->>'public' <> 'edit' or v->>'page_slug' <> 'p303' then raise exception 'set edit: %', v; end if;
  v := blank.set_page_public_level(p, 'view');
  if blank.list_page_links(p)->>'public' <> 'view' then raise exception 'set view'; end if;
  begin perform blank.set_page_public_level('00000000-0000-0000-0000-000000000305', 'view'); raise exception 'public without a page URL';
  exception when sqlstate '22023' then null; end;
  begin perform blank.set_page_public_level('00000000-0000-0000-0000-000000000306', 'view'); raise exception 'non-owner set a level';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.set_page_public_level('00000000-0000-0000-0000-000000000306', 'private'); raise exception 'non-owner set private';
  exception when sqlstate 'PT404' then null; end;
  v := blank.set_page_public_level(p, 'private');
  if blank.list_page_links(p)->>'public' <> 'private' then raise exception 'set private'; end if;
end $$;
reset role;
set local role anon;
do $$ begin
  begin perform blank.resolve_page_link('key-owner', 'p303', null); raise exception 'a private page resolved';
  exception when sqlstate 'PT404' then null; end;
end $$;
reset role;
rollback;

-- At most 20 active unlisted links per page.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000030', true);
do $$ declare i int; begin
  for i in 1..19 loop
    perform blank.create_page_link_key('00000000-0000-0000-0000-000000000302', 'view', 'n' || i, lpad(to_hex(i), 40, '0'));
  end loop;
  perform blank.create_page_link_key('00000000-0000-0000-0000-000000000302', 'view', 'last', lpad(to_hex(20), 40, '0'));
  begin perform blank.create_page_link_key('00000000-0000-0000-0000-000000000302', 'view', 'over', lpad(to_hex(21), 40, '0'));
    raise exception 'a 21st active link was accepted';
  exception when sqlstate '53400' then null; end;
end $$;
rollback;
