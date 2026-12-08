-- CRDT (Yjs) merging for Blank page text. Apply after the page sharing migrations.
-- A page's text becomes a Yjs document once a CRDT-capable client asks the Worker to
-- seed it. The document is stored as a compacted snapshot plus an append-only update
-- log. blank.pages.content and title stay a server-written plain-text projection, so
-- the change feed, search, export and older readers keep working.
-- The Worker is the only client of these RPCs. Direct access to the new tables stays
-- revoked, and the browser never receives a Supabase credential. Every RPC that writes
-- a document also requires the Worker's key, because only the Worker validates Yjs
-- bytes; a direct PostgREST call with a user's own token is refused.
alter table blank.pages add column if not exists crdt_seq bigint not null default 0;
alter table blank.pages add column if not exists crdt_enabled boolean not null default false;

create table if not exists blank.page_doc_updates (
  page_id uuid not null references blank.pages(id) on delete cascade,
  seq bigint not null,
  doc_update bytea not null,
  author_id uuid not null,
  client_id bigint,
  created_at timestamptz not null default now(),
  primary key (page_id, seq),
  constraint page_doc_update_size check (octet_length(doc_update) between 1 and 262144)
);

create table if not exists blank.page_docs (
  page_id uuid primary key references blank.pages(id) on delete cascade,
  state bytea not null,
  compacted_seq bigint not null default 0,
  format smallint not null default 1 check (format = 1),
  updated_at timestamptz not null default now()
);

-- SHA-256 hashes of the Worker's CRDT_WORKER_KEY. More than one row allows rotation.
create table if not exists blank.crdt_worker_keys (
  key_hash bytea primary key check (octet_length(key_hash) = 32),
  created_at timestamptz not null default now()
);

alter table blank.page_doc_updates enable row level security;
alter table blank.page_docs enable row level security;
alter table blank.crdt_worker_keys enable row level security;
revoke all privileges on table blank.page_doc_updates, blank.page_docs, blank.crdt_worker_keys
  from public, anon, authenticated;

-- Internal: refuses document writes that did not come through the Worker.
create or replace function blank.assert_crdt_worker(p_worker_key text)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_worker_key is null or not exists (
    select 1 from blank.crdt_worker_keys k
      where k.key_hash = pg_catalog.sha256(pg_catalog.convert_to(p_worker_key, 'UTF8'))
  ) then
    raise exception 'page documents are written only through the API' using errcode = '42501';
  end if;
end;
$$;
revoke all on function blank.assert_crdt_worker(text) from public, anon, authenticated;

