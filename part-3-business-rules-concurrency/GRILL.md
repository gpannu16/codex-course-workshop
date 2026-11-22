# Part 3 — Business Rules and Concurrency

## Confirmed decisions

- Keep Part 2 as the bug-reproduction baseline. Part 3 is its own copy, database, and local
  service ports; installed dependencies are excluded from the copy.
- Serialize bids for a given auction. When concurrent bids were both submitted against the
  same displayed price, only the first valid committed bid succeeds; subsequent stale bids
  are rejected.
- Preserve Part 2 pricing rules: the first bid must meet the starting price, and each later
  bid must be at least $1 above the current price. If two concurrent bid amounts are equal,
  the first transaction committed wins and the other is stale.
- A stale bid receives HTTP 409 with a stable `STALE_BID` code and no new minimum price.
  The frontend explains that another bid arrived, refreshes auction data, and preserves the
  bidder's typed amount for review. It does not silently resubmit.
- The server rejects a bid at or after `closesAt`, using server/database time as authority.
- Closed auctions remain visible with final price, bid count, and history; the bid form is
  disabled.
- Verify the implementation with focused tests, the existing `test:bidding-war` script, and
  browser review of each completed slice.

## Reviewable slices

### Slice 1: Serialize concurrent bids and recover from stale bids — complete

Protect bid placement so concurrent requests cannot both win based on the same prior price.
Return the agreed stale-bid conflict and let the auction detail page explain the conflict,
refresh price/history, and preserve the bidder's amount for review. The browser outcome is
observable with two bidder sessions: one bid succeeds, the competing stale bid is rejected,
and both sessions converge on the committed auction state.

### Slice 2: Enforce close time and show closed-auction state — complete

Reject bids when server/database time is at or beyond `closesAt`, keep closed auctions
visible with their final price, count, and history, and disable the bid form. The browser
outcome is an auction crossing its close time and becoming visibly closed, with any late bid
rejected by the API.

## Proposed high-level flow

```mermaid
flowchart LR
  browser["🌐 React/Vite Web App"] -->|"Place bid / refresh auction (HTTP)"| api["⚡ Fastify API"]
  api -->|"Lock row, read bid state, check database close time, commit bid"| db["🐘 PostgreSQL"]
  api -->|"Accepted bid or stale/closed conflict (HTTP)"| browser
```

Slices 1 and 2 were approved and implemented. Stop here for user review.
