CREATE TABLE bids (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  auction_id integer NOT NULL REFERENCES auctions(id) ON DELETE CASCADE,
  bidder_name varchar(40) NOT NULL CHECK (length(btrim(bidder_name)) BETWEEN 1 AND 40),
  amount_cents integer NOT NULL CHECK (amount_cents > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX bids_auction_amount_idx ON bids (auction_id, amount_cents DESC, created_at DESC, id DESC);
