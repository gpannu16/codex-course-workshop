# Auction House — Part 3: Business Rules and Concurrency

This part builds on the Part 1 storefront and API. Its PostgreSQL service runs on host
port `55433` with its own volume and `auction_part_3` database, isolated from the other parts.

```sh
npm install
npm start
```

`npm start` ensures this part's PostgreSQL container and database are ready,
runs pending migrations, and starts both apps. Open <http://localhost:5103> (API `3103`).
Each browser tab starts with a randomly selected demo user. That identity stays with the
tab across navigation and reloads; use the footer switcher to change it. No sign-in is
required. The active user's name appears in the top-right header. Choose
**Post an auction** to create a listing. New listings are stored in PostgreSQL and appear
alongside the sample catalog. Open a posted listing to submit a bid and review its bid
history. Sellers cannot bid on their own listings; the first bid must meet the starting
price and each later bid must be at least $1 higher. Expired listings remain in the catalog
with an **Ended** status, final bid, and bid history. Part 3 serializes concurrent bids,
refreshes stale bidder pages while preserving the entered amount, and rejects bids at or
after the database closing time. See [GRILL.md](./GRILL.md) for the recorded decisions.

## Verify bidding concurrency and closure

With PostgreSQL migrated and the app running (`npm run dev`), run
`npm run test:bidding-war`. The headed Playwright scenario opens four isolated Microsoft
Edge windows for one seller and three bidders. It coordinates simultaneous, staggered,
near-deadline, and final review bids. Each concurrent batch must accept exactly one bid,
return `STALE_BID` for the other two, refresh the losing pages without clearing their entered
amounts, and leave no duplicate accepted bid amounts. Set `BIDDING_WAR_HOLD_MS` to the
number of milliseconds to keep the windows open after the scenario; the default is 30000.
Set `BIDDING_WAR_KEEP_OPEN=1` to retain the four windows and test auction until all windows
are closed. The test temporarily shortens its own auction, adds a scoped insert delay to make
the race repeatable, then closes the auction and verifies that the bid form disappears and a
late API bid is rejected. The trigger and function are removed immediately; the test auction
is deleted after the review hold.

Read routes: `GET /api/users`, `GET /api/auctions`, and
`GET /api/auctions/:slug` (for example, `/api/auctions/posted-1`).