-- Internal: the caller's access to a live page, or null. Owners get 'owner'; share
-- recipients get their role from their confirmed account email.
create or replace function blank.page_doc_role(p_page_id uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select case when p.user_id = auth.uid() then 'owner' else (
      select s.role from blank.page_shares s
        where s.page_id = p.id and s.email = blank.confirmed_email(auth.uid())
    ) end
    from blank.pages p
    where auth.uid() is not null and p.id = p_page_id and p.deleted_at is null;
$$;
revoke all on function blank.page_doc_role(uuid) from public, anon, authenticated;

-- Returns the snapshot (when the caller's cursor is behind compaction) and every update
-- after the cursor. Missing pages and pages without access look the same.
create or replace function blank.get_page_doc(p_page_id uuid, p_since_seq bigint default 0)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_role text;
  v_page blank.pages%rowtype;
  v_doc blank.page_docs%rowtype;
  v_since bigint := coalesce(p_since_seq, 0);
  v_updates jsonb;
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if v_since < 0 then raise exception 'invalid document cursor' using errcode = '22023'; end if;
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null then raise exception 'page not found' using errcode = 'PT404'; end if;
  select * into v_page from blank.pages where id = p_page_id;
  select * into v_doc from blank.page_docs where page_id = p_page_id;
  select coalesce(jsonb_agg(jsonb_build_object('seq', u.seq::text, 'update', encode(u.doc_update, 'base64'))
      order by u.seq), '[]'::jsonb)
    into v_updates
    from blank.page_doc_updates u
    where u.page_id = p_page_id and u.seq > greatest(v_since, coalesce(v_doc.compacted_seq, 0));
  return jsonb_build_object(
    'page_id', v_page.id,
    'owner_id', v_page.user_id,
    'role', v_role,
    'enabled', v_page.crdt_enabled,
    'revision', v_page.revision,
    'title', v_page.title,
    'content', v_page.content,
    'head_seq', v_page.crdt_seq::text,
    'compacted_seq', coalesce(v_doc.compacted_seq, 0)::text,
    'snapshot', case when v_doc.page_id is not null and (v_since = 0 or v_since < v_doc.compacted_seq)
      then encode(v_doc.state, 'base64') end,
    'updates', v_updates);
end;
$$;

-- Stores the canonical seed. The Worker builds it deterministically from the server's
-- own text at p_expected_revision, so every client merges onto the same base. The
-- revision guard stops a seed built from text that changed in the meantime.
create or replace function blank.seed_page_doc(
  p_page_id uuid,
  p_expected_revision bigint,
  p_state_base64 text,
  p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_page blank.pages%rowtype;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_state_base64 is null or length(p_state_base64) > 4194304 then
    raise exception 'invalid CRDT seed' using errcode = '22023';
  end if;
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null then raise exception 'page not found' using errcode = 'PT404'; end if;
  if v_role = 'view' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  select * into v_page from blank.pages where id = p_page_id for update;
  if v_page.crdt_enabled then
    return jsonb_build_object('conflict', false, 'enabled', true, 'revision', v_page.revision);
  end if;
  if p_expected_revision is null or v_page.revision <> p_expected_revision or v_page.deleted_at is not null then
    return jsonb_build_object('conflict', true, 'enabled', false, 'revision', v_page.revision);
  end if;
  insert into blank.page_docs (page_id, state) values (p_page_id, decode(p_state_base64, 'base64'))
    on conflict (page_id) do nothing;
  update blank.pages set crdt_enabled = true where id = p_page_id;
  return jsonb_build_object('conflict', false, 'enabled', true, 'revision', v_page.revision);
end;
$$;

-- Appends one Yjs update. It takes the owner's change clock and then the page, in
-- write_page's order, so the existing change feed tells every device the page changed.
-- The optional doorbell payload carries only the page ID and sequence; subscribers
-- fetch document bytes through the cookie-authenticated API.
create or replace function blank.append_page_update(
  p_page_id uuid,
  p_update_base64 text,
  p_client_id bigint,
  p_topic text default null,
  p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_owner uuid;
  v_page blank.pages%rowtype;
  v_bytes bytea;
  v_change bigint;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_update_base64 is null or length(p_update_base64) > 349528 or p_client_id is null or p_client_id < 0
    or (p_topic is not null and p_topic !~ '^blank:p:[A-Za-z0-9_-]{16,64}$') then
    raise exception 'invalid CRDT update' using errcode = '22023';
  end if;
  v_bytes := decode(p_update_base64, 'base64');
  if octet_length(v_bytes) not between 1 and 262144 then
    raise exception 'invalid CRDT update' using errcode = '22023';
  end if;
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null then raise exception 'page not found' using errcode = 'PT404'; end if;
  if v_role = 'view' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  select user_id into v_owner from blank.pages where id = p_page_id;
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0) on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  -- Re-check after locking: access can be revoked or the page deleted meanwhile.
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null or v_page.user_id is distinct from v_owner then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if v_role = 'view' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  if not v_page.crdt_enabled then raise exception 'page document is not seeded' using errcode = '22023'; end if;
  update blank.page_change_clock set value = value + 1 where user_id = v_owner returning value into v_change;
  update blank.pages set crdt_seq = crdt_seq + 1, revision = revision + 1, change_seq = v_change,
      updated_at = now()
    where id = p_page_id returning * into v_page;
  insert into blank.page_doc_updates (page_id, seq, doc_update, author_id, client_id)
    values (p_page_id, v_page.crdt_seq, v_bytes, auth.uid(), p_client_id);
  if p_topic is not null then
    perform realtime.send(jsonb_build_object('page_id', p_page_id::text, 'head_seq', v_page.crdt_seq::text),
      'doc', p_topic, false);
  end if;
  return jsonb_build_object('seq', v_page.crdt_seq::text, 'revision', v_page.revision);
end;
$$;

-- Writes the Worker's plain-text projection of the document at p_expected_head. A
-- caller that raced a newer append gets retry=true and projects again.
create or replace function blank.project_page_doc(
  p_page_id uuid,
  p_expected_head bigint,
  p_content text,
  p_title text,
  p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_owner uuid;
  v_page blank.pages%rowtype;
  v_change bigint;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_content is null or p_title is null or char_length(p_content) > 1000000 or char_length(p_title) > 48 then
    raise exception 'invalid CRDT projection' using errcode = '22023';
  end if;
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null then raise exception 'page not found' using errcode = 'PT404'; end if;
  if v_role = 'view' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  select user_id into v_owner from blank.pages where id = p_page_id;
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0) on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_page from blank.pages where id = p_page_id for update;
  if v_page.user_id is distinct from v_owner or v_page.deleted_at is not null or not v_page.crdt_enabled then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if v_page.crdt_seq <> p_expected_head then
    return jsonb_build_object('retry', true, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision);
  end if;
  if v_page.content = p_content and v_page.title = p_title then
    return jsonb_build_object('retry', false, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision);
  end if;
  update blank.page_change_clock set value = value + 1 where user_id = v_owner returning value into v_change;
  update blank.pages set title = p_title, content = p_content, revision = revision + 1, change_seq = v_change,
      updated_at = now()
    where id = p_page_id returning * into v_page;
  return jsonb_build_object('retry', false, 'head_seq', v_page.crdt_seq::text, 'revision', v_page.revision);
end;
$$;

-- Folds updates up to p_expected_head into the snapshot. Clients whose cursor is behind
-- the compacted sequence receive the snapshot on their next read.
create or replace function blank.compact_page_doc(
  p_page_id uuid,
  p_expected_head bigint,
  p_state_base64 text,
  p_worker_key text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_role text;
  v_page blank.pages%rowtype;
begin
  perform blank.assert_crdt_worker(p_worker_key);
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_state_base64 is null or length(p_state_base64) > 4194304 then
    raise exception 'invalid CRDT snapshot' using errcode = '22023';
  end if;
  v_role := blank.page_doc_role(p_page_id);
  if v_role is null then raise exception 'page not found' using errcode = 'PT404'; end if;
  if v_role = 'view' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  select * into v_page from blank.pages where id = p_page_id for update;
  if v_page.crdt_seq <> p_expected_head then
    return jsonb_build_object('retry', true, 'head_seq', v_page.crdt_seq::text);
  end if;
  update blank.page_docs set state = decode(p_state_base64, 'base64'), compacted_seq = p_expected_head,
    updated_at = now() where page_id = p_page_id and compacted_seq < p_expected_head;
  delete from blank.page_doc_updates where page_id = p_page_id and seq <= p_expected_head;
  return jsonb_build_object('retry', false, 'compacted_seq', p_expected_head::text);
end;
$$;

-- Whole-page writes keep working for pages without a document. Once a page has a
-- document, its title and text belong to the document: a write may change only the
-- tombstone and timestamps, and must omit title and content. Old clients always send
-- both, so they get a conflict and keep their draft as a conflict copy instead of
-- overwriting merged text.
create or replace function blank.write_page(p_page jsonb, p_expected_revision bigint)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_id uuid := (p_page->>'id')::uuid;
  v_current blank.pages%rowtype;
  v_seq bigint;
  v_text_write boolean := p_page ? 'content' or p_page ? 'title';
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  insert into blank.page_change_clock (user_id, value) values (v_user, 0)
    on conflict (user_id) do nothing;
  select value into v_seq from blank.page_change_clock where user_id = v_user for update;
  select * into v_current from blank.pages where id = v_id for update;
  if found then
    if v_current.user_id <> v_user then
      return jsonb_build_object('conflict', true, 'page', null);
    end if;
    if p_expected_revision is null or v_current.revision <> p_expected_revision
      or v_current.crdt_enabled = v_text_write then
      return jsonb_build_object('conflict', true, 'page', to_jsonb(v_current));
    end if;
  else
    if p_expected_revision is not null or not v_text_write then
      return jsonb_build_object('conflict', true, 'page', null);
    end if;
  end if;
  -- Serialize accepted writes per account so sequence assignment follows commit order.
  update blank.page_change_clock set value = value + 1
    where user_id = v_user returning value into v_seq;
  if v_current.id is not null then
    update blank.pages set
        title = case when crdt_enabled then title else p_page->>'title' end,
        content = case when crdt_enabled then content else p_page->>'content' end,
        updated_at = (p_page->>'updated_at')::timestamptz,
        deleted_at = (p_page->>'deleted_at')::timestamptz,
        revision = revision + 1, change_seq = v_seq
      where id = v_id and user_id = v_user returning * into v_current;
  else
    insert into blank.pages (id, user_id, title, content, created_at, updated_at, deleted_at, revision, change_seq)
      values (v_id, v_user, p_page->>'title', p_page->>'content',
        (p_page->>'created_at')::timestamptz, (p_page->>'updated_at')::timestamptz,
        (p_page->>'deleted_at')::timestamptz, 1, v_seq)
      on conflict (id) do nothing returning * into v_current;
    if not found then return jsonb_build_object('conflict', true, 'page', null); end if;
  end if;
  return jsonb_build_object('conflict', false, 'page', to_jsonb(v_current));
end;
$$;

-- Shared editors without a CRDT client keep the whole-text path for pages without a
-- document. Pages with a document only accept text through append_page_update.
create or replace function blank.write_shared_page(p_page jsonb, p_expected_revision bigint)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text;
  v_id uuid := (p_page->>'id')::uuid;
  v_owner uuid;
  v_role text;
  v_current blank.pages%rowtype;
  v_seq bigint;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_expected_revision is null then
    raise exception 'expected revision required' using errcode = '22023';
  end if;
  v_email := blank.confirmed_email(v_user);
  -- Check access before taking any lock, so callers without access cannot hold the
  -- owner's change clock. Missing pages and pages without access look the same.
  select p.user_id, s.role into v_owner, v_role
    from blank.pages p join blank.page_shares s on s.page_id = p.id
    where p.id = v_id and s.email = v_email and p.deleted_at is null and p.user_id <> v_user;
  if not found then raise exception 'page not found' using errcode = 'PT404'; end if;
  if v_role <> 'edit' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  -- Lock in write_page's order: the owner's change clock, then the page.
  insert into blank.page_change_clock (user_id, value) values (v_owner, 0)
    on conflict (user_id) do nothing;
  perform 1 from blank.page_change_clock where user_id = v_owner for update;
  select * into v_current from blank.pages where id = v_id for update;
  select s.role into v_role from blank.page_shares s where s.page_id = v_id and s.email = v_email;
  if not found or v_current.id is null or v_current.user_id is distinct from v_owner
    or v_current.deleted_at is not null then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  if v_role <> 'edit' then raise exception 'page is shared view only' using errcode = '42501'; end if;
  if v_current.revision <> p_expected_revision or v_current.crdt_enabled then
    return jsonb_build_object('conflict', true, 'page', blank.shared_page_json(v_current, v_role));
  end if;
  update blank.page_change_clock set value = value + 1
    where user_id = v_owner returning value into v_seq;
  update blank.pages set
      title = coalesce(p_page->>'title', v_current.title),
      content = coalesce(p_page->>'content', v_current.content),
      updated_at = coalesce((p_page->>'updated_at')::timestamptz, now()),
      revision = revision + 1, change_seq = v_seq
    where id = v_id returning * into v_current;
  return jsonb_build_object('conflict', false, 'page', blank.shared_page_json(v_current, v_role));
end;
$$;

revoke all on function blank.get_page_doc(uuid, bigint) from public, anon;
revoke all on function blank.seed_page_doc(uuid, bigint, text, text) from public, anon;
revoke all on function blank.append_page_update(uuid, text, bigint, text, text) from public, anon;
revoke all on function blank.project_page_doc(uuid, bigint, text, text, text) from public, anon;
revoke all on function blank.compact_page_doc(uuid, bigint, text, text) from public, anon;
grant execute on function blank.get_page_doc(uuid, bigint) to authenticated;
grant execute on function blank.seed_page_doc(uuid, bigint, text, text) to authenticated;
grant execute on function blank.append_page_update(uuid, text, bigint, text, text) to authenticated;
grant execute on function blank.project_page_doc(uuid, bigint, text, text, text) to authenticated;
grant execute on function blank.compact_page_doc(uuid, bigint, text, text) to authenticated;
