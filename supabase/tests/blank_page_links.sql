-- Run after 20261210000000_blank_page_links.sql in the disposable production fixture.
\set ON_ERROR_STOP on
do $$ begin
  if not has_schema_privilege('anon', 'blank', 'USAGE') then raise exception 'anon cannot access link RPC schema'; end if;
end $$;
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000008', 'second@example.com', now())
on conflict (id) do nothing;
insert into blank.pages (id, user_id, title, content, revision, change_seq, crdt_enabled) values
  ('00000000-0000-0000-0000-000000000100', '00000000-0000-0000-0000-000000000001', 'Shared', 'shared text', 1, 0, true),
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000001', 'Other', 'other text', 1, 0, true),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000008', 'Second', 'second text', 1, 0, true);
insert into blank.page_docs (page_id, state) values
  ('00000000-0000-0000-0000-000000000100', '\x00'),
  ('00000000-0000-0000-0000-000000000101', '\x00'),
  ('00000000-0000-0000-0000-000000000102', '\x00');
insert into blank.crdt_worker_keys (key_hash) values (sha256(convert_to('links-test-worker-key', 'UTF8')))
on conflict do nothing;

create temporary table link_tokens (role text primary key, token text not null);
grant all on link_tokens to authenticated;
grant select on link_tokens to anon;
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
do $$
declare v jsonb;
begin
  v := blank.claim_username('Bob Marley');
  if v->>'slug' <> 'bob-marley' or (v->>'claimed')::boolean is not true then raise exception 'first username claim failed: %', v; end if;
  v := blank.check_username('BOB-MARLEY');
  if (v->>'available')::boolean is not true or v->>'slug' <> 'bob-marley' then raise exception 'same-account normalized username check failed: %', v; end if;
  v := blank.set_page_slug('00000000-0000-0000-0000-000000000100', 'A Page');
  if v->>'slug' <> 'a-page' then raise exception 'page slug normalization failed: %', v; end if;
  v := blank.check_page_slug('00000000-0000-0000-0000-000000000101', 'A-Page');
  if (v->>'available')::boolean is not false then raise exception 'page slug conflict was not detected: %', v; end if;
  insert into link_tokens select 'view', blank.create_page_link('00000000-0000-0000-0000-000000000100', 'view')->>'token';
  insert into link_tokens select 'edit', blank.create_page_link('00000000-0000-0000-0000-000000000100', 'edit')->>'token';
  v := blank.list_page_links('00000000-0000-0000-0000-000000000100');
  if jsonb_array_length(v->'links') <> 2 then raise exception 'owner could not list links: %', v; end if;
end $$;
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000008', true);
do $$
declare v jsonb;
begin
  v := blank.claim_username('BOB-MARLEY');
  if (v->>'claimed')::boolean is not false or v->>'slug' <> 'bob-marley' then raise exception 'normalized username collision was not rejected: %', v; end if;
  v := blank.set_page_slug('00000000-0000-0000-0000-000000000102', 'A Page');
  if v->>'slug' <> 'a-page' then raise exception 'same slug should be allowed under a different username: %', v; end if;
  begin
    perform blank.list_page_links('00000000-0000-0000-0000-000000000100');
    raise exception 'another user listed page capabilities';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.create_page_link('00000000-0000-0000-0000-000000000100', 'view');
    raise exception 'another user created a page capability';
  exception when sqlstate 'PT404' then null; end;
  begin
    perform blank.revoke_page_link('00000000-0000-0000-0000-000000000100', 'view');
    raise exception 'another user revoked a page capability';
  exception when sqlstate 'PT404' then null; end;
end $$;
commit;

-- Valid links expose only the bound page, and the edit role is checked again on writes.
begin;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare v jsonb; v_token text; v_page uuid := '00000000-0000-0000-0000-000000000100';
begin
  select token into v_token from link_tokens where role = 'view';
  v := blank.resolve_page_link(v_token);
  if v->>'page_id' <> v_page::text or v->>'role' <> 'view' or v->>'owner_id' <> '00000000-0000-0000-0000-000000000001' then
    raise exception 'view link did not resolve to only its page: %', v;
  end if;
  v := blank.get_page_link_doc(v_page, v_token, 0);
  if v->>'role' <> 'view' or v->>'page_id' <> v_page::text then raise exception 'view document isolation failed: %', v; end if;
  begin
    perform blank.get_page_link_doc('00000000-0000-0000-0000-000000000101', v_token, 0);
    raise exception 'a page link read another page';
  exception when no_data_found then null; when sqlstate 'PT404' then null; end;
  begin
    perform blank.append_page_link_update(v_page, v_token, 'AA==', 41, 'Mango', 'links-test-worker-key');
    raise exception 'view link appended an update';
  exception when insufficient_privilege then null; end;
  select token into v_token from link_tokens where role = 'edit';
  begin
    perform blank.get_page_link_doc('00000000-0000-0000-0000-000000000101', v_token, 0);
    raise exception 'edit link read another page';
  exception when sqlstate 'PT404' then null; end;
  v := blank.append_page_link_update(v_page, v_token, 'AA==', 42, 'Mango', 'links-test-worker-key');
  if v->>'seq' <> '1' then raise exception 'edit link append failed: %', v; end if;
  begin
    perform blank.resolve_page_link(repeat('f', 64));
    raise exception 'unknown token resolved';
  exception when sqlstate 'PT404' then null; end;
end $$;
reset role;
do $$ begin
  if not exists (select 1 from blank.page_doc_updates where page_id = '00000000-0000-0000-0000-000000000100' and author_id is null and author_label = 'Mango') then
    raise exception 'anonymous fruit attribution was not retained';
  end if;
end $$;
rollback;

-- Owners alone revoke/regenerate; revocation invalidates a capability immediately.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
do $$ declare v jsonb; v_old_token text; v_new_token text; begin
  select token into v_old_token from link_tokens where role = 'edit';
  v := blank.create_page_link('00000000-0000-0000-0000-000000000100', 'edit');
  v_new_token := v->>'token';
  if v_new_token = v_old_token then raise exception 'regeneration returned the previous token'; end if;
  begin
    perform blank.resolve_page_link(v_old_token);
    raise exception 'regeneration left the previous link valid';
  exception when sqlstate 'PT404' then null; end;
  if blank.resolve_page_link(v_new_token)->>'role' <> 'edit' then raise exception 'regenerated link did not resolve'; end if;
  perform blank.revoke_page_link('00000000-0000-0000-0000-000000000100', 'edit');
  begin
    perform blank.resolve_page_link(v_new_token);
    raise exception 'revoked link remained valid';
  exception when sqlstate 'PT404' then null; end;
end $$;
rollback;

do $$ begin
  if has_table_privilege('anon', 'blank.page_links', 'SELECT') or has_table_privilege('authenticated', 'blank.page_links', 'SELECT') then
    raise exception 'clients can read capability token storage directly';
  end if;
end $$;

drop table link_tokens;
delete from blank.pages where id in (
  '00000000-0000-0000-0000-000000000100',
  '00000000-0000-0000-0000-000000000101',
  '00000000-0000-0000-0000-000000000102'
);
delete from auth.users where id = '00000000-0000-0000-0000-000000000008';
delete from blank.crdt_worker_keys where key_hash = sha256(convert_to('links-test-worker-key', 'UTF8'));
