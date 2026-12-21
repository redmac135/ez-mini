-- Run ONLY in a disposable, empty PostgreSQL 17 database as postgres.
-- This fixture creates roles and schemas and models the catalog observed in production.
\set ON_ERROR_STOP on
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create schema blank;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth, blank to authenticated;
create table auth.users (id uuid primary key, email varchar(255), email_confirmed_at timestamptz);
insert into auth.users values
  ('00000000-0000-0000-0000-000000000001', 'owner@example.com', now()),
  ('00000000-0000-0000-0000-000000000003', 'outsider@example.com', now()),
  ('00000000-0000-0000-0000-000000000004', 'viewer@example.com', now()),
  ('00000000-0000-0000-0000-000000000005', 'Editor@Example.com', now()),
  ('00000000-0000-0000-0000-000000000006', 'unconfirmed@example.com', null),
  ('00000000-0000-0000-0000-000000000007', null, null);
create table blank.pages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on update cascade on delete cascade,
  title text not null default '', content text not null default '',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
alter table blank.pages enable row level security;
create policy pages_select on blank.pages for select to authenticated using (auth.uid() = user_id);
create policy pages_insert on blank.pages for insert to authenticated with check (auth.uid() = user_id);
create policy pages_update on blank.pages for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger blank_pages_updated_at before update on blank.pages for each row execute function public.set_updated_at();
grant all privileges on blank.pages to anon, authenticated, service_role;
alter default privileges in schema blank grant select, insert, update on tables to authenticated;
-- Exercise separately granted column ACLs, including PUBLIC and anon grants.
grant select (title), insert (title), update (content), references (id) on blank.pages to public, anon, authenticated;
insert into blank.pages (id, user_id, title, content) values
  ('00000000-0000-0000-0000-000000000010', '00000000-0000-0000-0000-000000000001', 'existing', 'draft');
-- Prove the fixture's RLS restricts ordinary reads before the migration.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000003', true);
do $$ begin
  if exists (select 1 from blank.pages) then raise exception 'fixture RLS leaked another user''s row'; end if;
  begin
    insert into blank.pages (user_id) values ('00000000-0000-0000-0000-000000000001');
    raise exception 'fixture RLS accepted cross-user insert';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
-- Execute the migration atomically, as required for a production cutover.
begin;
\ir ../migrations/20261117000000_blank_page_sync.sql
commit;

-- Validate effective privileges, owners, security-definer configuration, and default ACLs.
do $$
declare r text; p text; c record; f record;
begin
  if current_setting('server_version_num')::int / 10000 <> 17 then raise exception 'PostgreSQL 17 required'; end if;
  if not (select relrowsecurity and not relforcerowsecurity and pg_get_userbyid(relowner) = 'postgres' from pg_class where oid = 'blank.pages'::regclass) then raise exception 'pages ownership/RLS mismatch'; end if;
  if (select pg_get_userbyid(relowner) from pg_class where oid = 'blank.page_change_clock'::regclass) <> 'postgres' then raise exception 'clock ownership mismatch'; end if;
  for r in select unnest(array['anon', 'authenticated']) loop
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] loop
      if has_table_privilege(r, 'blank.pages', p) then raise exception '% still has table %', r, p; end if;
      if has_table_privilege(r, 'blank.page_change_clock', p) then raise exception '% still has clock %', r, p; end if;
    end loop;
    for c in select attname from pg_attribute where attrelid = 'blank.pages'::regclass and attnum > 0 and not attisdropped loop
      foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'] loop
        if has_column_privilege(r, 'blank.pages', c.attname, p) then raise exception '% still has column % on %', r, p, c.attname; end if;
      end loop;
    end loop;
  end loop;
  for f in select oid, proname, prosecdef, proconfig, proowner from pg_proc where oid in ('blank.sync_pages(text)'::regprocedure, 'blank.write_page(jsonb,bigint)'::regprocedure) loop
    if not f.prosecdef or pg_get_userbyid(f.proowner) <> 'postgres' or not ('search_path=""' = any(f.proconfig)) then raise exception 'unsafe function configuration: %', f.proname; end if;
    if not has_function_privilege('authenticated', f.oid, 'EXECUTE') or has_function_privilege('anon', f.oid, 'EXECUTE') then raise exception 'unsafe function grants: %', f.proname; end if;
  end loop;
  if not has_table_privilege('service_role', 'blank.pages', 'TRUNCATE') then raise exception 'privileged role access unexpectedly changed'; end if;
end $$;

begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
do $$
declare result jsonb; payload jsonb := '{"id":"00000000-0000-0000-0000-000000000010","title":"existing","content":"changed","created_at":"2001-01-01T00:00:00Z","updated_at":"2001-01-01T00:00:00Z","deleted_at":null}';
begin
  result := blank.sync_pages(null);
  if result->>'cursor' <> '0' or jsonb_array_length(result->'pages') <> 1 or result->'pages'->0->>'content' <> 'draft' then raise exception 'existing full sync failed: %', result; end if;
  result := blank.write_page(payload, 1);
  if (result->>'conflict')::boolean or (result->'page'->>'revision')::int <> 2 or (result->'page'->>'updated_at')::timestamptz <> now() then raise exception 'update/trigger failed: %', result; end if;
  result := blank.sync_pages('0');
  if result->>'cursor' <> '1' or result->'pages'->0->>'content' <> 'changed' then raise exception 'delta failed: %', result; end if;
  begin truncate blank.pages; raise exception 'unsafe truncate succeeded'; exception when insufficient_privilege then null; end;
  begin delete from blank.pages; raise exception 'unsafe delete succeeded'; exception when insufficient_privilege then null; end;
  begin insert into blank.pages (title) values ('unsafe'); raise exception 'unsafe insert succeeded'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', '', true);
  begin perform blank.sync_pages(null); raise exception 'unauthenticated sync succeeded'; exception when insufficient_privilege then null; end;
  begin perform blank.write_page(payload, 2); raise exception 'unauthenticated write succeeded'; exception when insufficient_privilege then null; end;
