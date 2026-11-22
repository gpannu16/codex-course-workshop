# Auction House — Part 2: Create Auctions and Bids

This part builds on the Part 1 storefront and API. It uses its own PostgreSQL database,
`auction_part_2`, so its migrations and data stay isolated.

```sh
npm install
npm start
```

`npm start` ensures the shared PostgreSQL container and this part's database are ready,
runs pending migrations, and starts both apps. Open <http://localhost:5102> (API `3102`).
Each browser tab starts with a randomly selected demo user. That identity stays with the
tab across navigation and reloads; use the footer switcher to change it. No sign-in is
required. The active user's name appears in the top-right header. Choose
**Post an auction** to create a listing. New listings are stored in PostgreSQL and appear
alongside the sample catalog. Open a posted listing to submit a bid and review its bid
history. Sellers cannot bid on their own listings; the first bid must meet the starting
price and each later bid must be at least $1 higher. Expired listings remain in the catalog
with an **Ended** status, final bid, and bid history. Protection against simultaneous bids
is deferred to Part 3.

## Reproduce the bidding race

With PostgreSQL migrated and the app running (`npm run dev`), run
`npm run test:bidding-war`. The headed Playwright scenario opens four isolated Microsoft
Edge windows for one seller and three bidders. It coordinates simultaneous, staggered,
and near-deadline bids, then asserts that duplicate bid amounts were accepted. Set
`BIDDING_WAR_HOLD_MS` to the number of milliseconds to keep the windows open after the
scenario; the default is 30000. The test temporarily shortens only its own auction and
adds a scoped insert delay to make the race repeatable. Its cleanup removes the trigger,
function, and auction.

Read routes: `GET /api/users`, `GET /api/auctions`, and
`GET /api/auctions/:slug` (for example, `/api/auctions/posted-1`).
