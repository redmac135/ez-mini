-- Run after the blank page sync and sharing migrations in a disposable database, never
-- production. Requires the confirmed and unconfirmed users from the fixture.
begin;
set local role authenticated;
do $$
declare
  owner_id text := '00000000-0000-0000-0000-000000000001';
  outsider_id text := '00000000-0000-0000-0000-000000000003';
  viewer_id text := '00000000-0000-0000-0000-000000000004';
  editor_id text := '00000000-0000-0000-0000-000000000005';
  unconfirmed_id text := '00000000-0000-0000-0000-000000000006';
  anonymous_id text := '00000000-0000-0000-0000-000000000007';
  page_id uuid := '00000000-0000-0000-0000-000000000020';
  other_page_id uuid := '00000000-0000-0000-0000-000000000021';
  payload jsonb := '{"id":"00000000-0000-0000-0000-000000000020","title":"shared","content":"first","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z","deleted_at":null}';
  result jsonb;
  owner_cursor text;
  caller text;
begin
  -- Owner creates pages and manages shares; email addresses are normalized.
  perform set_config('request.jwt.claim.sub', owner_id, true);
  result := blank.write_page(payload, null);
  if (result->>'conflict')::boolean then raise exception 'owner create failed: %', result; end if;
  result := blank.write_page(jsonb_set(payload, '{id}', to_jsonb(other_page_id::text)), null);
  if (result->>'conflict')::boolean then raise exception 'owner second create failed: %', result; end if;
  owner_cursor := blank.sync_pages(null)->>'cursor';
  if blank.lookup_share_recipient(' Viewer@Example.com ') <> '{"exists":true}'::jsonb
    or blank.lookup_share_recipient('unconfirmed@example.com') <> '{"exists":false}'::jsonb
    or blank.lookup_share_recipient('invitee@example.com') <> '{"exists":false}'::jsonb then
    raise exception 'unexpected account availability';
  end if;
  begin perform blank.share_existing_page(page_id, 'invitee@example.com', 'view');
    raise exception 'unregistered recipient granted access';
  exception when sqlstate 'PT422' then null; end;
  begin perform blank.share_existing_page(page_id, 'unconfirmed@example.com', 'view');
    raise exception 'unconfirmed recipient granted access';
  exception when sqlstate 'PT422' then null; end;
  if jsonb_array_length(blank.list_page_shares(page_id)->'shares') <> 0 then
    raise exception 'failed grants created shares';
  end if;
  result := blank.share_existing_page(page_id, ' Viewer@Example.com ', 'view');
  if result->'share'->>'email' <> 'viewer@example.com' or result->'share'->>'role' <> 'view'
    or result->'share' ? 'created_by' then raise exception 'view share failed: %', result; end if;
  result := blank.share_existing_page(page_id, 'editor@example.com', 'view');
  result := blank.share_existing_page(page_id, 'EDITOR@example.com', 'edit');
  if result->'share'->>'email' <> 'editor@example.com' or result->'share'->>'role' <> 'edit' then
    raise exception 'role update failed: %', result;
  end if;
  result := blank.share_page(page_id, 'unconfirmed@example.com', 'edit');
  result := blank.share_page(page_id, 'invitee@example.com', 'view');
  result := blank.list_page_shares(page_id);
  if jsonb_array_length(result->'shares') <> 4 then raise exception 'share list failed: %', result; end if;
  if (select count(*) from jsonb_array_elements(result->'shares') s
      where s->>'email' = 'editor@example.com' and s->>'role' = 'edit') <> 1 then
    raise exception 'upsert duplicated a share: %', result;
  end if;
  result := blank.unshare_page(page_id, 'Invitee@example.com');
  if not (result->>'removed')::boolean then raise exception 'unshare failed: %', result; end if;
  result := blank.unshare_page(page_id, 'invitee@example.com');
  if (result->>'removed')::boolean then raise exception 'repeat unshare reported removal: %', result; end if;
  begin perform blank.share_page(page_id, 'owner@example.com', 'view');
    raise exception 'owner self-share accepted';
  exception when invalid_parameter_value then null; end;
  begin perform blank.share_page(page_id, 'viewer@example.com', 'admin');
    raise exception 'invalid role accepted';
  exception when invalid_parameter_value then null; end;
  begin perform blank.share_page(page_id, 'not-an-email', 'view');
    raise exception 'invalid email accepted';
  exception when invalid_parameter_value then null; end;
  if blank.sync_pages(null)->>'cursor' <> owner_cursor then
    raise exception 'share changes advanced the page cursor';
  end if;

  -- Viewer reads the shared page but cannot edit it or manage its shares.
  perform set_config('request.jwt.claim.sub', viewer_id, true);
  result := blank.shared_pages();
  if jsonb_array_length(result->'pages') <> 1 or result->'pages'->0->>'id' <> page_id::text
    or result->'pages'->0->>'role' <> 'view' or result->'pages'->0->>'owner_email' <> 'owner@example.com'
    or result->'pages'->0->>'content' <> 'first' or result->'pages'->0 ? 'change_seq' then
    raise exception 'viewer shared list failed: %', result;
  end if;
  if jsonb_array_length(blank.sync_pages(null)->'pages') <> 0 then
    raise exception 'shared page leaked into the viewer''s own sync';
  end if;
  begin perform blank.write_shared_page(jsonb_set(payload, '{content}', '"viewer"'), 1);
    raise exception 'viewer edit accepted';
  exception when insufficient_privilege then null; end;
  result := blank.write_page(jsonb_set(payload, '{content}', '"viewer"'), 1);
  if not (result->>'conflict')::boolean or result->'page' <> 'null'::jsonb then
    raise exception 'viewer wrote through the owner path: %', result;
  end if;
  begin perform blank.list_page_shares(page_id); raise exception 'viewer listed shares';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.share_existing_page(page_id, 'outsider@example.com', 'edit'); raise exception 'viewer reshared';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.unshare_page(page_id, 'editor@example.com'); raise exception 'viewer revoked a share';
  exception when sqlstate 'PT404' then null; end;

  -- Editor changes title and content with compare-and-swap; the owner's sync sees it.
  perform set_config('request.jwt.claim.sub', editor_id, true);
  result := blank.shared_pages();
  if jsonb_array_length(result->'pages') <> 1 or result->'pages'->0->>'role' <> 'edit' then
    raise exception 'editor shared list failed: %', result;
  end if;
  result := blank.write_shared_page(
    '{"id":"00000000-0000-0000-0000-000000000020","title":"edited","content":"by editor","updated_at":"2026-01-03T00:00:00Z","deleted_at":"2026-01-03T00:00:00Z","user_id":"00000000-0000-0000-0000-000000000005"}', 1);
  if (result->>'conflict')::boolean or (result->'page'->>'revision')::int <> 2
    or result->'page'->>'content' <> 'by editor' or result->'page'->>'title' <> 'edited'
    or result->'page'->>'deleted_at' is not null or result->'page'->>'user_id' <> owner_id
    or result->'page'->>'role' <> 'edit' then
    raise exception 'editor write failed: %', result;
  end if;
  result := blank.write_shared_page(jsonb_set(payload, '{content}', '"stale"'), 1);
  if not (result->>'conflict')::boolean or result->'page'->>'content' <> 'by editor' then
    raise exception 'stale editor write accepted: %', result;
  end if;
  begin perform blank.write_shared_page(payload, null); raise exception 'revisionless editor write accepted';
  exception when invalid_parameter_value then null; end;
  begin perform blank.write_shared_page(jsonb_set(payload, '{id}', to_jsonb(other_page_id::text)), 1);
    raise exception 'editor wrote an unshared page';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.list_page_shares(page_id); raise exception 'editor listed shares';
  exception when sqlstate 'PT404' then null; end;
  begin perform blank.share_page(page_id, 'outsider@example.com', 'edit'); raise exception 'editor reshared';
  exception when sqlstate 'PT404' then null; end;

  perform set_config('request.jwt.claim.sub', owner_id, true);
  result := blank.sync_pages(owner_cursor);
  if jsonb_array_length(result->'pages') <> 1 or result->'pages'->0->>'content' <> 'by editor'
    or (result->'pages'->0->>'revision')::int <> 2 or result->>'cursor' = owner_cursor then
    raise exception 'owner did not receive the editor change: %', result;
  end if;
  -- The owner's next write must use the editor's revision.
  result := blank.write_page(jsonb_set(payload, '{content}', '"owner stale"'), 1);
  if not (result->>'conflict')::boolean then raise exception 'owner overwrote editor change: %', result; end if;
  result := blank.write_page(jsonb_set(payload, '{content}', '"owner"'), 2);
  if (result->>'conflict')::boolean then raise exception 'owner write after edit failed: %', result; end if;

  -- Unauthorized accounts cannot see or change the page; missing pages look the same.
  foreach caller in array array[outsider_id, unconfirmed_id, anonymous_id] loop
    perform set_config('request.jwt.claim.sub', caller, true);
    result := blank.shared_pages();
    if jsonb_array_length(result->'pages') <> 0 then raise exception 'unauthorized read: %', result; end if;
    begin perform blank.write_shared_page(jsonb_set(payload, '{content}', '"intruder"'), 3);
      raise exception 'unauthorized shared write accepted';
    exception when sqlstate 'PT404' then null; end;
    begin perform blank.list_page_shares(page_id); raise exception 'unauthorized share list';
    exception when sqlstate 'PT404' then null; end;
    begin perform blank.share_page(page_id, 'outsider@example.com', 'edit'); raise exception 'unauthorized share';
    exception when sqlstate 'PT404' then null; end;
    begin perform blank.unshare_page(page_id, 'viewer@example.com'); raise exception 'unauthorized unshare';
    exception when sqlstate 'PT404' then null; end;
  end loop;
  begin perform blank.write_shared_page(jsonb_set(payload, '{id}', '"00000000-0000-0000-0000-0000000000ff"'), 1);
    raise exception 'missing page write accepted';
  exception when sqlstate 'PT404' then null; end;
  perform set_config('request.jwt.claim.sub', '', true);
  begin perform blank.lookup_share_recipient('viewer@example.com'); raise exception 'unauthenticated account lookup';
  exception when insufficient_privilege then null; end;
  begin perform blank.shared_pages(); raise exception 'unauthenticated shared read';
  exception when insufficient_privilege then null; end;
  begin perform blank.share_page(page_id, 'viewer@example.com', 'view'); raise exception 'unauthenticated share';
  exception when insufficient_privilege then null; end;

  -- Downgrading, revoking and deleting remove access immediately.
  perform set_config('request.jwt.claim.sub', owner_id, true);
  perform blank.share_page(page_id, 'editor@example.com', 'view');
  perform set_config('request.jwt.claim.sub', editor_id, true);
  begin perform blank.write_shared_page(jsonb_set(payload, '{content}', '"downgraded"'), 3);
    raise exception 'downgraded editor write accepted';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub', owner_id, true);
  perform blank.unshare_page(page_id, 'viewer@example.com');
  perform set_config('request.jwt.claim.sub', viewer_id, true);
  if jsonb_array_length(blank.shared_pages()->'pages') <> 0 then raise exception 'revoked viewer still reads'; end if;
  perform set_config('request.jwt.claim.sub', owner_id, true);
  result := blank.write_page(jsonb_set(payload, '{deleted_at}', '"2026-01-04T00:00:00Z"'), 3);
  if (result->>'conflict')::boolean then raise exception 'owner delete failed: %', result; end if;
  begin perform blank.share_page(page_id, 'viewer@example.com', 'view'); raise exception 'shared a deleted page';
  exception when sqlstate 'PT404' then null; end;
  perform set_config('request.jwt.claim.sub', editor_id, true);
  if jsonb_array_length(blank.shared_pages()->'pages') <> 0 then raise exception 'deleted page still shared'; end if;
  begin perform blank.write_shared_page(jsonb_set(payload, '{content}', '"deleted"'), 4);
    raise exception 'deleted page write accepted';
  exception when sqlstate 'PT404' then null; end;

  -- The share table is only reachable through the functions.
  begin perform * from blank.page_shares; raise exception 'direct share read succeeded';
  exception when insufficient_privilege then null; end;
  begin insert into blank.page_shares (page_id, email, role, created_by)
      values (other_page_id, 'outsider@example.com', 'edit', outsider_id::uuid);
    raise exception 'direct share insert succeeded';
  exception when insufficient_privilege then null; end;
  begin perform blank.confirmed_email(editor_id::uuid); raise exception 'internal email lookup exposed';
  exception when insufficient_privilege then null; end;
end $$;
rollback;

-- The share limit is enforced per page.
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
do $$
declare
  page_id uuid := '00000000-0000-0000-0000-000000000030';
  result jsonb;
begin
  result := blank.write_page('{"id":"00000000-0000-0000-0000-000000000030","title":"","content":"","created_at":"2026-01-01T00:00:00Z","updated_at":"2026-01-01T00:00:00Z","deleted_at":null}', null);
  for i in 1..100 loop perform blank.share_page(page_id, format('person%s@example.com', i), 'view'); end loop;
  perform blank.share_page(page_id, 'person1@example.com', 'edit');
  begin perform blank.share_page(page_id, 'person101@example.com', 'view'); raise exception 'share limit not enforced';
  exception when raise_exception then
    if sqlerrm <> 'share limit reached' then raise; end if;
  end;
end $$;
rollback;
