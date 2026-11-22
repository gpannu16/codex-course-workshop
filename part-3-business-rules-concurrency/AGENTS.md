# Auction House — Part 3

- `server/` contains the Fastify API, Zod request schemas, and PostgreSQL migrations.
- `web/` contains the React + Vite storefront.
- PostgreSQL runs from this part's `docker-compose.yml` on host port 55433 and stores
  `auction_part_3` in its own volume. The API runs on 3103 and the web app on 5103.
- Stable commands: `npm run db:up`, `npm run db:down`, `npm run db:reset`, `npm run migrate`,
  `npm run dev`, `npm start`, and `npm test`.
- Keep this part self-contained; database changes belong in ordered SQL migrations. Build
  the least that demonstrates the active vertical slice.
- This starts as a copy of Part 2's reproducible bidding race. Decisions and two vertical
  slices are recorded in `GRILL.md`; implement only the currently approved slice.
- For an approved slice, run `npm test` and `npm run test:bidding-war`, typecheck server and
  web, and verify the changed user flow in a browser at <http://localhost:5103>.
