# Auction Rules

This context defines the auction and bid terms used by the business rules and concurrency
work in this part.

## Bidding

**Auction**:
An item listing with a starting price, current price, bid history, seller, and closing time.

**Bid**:
An offer by a bidder to buy an auctioned item at a stated price.
_Avoid_: Offer (when referring to the stored auction event)

**Stale bid**:
A bid submitted using a price state that changed before the bid could be committed.
_Avoid_: Lost bid (which can imply a successfully accepted bid)

**Closed auction**:
An auction whose closing time has arrived or passed and that no longer accepts bids.
