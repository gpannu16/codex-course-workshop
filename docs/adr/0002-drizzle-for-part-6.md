# Use Drizzle for Part 6 Persistence

**Status:** Accepted

## Context

Issue 2 recommended keeping parameterized `pg` queries because binding values already addresses SQL injection risk. Issue 1 explicitly directs Part 6 to Drizzle. That change is scoped to Part 6 and does not claim that the previous parameterized queries were unsafe.

## Decision

Use Drizzle ORM for runtime database access in the Part 6 API, auction close worker, notification worker, and their database tests. Keep `pg` as Drizzle's node-postgres driver. Define tables and inferred row types in `server/src/schema.ts`; build runtime reads and writes with Drizzle's query builder and transactions.

Preserve the existing behavior and concurrency guarantees:

- Bid placement locks the auction row with `FOR UPDATE`, checks current bid amount/count while holding the lock, and commits the accepted bid before publishing its live update.
- The close worker claims due auctions with `FOR UPDATE SKIP LOCKED` and commits each immutable closure and its outbox event together.
- Outbox publishing claims rows with `SKIP LOCKED`, increments attempts under the row lock, and retries unconfirmed events.
- Notification insertion remains idempotent through the existing unique constraints; replay and dismissal remain scoped to the validated recipient.

Use Drizzle Kit's `generate` and `migrate` commands. Keep generated SQL migrations under `server/drizzle/` and review them as explicit database changes. The numbered files in `server/migrations/` remain the pre-Drizzle migration history; the idempotent Drizzle baseline supports both fresh Part 6 databases and databases that already have that schema.

## Instruction update

The earlier repository-level SQL recommendation now explicitly applies to Parts 1–5. The Part 6 guidance requires Drizzle for application runtime queries and Drizzle-generated SQL migration files. The repository-wide requirements to keep parts self-contained and database changes in explicit migrations still apply.

## References

- [Drizzle select and query builder](https://orm.drizzle.team/docs/select)
- [Drizzle transactions](https://orm.drizzle.team/docs/transactions)
- [Drizzle migrations](https://orm.drizzle.team/docs/migrations)
