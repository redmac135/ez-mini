-- Retires Blank whole-text sync. Apply only after the protocol 4 Worker is deployed: the
-- previous Worker calls these functions, the protocol 4 Worker never does.
-- Page text now changes only through validated document updates (append_page_update), pages
-- are created by create_page_doc and deleted by delete_page, and devices list pages through
-- page_feed and shared_page_feed, which carry no text.
-- seed_page_doc stays: the Worker uses it to turn a page written before documents existed
-- into a document the first time the page is read, built from the server's own text.
drop function if exists blank.write_page(jsonb, bigint);
drop function if exists blank.write_shared_page(jsonb, bigint);
drop function if exists blank.sync_pages(text);
drop function if exists blank.shared_pages();
