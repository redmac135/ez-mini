-- Retires Blank whole-text sync. Apply only after the protocol 4 Worker is deployed: the
-- previous Worker calls these functions, the protocol 4 Worker never does.
-- Page text now changes only through validated document updates (append_page_update), pages
-- are created by create_page_doc and deleted by delete_page, and devices list pages through
-- page_feed and shared_page_feed, which carry no text.
-- seed_page_doc goes too: a page the server holds only as text is treated as missing. Blank 4
-- imports such pages from the browser's earlier `blank` database on first start and creates
-- them again as documents (apps/ez-blank/src/lib/blank/legacy-import.ts); a page held only on
-- the server as text, and never opened by any device, stays on the server unread.
drop function if exists blank.write_page(jsonb, bigint);
drop function if exists blank.write_shared_page(jsonb, bigint);
drop function if exists blank.sync_pages(text);
drop function if exists blank.shared_pages();
drop function if exists blank.seed_page_doc(uuid, bigint, text, text);
