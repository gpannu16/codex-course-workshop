CREATE TABLE auction_closures (
  auction_id integer PRIMARY KEY REFERENCES auctions(id) ON DELETE CASCADE,
  closed_at timestamptz NOT NULL,
  final_bid_cents integer CHECK (final_bid_cents > 0),
  winning_bidder_user_id integer REFERENCES users(id),
  winning_bidder_name varchar(40),
  bid_count integer NOT NULL CHECK (bid_count >= 0),
  CHECK (final_bid_cents IS NOT NULL OR (winning_bidder_user_id IS NULL AND winning_bidder_name IS NULL AND bid_count = 0)),
  CHECK (final_bid_cents IS NULL OR bid_count > 0)
);

CREATE TABLE outbox_events (
  id uuid PRIMARY KEY,
  event_type varchar(80) NOT NULL CHECK (event_type = 'auction.closed'),
  aggregate_id integer NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_until timestamptz,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  published_at timestamptz,
  last_error varchar(1000)
);

CREATE INDEX outbox_events_pending_idx
  ON outbox_events (available_at, created_at)
  WHERE published_at IS NULL;
