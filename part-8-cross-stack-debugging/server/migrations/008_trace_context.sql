ALTER TABLE bids
  ADD COLUMN traceparent varchar(55),
  ADD CONSTRAINT bids_traceparent_format_check
    CHECK (traceparent IS NULL OR traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');

ALTER TABLE auction_purchases
  ADD COLUMN origin_traceparent varchar(55),
  ADD CONSTRAINT auction_purchases_traceparent_format_check
    CHECK (origin_traceparent IS NULL OR origin_traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');

ALTER TABLE outbox_events
  ADD COLUMN traceparent varchar(55),
  ADD CONSTRAINT outbox_events_traceparent_format_check
    CHECK (traceparent IS NULL OR traceparent ~ '^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$');
