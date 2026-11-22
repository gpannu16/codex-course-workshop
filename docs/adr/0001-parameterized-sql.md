# Keep Parameterized SQL for PostgreSQL Access

**Status:** Accepted

## Decision

Keep `pg` and explicit PostgreSQL SQL migrations for the current application. Do not replace the existing queries with an ORM solely to improve SQL injection safety.

Bind every data value with PostgreSQL parameters (`$1`, `$2`, and so on) and pass values separately to `query`. Never interpolate request or message data into SQL text. SQL identifiers cannot be bound as values, so any dynamic table, column, or ordering choice must come from a fixed allowlist. Continue validating HTTP and message inputs with Zod, and enforce data invariants with database constraints and transactions.

Keep explicit PostgreSQL transactions and features such as `FOR UPDATE`, `SKIP LOCKED`, `jsonb`, and `ON CONFLICT` where they express the application’s concurrency and delivery guarantees. Keep the ordered `.sql` migration files as the database change history.

## Evidence and trade-offs

- The current API and workers use `pg` with bound values. For example, auction and bid lookups in `part-6-async-close-rabbitmq/server/src/app.ts` pass IDs and bid fields in a separate values array.
- Bid placement locks the auction row with `FOR UPDATE` inside a transaction. The auction close worker uses `FOR UPDATE SKIP LOCKED` and writes the closure and outbox event in the same transaction (`part-6-async-close-rabbitmq/server/src/close-worker.ts`). These PostgreSQL behaviors are central to the application’s correctness.
- Each part has its own server package, and Parts 2–6 carry ordered SQL migrations. A repository-wide ORM migration would repeat dependency, schema, and migration changes across those self-contained parts, while still requiring care around the PostgreSQL-specific transaction paths.
- The `pg.query<Row>` generic used in TypeScript is an assertion for the expected result shape; it does not validate returned rows at runtime or prove that the type matches the database schema. An ORM or typed query layer could help with compile-time schema alignment, but that is a separate benefit from injection safety.

An ORM can make parameterized queries the default and can add generated model types. It does not remove the need for boundary validation, database constraints, safe handling of raw SQL, or concurrency tests. With `pg`, bound parameters already keep data separate from SQL syntax; that is the relevant injection defense.

## Guardrails

- Pass values through `pg`'s parameter array; do not build SQL by concatenating untrusted values.
- Allowlist any dynamic SQL identifier or sort expression.
- Keep Zod validation at external boundaries and use database constraints for invariants.
- Preserve transaction boundaries and verify locking behavior with the bidding and auction-close tests when those queries change.

## Revisit when

Reconsider a typed ORM or query builder if repeated CRUD boilerplate or schema/type drift becomes a concrete maintenance problem. Compare options against the existing transaction, migration, and PostgreSQL-specific requirements, and pilot the change in one new slice before migrating existing parts. Keep migration ownership unambiguous and retain parameterized SQL for any specialized statements.
