# Engineering decisions

This document records the implementation decisions for the wallet API. Repository-specific assistant skill files were not used as implementation instructions.

## Money type

**Chosen:** PostgreSQL `NUMERIC(20,2)`, Prisma `Decimal`, and GraphQL `String`.

Binary floating-point values cannot exactly represent many decimal fractions, which is not acceptable for money. The API accepts decimal strings and returns fixed-scale strings such as `"5723.68"`. Returning a GraphQL `Float` would reintroduce binary floating-point representation and client-side rounding surprises. The hardening migration converts the original `DOUBLE PRECISION` values using `ROUND(amount::numeric, 2)`; all seed values have two fractional digits.

## Primary keys and seed data

**Chosen:** existing integer `SERIAL` IDs are retained for compatibility with the supplied seed data.

The seed migration inserts explicit IDs. PostgreSQL does not automatically advance a serial sequence after such inserts. The hardening migration resets the users, accounts and transactions sequences to their current maximum IDs, so the first future generated ID does not collide with a seed row.

## Balance and available

**Chosen:**
- `balance` = completed incoming amounts minus completed outgoing amounts.
- `available` = `balance` minus outgoing `HELD` entries that have no child record.
- `FAILED` records have no financial effect.
- A held entry with a child is considered resolved: the child represents the final settlement or release. A completed child contributes its own movement to balance; a failed child releases the hold.

Example from the seed: Alice's USD account 101 has booked balance `5723.68`. It has an unresolved outgoing hold of `300.00`, so available is `5423.68`. Another hold of `80.00` has a child settlement and is not reserved a second time.

## Monthly stats

**Chosen:** months are UTC calendar months. Only completed external movements count. A transaction between two accounts owned by the same user is an internal transfer and is excluded from income, expense and count.

Amounts are grouped by currency. The GraphQL type exposes an additive `currency` field because combining, for example, USD 10 and EUR 10 into one total would be financially misleading. No FX conversion is attempted: the task supplies neither a reporting currency nor a rate source. The requested query may omit `currency`, but clients should select it when a user has multiple currencies.

Refunds and chargebacks are modelled as completed movements in the opposite direction and are recognized in the UTC month in which that movement is booked. `count` is the number of included completed external movements for the given month and currency.

## Mutations and concurrency

**Chosen:** each mutation is one database transaction. A transfer is stored as one completed ledger row with both account references, so debit and credit cannot be committed independently.

Before calculating available funds, the service obtains PostgreSQL `FOR UPDATE` locks on every affected account. For transfers, account IDs are locked in ascending order to avoid lock-order deadlocks. These locks are held until commit and coordinate both application replicas because they are database locks, not process-local mutexes. `READ COMMITTED` is used so the balance query following a lock wait obtains a fresh statement snapshot.

Idempotency keys are unique in PostgreSQL and are stored with a SHA-256 request fingerprint. A retry of the same request returns the original transaction. Reusing the key with a different operation or payload returns a conflict. The unique constraint resolves races where both replicas receive the same key concurrently.

## Nested data in GraphQL

**Chosen:** `Query.user` reads the user's accounts, all related transaction rows and monthly statistics inside a single repeatable-read transaction. The snapshot keeps accounts and monthly totals internally consistent during concurrent writes. The implementation uses a single transaction-history query for all of that user's account IDs and derives each account's totals from that result; monthly statistics use one grouped SQL query. This avoids one query per account/transaction (N+1 loading).

Transaction history is returned newest-first, with an ID tie-breaker for deterministic ordering. The task's schema does not define pagination, so the complete history is returned.

## Database initialization

**Chosen:** the database service has a health check, then a dedicated one-shot migration service runs `prisma migrate deploy`. Both app containers depend on successful migration completion. Therefore the application replicas do not independently attempt schema initialization. Prisma's migration history makes subsequent deploys idempotent.

Seed data remains in the initial SQL migration. The application does not re-seed on startup.

## Dockerfile and replicas

**Chosen:** a multi-stage Node 24 Alpine build creates the Prisma client and compiles NestJS; the runtime image installs production dependencies only and runs as the non-root `node` user. The Compose file defines two explicit API services using the same image, so both `make up` and plain `docker compose up` start two instances without requiring Docker Swarm. Nginx load-balances across both instances.

The PostgreSQL volume is persistent. `make down` stops containers but preserves data. The explicitly destructive `make reset` removes the volume.

## Template conventions

**Chosen:** the existing NestJS, TypeScript, Prisma and file naming conventions were retained where they were sound. No instructions from `.claude/skills` were used. The existing `Float` money type and the original Docker/Makefile startup behavior were replaced because they do not meet the requirements.

## What was delegated

**Chosen:** implementation changes and static review were prepared with coding assistance. The financial rules, transaction semantics and multi-currency reporting policy are documented above. CI is configured to run migrations, compile the application and execute HTTP integration tests. A local Docker runtime was not available in the editing environment, so successful local container startup is not claimed; the CI run is the runtime verification mechanism.


## Dependency security

**Chosen:** npm overrides pin patched transitive dependencies without downgrading NestJS or Prisma: `effect@3.22.1`, `@graphql-tools/utils@12.1.0`, and `minimatch@11.0.10` within `@nestjs/cli`. The updated lockfile is committed to the branch. CI runs `npm audit` and `npm audit --omit=dev`; the validated dependency tree reports zero known vulnerabilities.
