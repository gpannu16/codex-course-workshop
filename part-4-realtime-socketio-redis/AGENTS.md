# Auction House — Part 4

- `server/` contains the Fastify API, Zod request schemas, and PostgreSQL migrations.
- `web/` contains the React + Vite storefront.
- PostgreSQL and Redis run from this part's `docker-compose.yml` on host ports 55434 and
  56380. PostgreSQL stores `auction_part_4` in its own volume. The API runs on 3104 and
  the web app on 5104.
- Stable commands: `npm run db:up`, `npm run db:down`, `npm run db:reset`, `npm run migrate`,
  `npm run dev`, `npm start`, and `npm test`.
- Keep this part self-contained; database changes belong in ordered SQL migrations. Build
  the least that demonstrates the active vertical slice.
- This starts as a copy of Part 3's bidding rules and concurrency protection. Decisions and
  the proposed slices are recorded in `GRILL.md`; implement only the currently approved slice.
- For an approved slice, run `npm test`, `npm run test:bidding-war`, and
  `npm run test:realtime-redis`; typecheck with `npx tsc --noEmit -p server/tsconfig.json`
  and `npx tsc --noEmit -p web/tsconfig.json`; verify the changed user flow in browsers at
  <http://localhost:5104>.
