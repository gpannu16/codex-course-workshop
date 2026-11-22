CREATE TABLE auction_purchases (
  id uuid PRIMARY KEY,
  auction_id integer NOT NULL UNIQUE REFERENCES auction_closures(auction_id) ON DELETE CASCADE,
  winning_bidder_user_id integer NOT NULL REFERENCES users(id),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  stripe_session_id varchar(100) UNIQUE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  paid_at timestamptz,
  CHECK ((status = 'pending' AND paid_at IS NULL) OR (status = 'paid' AND paid_at IS NOT NULL))
);

CREATE INDEX auction_purchases_winner_idx
  ON auction_purchases (winning_bidder_user_id, created_at DESC);

CREATE TABLE stripe_webhook_receipts (
  event_id uuid PRIMARY KEY,
  purchase_id uuid NOT NULL UNIQUE REFERENCES auction_purchases(id) ON DELETE CASCADE,
  stripe_session_id varchar(100) NOT NULL UNIQUE,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
