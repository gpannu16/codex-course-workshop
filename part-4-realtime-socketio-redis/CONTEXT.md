# Auction Detail Updates

This context defines auction and bid terms, including how interested browsers learn that an auction's bid state changed.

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

## Live detail

**Live auction update**:
A notification that an accepted bid changed the state shown on an open auction-detail view.
_Avoid_: Bid update (when it could mean the HTTP write itself)
