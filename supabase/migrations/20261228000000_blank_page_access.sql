-- ez-phase: expand
-- Blank: people who open a page by link see its photos, add their own, and join live editing.
--
-- get_page_access says what a caller may do with one page: as a signed-in account, through the
-- page's public address, or with an unlisted link's key, whichever gives most. It also names the
-- page's owner, whose storage holds the page's photos, and says whether the page's text shows
-- the photo asked about. Only the Worker can call it: the owner's id must not reach a visitor.
-- A page that is missing, deleted or not open to the caller gets one and the same answer.
--
-- Only adds a function, so the previous Worker keeps working.

create or replace function blank.get_page_access(
  p_page_id uuid,
  p_username_slug text default null,
  p_page_slug text default null,
  p_key_hash text default null,
  p_photo_id text default null,
  p_worker_key text default null
)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_account text;
  v_link text;
  v_page blank.pages%rowtype;
begin
  perform blank.assert_crdt_reader(p_worker_key);
  if p_photo_id is not null and p_photo_id !~ '^[a-z0-9]{20}$' then
    raise exception 'invalid photo id' using errcode = '22023';
  end if;
  v_account := blank.page_doc_role(p_page_id);
  v_link := blank.page_link_grant(p_page_id, p_username_slug, p_page_slug, p_key_hash);
  if v_account is null and v_link is null then
    raise exception 'page not found' using errcode = 'PT404';
  end if;
  select * into v_page from blank.pages where id = p_page_id;
  return jsonb_build_object(
    'page_id', v_page.id,
    'owner_id', v_page.user_id,
    'role', case
      when v_account = 'owner' then 'owner'
      when 'edit' in (v_account, v_link) then 'edit'
      else 'view' end,
    'enabled', v_page.crdt_enabled,
    'head_seq', v_page.crdt_seq::text,
    'shows_photo', p_photo_id is not null and position('photo:' || p_photo_id in v_page.content) > 0);
end;
$$;

revoke all on function blank.get_page_access(uuid, text, text, text, text, text) from public;
grant execute on function blank.get_page_access(uuid, text, text, text, text, text) to anon, authenticated;
