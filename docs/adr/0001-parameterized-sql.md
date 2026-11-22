# Keep Parameterized SQL for PostgreSQL Access

**Status:** Accepted for Parts 1–5; superseded for Part 6 by [ADR 0002](0002-drizzle-for-part-6.md).

This decision remains in force for Parts 1–5. Part 6 now uses Drizzle for application runtime database access as recorded in ADR 0002.

## Decision

Keep `pg` with parameterized queries and explicit PostgreSQL SQL migrations in Parts 1–5. Do not replace their existing queries with an ORM solely to improve SQL injection safety.

Bind every data value with PostgreSQL parameters (`$1`, `$2`, and so on) and pass values separately to `query`. Never interpolate request or message data into SQL text. SQL identifiers cannot be bound as values, so any dynamic table, column, or ordering choice must come from a fixed allowlist. Continue validating HTTP and message inputs with Zod, and enforce data invariants with database constraints and transactions.

Keep explicit PostgreSQL transactions and features such as `FOR UPDATE`, `SKIP LOCKED`, `jsonb`, and `ON CONFLICT` where they express the application’s concurrency and delivery guarantees. Keep the ordered `.sql` migration files as the database change history.

## Evidence and trade-offs

- At the time of this decision, the API and workers used `pg` with bound values. Part 6's query implementation has since moved to Drizzle (ADR 0002).
- PostgreSQL row locks, `SKIP LOCKED`, the closure/outbox transaction, and notification idempotency remain correctness requirements. Part 6 now expresses these through Drizzle; see ADR 0002.
- Each part has its own server package, and Parts 2–6 carry ordered SQL migrations. A repository-wide ORM migration would repeat dependency, schema, and migration changes across those self-contained parts, while still requiring care around the PostgreSQL-specific transaction paths.
- The `pg.query<Row>` generic used in TypeScript is an assertion for the expected result shape; it does not validate returned rows at runtime or prove that the type matches the database schema. An ORM or typed query layer could help with compile-time schema alignment, but that is a separate benefit from injection safety.

An ORM can make parameterized queries the default and can add generated model types. It does not remove the need for boundary validation, database constraints, safe handling of raw SQL, or concurrency tests. With `pg`, bound parameters already keep data separate from SQL syntax; that is the relevant injection defense.

## Guardrails

- Pass values through `pg`'s parameter array; do not build SQL by concatenating untrusted values.
- Allowlist any dynamic SQL identifier or sort expression.
- Keep Zod validation at external boundaries and use database constraints for invariants.
- Preserve transaction boundaries and verify locking behavior with the bidding and auction-close tests when those queries change.

## Revisit when

Reconsider ORM adoption in Parts 1–5 only if a concrete maintenance need emerges. Part 6 is the scoped Drizzle implementation; it does not by itself change the persistence choices in earlier parts.
