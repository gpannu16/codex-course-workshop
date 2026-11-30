CREATE TABLE auction_result_notifications (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id uuid NOT NULL REFERENCES outbox_events(id) ON DELETE CASCADE,
  auction_id integer NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  recipient_user_id integer NOT NULL REFERENCES users(id),
  notice_kind varchar(16) NOT NULL CHECK (notice_kind IN ('seller', 'winner')),
  title varchar(120) NOT NULL,
  slug varchar(80) NOT NULL,
  final_bid_cents integer CHECK (final_bid_cents > 0),
  winning_bidder_name varchar(40),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  dismissed_at timestamptz,
  UNIQUE (auction_id, recipient_user_id, notice_kind),
  UNIQUE (event_id, recipient_user_id, notice_kind)
);

CREATE INDEX auction_result_notifications_pending_idx
  ON auction_result_notifications (recipient_user_id, created_at)
  WHERE dismissed_at IS NULL;
