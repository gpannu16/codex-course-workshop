# Part 2 — Create Auctions and Bids

## Confirmed product decisions

- Copy the Part 1 foundation into this directory and keep the slice self-contained.
- Keep the existing sample catalog and display new PostgreSQL-backed listings alongside it.
- A listing includes seller display name, title, description, category, condition, location,
  starting price, and an explicit closing time at least 30 minutes ahead. Photo uploads and
  authentication are out of scope.
- Seller and bidder names are trimmed and limited to 1–40 characters.
- Use USD with cent precision. Store prices as integer cents.
- The starting price is the current price until a first bid. The first bid must meet or
  exceed it; later bids must be at least $1 higher. Sellers cannot bid on their own listing.
- Ended listings remain visible with final bid and bid count, and bidding is disabled.
- Use ten seeded demo identities with a footer switcher. There is no authentication; the
  selected identity is used when creating listings and bids.
- Expose demo identities at `GET /api/users`; auction browse remains `GET /api/auctions`,
  and detail lookup uses `GET /api/auctions/:slug` with the existing `posted-<id>` slug.

## Approved vertical slices

1. Establish the auction and demo-user foundation. Completed: sample catalog, seeded demo
   users, random per-tab identity with a footer switcher, and auction browse/detail APIs.
2. Post auctions to PostgreSQL and browse them beside sample catalog items, with a detail
   page for each posted listing. The form collects title, category, description, condition,
   location, starting price, and a specific closing time at least 30 minutes ahead. On
   submit, the new listing opens; it survives refresh and appears in catalog and search.
3. Place bids from posted-auction detail pages, persist them, show bid history and updated
   totals, and enforce the agreed bid rules. Completed: the detail API and page show each bid
   amount, bidder, and time, newest first; accepted bids refresh the totals and history.
   Sellers cannot bid on their own listings; the first bid must meet the starting price and
   each later bid must be at least $1 higher. Ended auctions remain visible with their final
   bid, count, and history, and further bids are rejected. Simultaneous-bid protection
   (serializing concurrent submissions) remains deferred to Part 3.

Slices are completed one at a time. After each handoff, wait for confirmation before
starting the next slice. Simultaneous-bid protection remains deferred to Part 3.

## Follow-up API and demo-identity request

After the three slices, the user requested `GET /api/users`, `GET /api/auctions`, and
`GET /api/auctions/:slug`, plus ten seeded demo users and a footer switcher without real
authentication. Completed with migration `003_demo_users.sql`, user-aware auction and bid
records, and slug-based detail lookup.

The user later changed the demo identity decision: randomly select an initial user for each
new browser tab, persist that selection in tab-scoped session storage across navigation and
reloads, retain the footer switcher, and show the active user's name in the top-right header.
