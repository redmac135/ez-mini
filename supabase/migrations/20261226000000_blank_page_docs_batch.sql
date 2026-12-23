-- ez-phase: expand
-- Blank: faster sync for a device that is far behind, such as an old account signing in again.
--
-- get_page_docs reads many page documents in one call, so the Worker's `POST /pages/docs`
-- answers a whole batch in one round trip instead of one request per page. Each entry is what
-- get_page_doc would return for that page, without the plain-text projection (title and
-- content), which the browser never uses and which doubled the bytes read for a long page.
-- A page the caller cannot read, or that is deleted or has no document, is listed as missing.
-- Once the entries read so far hold more than p_max_bytes of document bytes, the rest are
-- listed as deferred and the device asks for them again, so one answer stays small.
--
-- page_feed and shared_page_feed now also list each page's projected title, so the page list
-- can show every page at once and fill in the text as it arrives.
--
-- Only adds a function and adds fields to two answers, so the previous Worker keeps working.

create or replace function blank.get_page_docs(
  p_pages jsonb,
  p_worker_key text default null,
  p_max_bytes bigint default 4194304
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_entry jsonb;
  v_id uuid;
  v_since bigint;
  v_role text;
  v_page blank.pages%rowtype;
  v_doc blank.page_docs%rowtype;
  v_updates jsonb;
  v_bytes bigint;
  v_total bigint := 0;
  v_reader_checked boolean := false;
  v_result jsonb := '[]'::jsonb;
  v_seen uuid[] := '{}';
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_pages is null or jsonb_typeof(p_pages) <> 'array' or jsonb_array_length(p_pages) > 100 then
    raise exception 'invalid page list' using errcode = '22023';
  end if;
  for v_entry in select value from jsonb_array_elements(p_pages) loop
    if jsonb_typeof(v_entry) <> 'object'
      or coalesce(v_entry->>'id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or coalesce(v_entry->>'since_seq', '0') !~ '^[0-9]{1,18}$' then
      raise exception 'invalid page list' using errcode = '22023';
    end if;
    v_id := (v_entry->>'id')::uuid;
    if v_id = any(v_seen) then continue; end if;
    v_seen := v_seen || v_id;
    v_since := coalesce(v_entry->>'since_seq', '0')::bigint;

    v_role := blank.page_doc_role(v_id);
    select * into v_page from blank.pages where id = v_id;
    if v_role is null or not v_page.crdt_enabled then
      v_result := v_result || jsonb_build_array(jsonb_build_object('page_id', v_id, 'missing', true));
      continue;
    end if;
    -- Only the owner may read the stored history; anyone else reads through the Worker, which
    -- sends them the current state only. A recipient always reads the page whole for that.
    if v_role <> 'owner' then
      if not v_reader_checked then
        perform blank.assert_crdt_reader(p_worker_key);
        v_reader_checked := true;
      end if;
      v_since := 0;
    end if;
    if v_since > v_page.crdt_seq then
      v_result := v_result || jsonb_build_array(jsonb_build_object(
        'page_id', v_id, 'role', v_role, 'head_seq', v_page.crdt_seq::text, 'ahead', true));
      continue;
    end if;
    if v_total >= p_max_bytes and jsonb_array_length(v_result) > 0 then
      v_result := v_result || jsonb_build_array(jsonb_build_object('page_id', v_id, 'deferred', true));
      continue;
    end if;

    select * into v_doc from blank.page_docs where page_id = v_id;
    select coalesce(jsonb_agg(jsonb_build_object('seq', u.seq::text, 'update', encode(u.doc_update, 'base64'))
        order by u.seq), '[]'::jsonb), coalesce(sum(octet_length(u.doc_update)), 0)
      into v_updates, v_bytes
      from blank.page_doc_updates u
      where u.page_id = v_id and u.seq > greatest(v_since, coalesce(v_doc.compacted_seq, 0));
    if v_doc.page_id is not null and (v_since = 0 or v_since < v_doc.compacted_seq) then
      v_bytes := v_bytes + octet_length(v_doc.state);
    end if;
    v_total := v_total + v_bytes;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'page_id', v_id,
      'role', v_role,
      'head_seq', v_page.crdt_seq::text,
      'compacted_seq', coalesce(v_doc.compacted_seq, 0)::text,
      'snapshot', case when v_doc.page_id is not null and (v_since = 0 or v_since < v_doc.compacted_seq)
        then encode(v_doc.state, 'base64') end,
      'updates', v_updates));
  end loop;
  return jsonb_build_object('pages', v_result);
end;
$$;

-- Same as before, with each page's projected title.
create or replace function blank.page_feed(p_since text default null)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_cursor bigint;
  v_pages jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  if p_since is not null and p_since !~ '^[0-9]{1,18}$' then
    raise exception 'invalid cursor' using errcode = '22023';
  end if;
  select coalesce((select value from blank.page_change_clock where user_id = v_user), 0)
    into v_cursor;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'title', p.title,
      'created_at', p.created_at,
      'updated_at', p.updated_at,
      'deleted_at', p.deleted_at,
      'head_seq', p.crdt_seq::text,
      'enabled', p.crdt_enabled
    ) order by p.change_seq, p.id), '[]'::jsonb)
    into v_pages from blank.pages p
    where p.user_id = v_user and p.crdt_enabled and (p_since is null or p.change_seq > p_since::bigint)
      and p.change_seq <= v_cursor;
  return jsonb_build_object('pages', v_pages, 'cursor', v_cursor::text);
end;
$$;

-- Same as before, with each page's projected title.
create or replace function blank.shared_page_feed()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text;
  v_pages jsonb;
begin
  if v_user is null then raise exception 'authentication required' using errcode = '42501'; end if;
  v_email := blank.confirmed_email(v_user);
  if v_email is null then return jsonb_build_object('pages', '[]'::jsonb); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'title', p.title,
      'role', s.role,
      'created_at', p.created_at,
      'updated_at', p.updated_at,
      'head_seq', p.crdt_seq::text,
      'enabled', p.crdt_enabled
    ) order by p.updated_at desc, p.id), '[]'::jsonb)
    into v_pages
    from blank.page_shares s join blank.pages p on p.id = s.page_id
    where s.email = v_email and p.deleted_at is null and p.user_id <> v_user and p.crdt_enabled;
  return jsonb_build_object('pages', v_pages);
end;
$$;

revoke all on function blank.get_page_docs(jsonb, text, bigint) from public, anon;
grant execute on function blank.get_page_docs(jsonb, text, bigint) to authenticated;
