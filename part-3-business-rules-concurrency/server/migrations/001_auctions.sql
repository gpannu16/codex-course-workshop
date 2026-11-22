CREATE TABLE auctions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  seller_name varchar(40) NOT NULL CHECK (length(btrim(seller_name)) BETWEEN 1 AND 40),
  title varchar(120) NOT NULL CHECK (length(btrim(title)) BETWEEN 3 AND 120),
  category varchar(40) NOT NULL CHECK (length(btrim(category)) BETWEEN 1 AND 40),
  condition varchar(80) NOT NULL CHECK (length(btrim(condition)) BETWEEN 1 AND 80),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 10 AND 2000),
  starting_price_cents integer NOT NULL CHECK (starting_price_cents > 0),
  duration_days integer NOT NULL CHECK (duration_days IN (1, 3, 7)),
  created_at timestamptz NOT NULL DEFAULT now(),
  ends_at timestamptz NOT NULL
);

CREATE INDEX auctions_created_at_idx ON auctions (created_at DESC, id DESC);
