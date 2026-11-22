ALTER TABLE auctions
  ADD COLUMN location varchar(120) NOT NULL DEFAULT 'Not provided';

ALTER TABLE auctions
  DROP COLUMN duration_days;