end $$;
rollback;

-- Existing regression suite covers CAS, cross-user access, tombstones and cursors.
\ir blank_page_sync.sql

-- Apply page sharing atomically and cover owner, view, edit and unauthorized access.
begin;
\ir ../migrations/20261203000000_blank_page_shares.sql
\ir ../migrations/20261204000000_blank_existing_share_recipients.sql
commit;
do $$
declare r text; p text; f record;
begin
  for r in select unnest(array['anon', 'authenticated']) loop
    foreach p in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] loop
      if has_table_privilege(r, 'blank.page_shares', p) then raise exception '% has page_shares %', r, p; end if;
      if has_table_privilege(r, 'blank.share_recipient_lookup_budget', p) then raise exception '% has lookup budget %', r, p; end if;
    end loop;
    if has_function_privilege(r, 'blank.charge_share_recipient_lookup(uuid)', 'EXECUTE') then
      raise exception '% can invoke the internal debit', r;
    end if;
  end loop;
  for f in select oid, proname, prosecdef, proconfig, proowner from pg_proc where pronamespace = 'blank'::regnamespace
      and proname in ('confirmed_email', 'shared_page_json', 'list_page_shares', 'share_page', 'unshare_page', 'shared_pages', 'write_shared_page', 'lookup_share_recipient', 'share_existing_page') loop
    if not f.prosecdef or pg_get_userbyid(f.proowner) <> 'postgres' or not ('search_path=""' = any(f.proconfig)) then raise exception 'unsafe function configuration: %', f.proname; end if;
    if has_function_privilege('anon', f.oid, 'EXECUTE') then raise exception 'anon can execute %', f.proname; end if;
    if has_function_privilege('authenticated', f.oid, 'EXECUTE') <> (f.proname not in ('confirmed_email', 'shared_page_json')) then
      raise exception 'unexpected authenticated grant on %', f.proname;
    end if;
  end loop;
end $$;
\ir blank_page_sharing.sql
\ir blank_share_lookup_budget.sql

begin;
\ir ../migrations/20261208000000_blank_page_invitations.sql
commit;
\ir blank_page_invitations.sql

-- Supabase provides realtime.send; this stub records doorbells instead of broadcasting.
create schema realtime;
create table realtime.sent (payload jsonb, event text, topic text, private boolean);
create function realtime.send(payload jsonb, event text, topic text, private boolean default true)
returns void language sql as $$ insert into realtime.sent values (payload, event, topic, private) $$;
grant usage on schema realtime to authenticated;
grant select on realtime.sent to authenticated;
begin;
\ir ../migrations/20261209000000_blank_page_crdt.sql
commit;
\ir blank_page_crdt.sql
-- Whole-text sync and sharing behave as before for pages without a document.
\ir blank_page_sync.sql
\ir blank_page_sharing.sql

-- Capability links and slug claims are an additive migration after CRDT page sync.
begin;
\ir ../migrations/20261210000000_blank_page_links.sql
commit;
\ir blank_page_links.sql

-- Document reads by anyone but the owner now need the Worker key. The earlier suites
-- describe the functions before this guard, so they are not run again after it.
begin;
\ir ../migrations/20261211000000_blank_page_doc_read_guard.sql
commit;
\ir blank_page_doc_read_guard.sql

-- Blank protocol 4: pages are created by their first document update, deleted by their owner,
-- and listed without their text. Additive, so it runs while the previous Worker still serves.
begin;
\ir ../migrations/20261214000000_blank_local_first.sql
commit;
\ir blank_page_local_first.sql

-- Whole-text sync is retired once the protocol 4 Worker is live.
begin;
\ir ../migrations/20261214000001_blank_retire_text_sync.sql
commit;
do $$
begin
  if to_regprocedure('blank.write_page(jsonb,bigint)') is not null
    or to_regprocedure('blank.write_shared_page(jsonb,bigint)') is not null
    or to_regprocedure('blank.sync_pages(text)') is not null
    or to_regprocedure('blank.shared_pages()') is not null
    or to_regprocedure('blank.seed_page_doc(uuid,bigint,text,text)') is not null then
    raise exception 'a whole-text sync function survived its retirement';
  end if;
end $$;
\ir blank_page_local_first.sql

-- Five access levels and revocable unlisted keys replace the two fixed link roles.
\ir blank_page_link_keys_seed.sql
begin;
\ir ../migrations/20261215000000_blank_link_levels_and_keys.sql
commit;
\ir blank_page_link_keys.sql

-- Which author first used each Yjs client id.
begin;
\ir ../migrations/20261216000000_blank_page_client_ids.sql
commit;
\ir blank_page_client_ids.sql

\ir blank_default_usernames.sql

-- Released public usernames stay reserved for their original owner.
begin;
\ir ../migrations/20261220000000_blank_username_reservations.sql
commit;
\ir blank_username_reservations.sql
