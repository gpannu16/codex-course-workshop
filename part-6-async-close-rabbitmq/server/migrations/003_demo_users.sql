CREATE TABLE users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  display_name varchar(40) NOT NULL UNIQUE CHECK (length(btrim(display_name)) BETWEEN 1 AND 40)
);

INSERT INTO users (display_name) VALUES
  ('Alex Morgan'),
  ('Jordan Lee'),
  ('Riley Chen'),
  ('Casey Patel'),
  ('Taylor Brooks'),
  ('Avery Kim'),
  ('Morgan Diaz'),
  ('Quinn Rivera'),
  ('Jamie Park'),
  ('Skyler Reed');

ALTER TABLE auctions
  ADD COLUMN seller_user_id integer REFERENCES users(id);

ALTER TABLE bids
  ADD COLUMN bidder_user_id integer REFERENCES users(id);

CREATE INDEX auctions_seller_user_id_idx ON auctions (seller_user_id);
CREATE INDEX bids_bidder_user_id_idx ON bids (bidder_user_id);
