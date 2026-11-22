# Auction Closure and Notifications

This context defines the final outcome of an auction and the notices sent to the people involved.

## Auctions and outcomes

**Auction**:
An item listing with a seller, a starting price, accepted bids, and a scheduled closing time.

**Closed auction**:
An auction whose scheduled closing time has arrived or passed and that no longer accepts bids.

**Winning bid**:
The highest accepted bid when an auction closes. If bids have the same amount, the most recently accepted bid wins.

**Winning bidder**:
The bidder associated with the winning bid. A closed auction with no bids has no winning bidder.

**Final outcome**:
The result of a closed auction: its winning bid and bidder, or the fact that no bids were received.

## Notifications

**Seller result notice**:
A message to the seller describing the auction's final outcome. The seller receives one for every closed auction, including one with no bids.

**Winner result notice**:
A message to the winning bidder confirming the final outcome. It exists only when the auction has a winning bid.

**Live auction update**:
A notification that an accepted bid changed the state shown on an open auction detail view.

## Notice delivery

Result notices are stored with a unique auction, recipient, and notice kind. When a validated demo user connects, the notification worker joins that user's room and replays all notices whose `dismissed_at` is null. A dismissal is saved only when the notice belongs to the connected user. The worker broadcasts the saved dismissal to every socket in that user's room so open tabs stay in sync. A later reconnect does not replay dismissed notices.
