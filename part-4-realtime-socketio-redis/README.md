# Auction House — Part 4: Real-Time Auction Details

Part 4 has its own PostgreSQL database and volume plus a Redis service. PostgreSQL runs on
host port `55434`, Redis on `56380`, the API on `3104`, and the web app on `5104`.

```sh
npm install
npm start
```

`npm start` starts PostgreSQL and Redis, applies pending migrations, and starts both apps.
Open <http://localhost:5104>. Each browser session has a demo user identity in the footer;
use the switcher to choose who is bidding. Sellers cannot bid on their own listings. The
first bid must meet the starting price, and each later bid must be at least $1 higher.
Concurrent stale bids are rejected without clearing the entered amount. Closed auctions
remain visible with their final bid, bidder, and history.

Open a posted auction in another browser session to see accepted bids update its current
price, bidder, bid count, and bid history automatically. Socket.IO rooms use Redis to carry
updates between API instances. PostgreSQL remains authoritative and bid writes continue over
HTTP. See [GRILL.md](./GRILL.md) for the decisions and current slice status.

## Verify

With the database migrated and the app running, run:

```sh
npm test
npx tsc --noEmit -p server/tsconfig.json
npx tsc --noEmit -p web/tsconfig.json
npm run test:bidding-war
npm run test:realtime-redis
```

The bidding-war scenario opens four headed Microsoft Edge windows and verifies concurrency,
stale-bid recovery, and auction closure. It checks that the seller spectator and the other
non-bidding windows receive accepted-bid snapshots through Socket.IO without page reloads.
The Redis scenario expects the primary app at
`http://localhost:5104`; it starts a second API and web instance on `3105` and `5105`, then
opens two headed Edge windows routed to different API instances. The second window must
receive the committed bid through Redis. Set `REALTIME_KEEP_OPEN=1` to leave both windows
open for review; close them to stop the test instances and remove the test auction.
