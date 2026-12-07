# Wallet GraphQL API

Backend for a multi-currency wallet implemented with NestJS, GraphQL, Prisma 7 and PostgreSQL 19.

## Run

Requirements: Docker Engine with the Compose plugin, and GNU Make (optional).

```bash
cp .env.example .env
make up
# Or: docker compose up --build
```

The API is available at:

- GraphQL: http://localhost:3000/graphql
- Health: http://localhost:3000/health

Compose starts PostgreSQL, a one-shot migration service, two independent API containers (`app` and `app-2`) and Nginx. Nginx distributes requests between the two API containers. Both replicas use the same PostgreSQL database; all critical state and idempotency keys are stored in the database, not in process memory.

Useful commands:

```bash
make ps       # see both API replicas and infrastructure
make logs     # follow logs
make test     # run API integration tests against the running stack
make down     # stop containers; keep PostgreSQL volume
make reset    # DESTRUCTIVE: remove containers and PostgreSQL volume
```

`make down` deliberately preserves the database volume. `make reset` is the only command that deletes it.

## GraphQL

### User balance and activity

The required query works as specified. The additional `currency` field on monthly statistics is an additive extension: a user can own accounts in several currencies and a USD amount must not be added to an EUR amount without an exchange-rate policy.

```graphql
query {
  user(name: "Alice") {
    name
    accounts {
      currency
      balance
      available
      transactions { amount createdAt }
    }
    monthlyStats {
      month
      currency
      income
      expense
      count
    }
  }
}
```

All money values are returned as decimal strings with exactly two fractional digits. Timestamps are ISO-8601 UTC values. Transactions in an account's history include completed, held and failed records; only completed records affect the booked balance.

### Mutations

Every write requires a caller-generated idempotency key (8–128 characters). Repeating the same request with the same key returns the original ledger record. Reusing the key for a different operation or payload is rejected.

```graphql
mutation {
  deposit(
    accountId: 101
    amount: "25.50"
    idempotencyKey: "client-request-0001"
  ) {
    id
    amount
    status
    createdAt
  }
}
```

```graphql
mutation {
  withdraw(
    accountId: 101
    amount: "10.00"
    idempotencyKey: "client-request-0002"
  ) {
    id
    amount
    status
    createdAt
  }
}
```

```graphql
mutation {
  transfer(
    fromAccountId: 101
    toAccountId: 102
    amount: "5.00"
    idempotencyKey: "client-request-0003"
  ) {
    id
    amount
    status
    createdAt
  }
}
```

Rules:

- Amount must be positive and have at most two fractional digits.
- A withdrawal cannot exceed available funds.
- A transfer requires different accounts with the same currency and enough available funds.
- A transfer is one atomic ledger row with both source and destination account references.
- The database enforces idempotency-key uniqueness.
- PostgreSQL row locks serialize operations that touch the same account across both replicas. Multi-account operations lock IDs in ascending order to avoid lock-order deadlocks.
- The API has no authentication layer because none is defined in the assignment. In a real wallet, every account operation must additionally be authorized against the authenticated principal.

## Balance definitions

- `balance`: sum of completed credits minus completed debits.
- `available`: `balance` minus outgoing `HELD` transactions that have no child settlement/release record.
- A held transaction does not change booked balance. A child `COMPLETED` record books the final movement; a child `FAILED` record releases the reservation.
- `FAILED` transactions never affect balance or available funds.

## Monthly statistics

Months are calculated in UTC. Only completed movements crossing the user's ownership boundary are included. Transfers between accounts belonging to the same user are internal movements and are excluded from income, expense and count. Refunds and chargebacks are represented as separate completed movements in the opposite direction and are reflected in the month they are booked.

Statistics are grouped by both month and currency. No implicit FX conversion is attempted because the requirements provide no exchange-rate source or reporting currency.

## Seed query results

The repository's two original SQL seed migrations create the deterministic Alice, Bob and Charlie ledger. The snapshots below are the expected `Query.user` values before running write mutations. They use the same rules as the API: completed movements determine balance, unresolved outgoing holds reduce available, UTC month boundaries are used, and statistics are separated by currency.

The output is presented compactly: each account contains its currency, balance, available amount, and every transaction's `amount` and `createdAt`. Monthly statistics contain `month`, `currency`, `income`, `expense` and `count`.

### Alice
```json
{
  "name": "Alice",
  "accounts": [
    {
      "currency": "USD",
      "balance": "5723.68",
      "available": "5423.68",
      "transactions": [
        {
          "amount": "9.97",
          "createdAt": "2026-12-01T08:00:00.000Z"
        },
        {
          "amount": "200.00",
          "createdAt": "2026-04-01T12:00:00.000Z"
        },
        {
          "amount": "500.00",
          "createdAt": "2026-03-20T12:00:00.000Z"
        },
        {
          "amount": "2500.10",
          "createdAt": "2026-03-12T09:00:00.000Z"
        },
        {
          "amount": "1000.00",
          "createdAt": "2026-03-10T10:00:00.000Z"
        },
        {
          "amount": "25.00",
          "createdAt": "2026-03-09T10:00:00.000Z"
        },
        {
          "amount": "25.00",
          "createdAt": "2026-03-08T10:00:00.000Z"
        },
        {
          "amount": "64.50",
          "createdAt": "2026-03-07T10:00:00.000Z"
        },
        {
          "amount": "80.00",
          "createdAt": "2026-03-06T10:00:00.000Z"
        },
        {
          "amount": "300.00",
          "createdAt": "2026-03-05T10:00:00.000Z"
        },
        {
          "amount": "100.00",
          "createdAt": "2026-02-28T22:00:00.000Z"
        },
        {
          "amount": "1100.00",
          "createdAt": "2026-02-20T12:00:00.000Z"
        },
        {
          "amount": "75.25",
          "createdAt": "2026-02-15T10:00:00.000Z"
        },
        {
          "amount": "150.00",
          "createdAt": "2026-02-14T10:00:00.000Z"
        },
        {
          "amount": "33.33",
          "createdAt": "2026-02-12T10:00:00.000Z"
        },
        {
          "amount": "33.33",
          "createdAt": "2026-02-11T10:00:00.000Z"
        },
        {
          "amount": "33.33",
          "createdAt": "2026-02-10T10:00:00.000Z"
        },
        {
          "amount": "49.99",
          "createdAt": "2026-02-03T11:00:00.000Z"
        },
        {
          "amount": "12.34",
          "createdAt": "2026-02-01T04:30:00.000Z"
        },
        {
          "amount": "0.30",
          "createdAt": "2026-02-01T00:00:00.000Z"
        },
        {
          "amount": "20.00",
          "createdAt": "2026-01-31T23:59:59.999Z"
        },
        {
          "amount": "50.00",
          "createdAt": "2026-01-25T11:00:00.000Z"
        },
        {
          "amount": "199.99",
          "createdAt": "2026-01-20T14:00:00.000Z"
        },
        {
          "amount": "2500.10",
          "createdAt": "2026-01-15T09:00:00.000Z"
        },
        {
          "amount": "1000.00",
          "createdAt": "2026-01-10T12:00:00.000Z"
        },
        {
          "amount": "45.67",
          "createdAt": "2026-01-06T03:00:00.000Z"
        },
        {
          "amount": "45.67",
          "createdAt": "2026-01-05T18:00:00.000Z"
        },
        {
          "amount": "0.20",
          "createdAt": "2026-01-02T10:05:00.000Z"
        },
        {
          "amount": "0.10",
          "createdAt": "2026-01-02T10:00:00.000Z"
        },
        {
          "amount": "2500.10",
          "createdAt": "2025-12-15T09:00:00.000Z"
        }
      ]
    },
    {
      "currency": "USD",
      "balance": "501.23",
      "available": "301.23",
      "transactions": [
        {
          "amount": "200.00",
          "createdAt": "2026-04-01T12:00:00.000Z"
        },
        {
          "amount": "500.00",
          "createdAt": "2026-03-20T12:00:00.000Z"
        },
        {
          "amount": "1.23",
          "createdAt": "2026-02-01T00:00:01.000Z"
        },
        {
          "amount": "1000.00",
          "createdAt": "2026-01-10T12:00:00.000Z"
        }
      ]
    },
    {
      "currency": "EUR",
      "balance": "972.62",
      "available": "972.62",
      "transactions": [
        {
          "amount": "500.00",
          "createdAt": "2026-04-02T10:00:00.000Z"
        },
        {
          "amount": "0.10",
          "createdAt": "2026-03-26T10:00:00.000Z"
        },
        {
          "amount": "0.70",
          "createdAt": "2026-03-25T10:00:00.000Z"
        },
        {
          "amount": "19.99",
          "createdAt": "2026-03-03T10:00:00.000Z"
        },
        {
          "amount": "19.99",
          "createdAt": "2026-02-24T10:00:00.000Z"
        },
        {
          "amount": "19.99",
          "createdAt": "2026-02-23T10:00:00.000Z"
        },
        {
          "amount": "19.99",
          "createdAt": "2026-02-22T10:00:00.000Z"
        },
        {
          "amount": "1012.00",
          "createdAt": "2026-02-20T12:00:00.000Z"
        }
      ]
    },
    {
      "currency": "GBP",
      "balance": "0.00",
      "available": "0.00",
      "transactions": []
    }
  ],
  "monthlyStats": [
    {
      "month": "2025-12",
      "currency": "USD",
      "income": "2500.10",
      "expense": "0.00",
      "count": 1
    },
    {
      "month": "2026-01",
      "currency": "USD",
      "income": "2550.40",
      "expense": "265.66",
      "count": 7
    },
    {
      "month": "2026-02",
      "currency": "EUR",
      "income": "1012.00",
      "expense": "59.97",
      "count": 4
    },
    {
      "month": "2026-02",
      "currency": "USD",
      "income": "226.77",
      "expense": "1212.33",
      "count": 10
    },
    {
      "month": "2026-03",
      "currency": "EUR",
      "income": "20.69",
      "expense": "0.10",
      "count": 3
    },
    {
      "month": "2026-03",
      "currency": "USD",
      "income": "2500.10",
      "expense": "64.50",
      "count": 2
    },
    {
      "month": "2026-12",
      "currency": "USD",
      "income": "0.00",
      "expense": "9.97",
      "count": 1
    }
  ]
}
```

### Bob
```json
{
  "name": "Bob",
  "accounts": [
    {
      "currency": "USD",
      "balance": "620.57",
      "available": "560.57",
      "transactions": [
        {
          "amount": "400.00",
          "createdAt": "2026-04-20T10:00:00.000Z"
        },
        {
          "amount": "400.00",
          "createdAt": "2026-04-05T10:00:00.000Z"
        },
        {
          "amount": "10.00",
          "createdAt": "2026-03-19T10:00:00.000Z"
        },
        {
          "amount": "60.00",
          "createdAt": "2026-03-18T10:00:00.000Z"
        },
        {
          "amount": "0.10",
          "createdAt": "2026-03-17T10:00:00.000Z"
        },
        {
          "amount": "0.10",
          "createdAt": "2026-03-16T10:00:00.000Z"
        },
        {
          "amount": "0.10",
          "createdAt": "2026-03-15T10:00:00.000Z"
        },
        {
          "amount": "400.00",
          "createdAt": "2026-03-10T10:00:00.000Z"
        },
        {
          "amount": "88.88",
          "createdAt": "2026-03-01T07:59:59.999Z"
        },
        {
          "amount": "500.00",
          "createdAt": "2026-02-18T12:00:00.000Z"
        },
        {
          "amount": "75.25",
          "createdAt": "2026-02-15T10:00:00.000Z"
        },
        {
          "amount": "150.00",
          "createdAt": "2026-02-14T10:00:00.000Z"
        },
        {
          "amount": "125.00",
          "createdAt": "2026-02-02T10:00:00.000Z"
        },
        {
          "amount": "250.00",
          "createdAt": "2026-01-20T10:00:00.000Z"
        },
        {
          "amount": "1800.00",
          "createdAt": "2026-01-15T09:00:00.000Z"
        }
      ]
    },
    {
      "currency": "EUR",
      "balance": "309.40",
      "available": "309.40",
      "transactions": [
        {
          "amount": "0.10",
          "createdAt": "2026-03-26T10:00:00.000Z"
        },
        {
          "amount": "0.70",
          "createdAt": "2026-03-25T10:00:00.000Z"
        },
        {
          "amount": "50.00",
          "createdAt": "2026-03-01T10:00:00.000Z"
        },
        {
          "amount": "200.00",
          "createdAt": "2026-02-19T10:00:00.000Z"
        },
        {
          "amount": "460.00",
          "createdAt": "2026-02-18T12:00:00.000Z"
        }
      ]
    },
    {
      "currency": "EUR",
      "balance": "150.00",
      "available": "116.67",
      "transactions": [
        {
          "amount": "100.00",
          "createdAt": "2026-03-04T10:00:00.000Z"
        },
        {
          "amount": "33.33",
          "createdAt": "2026-03-02T10:00:00.000Z"
        },
        {
          "amount": "50.00",
          "createdAt": "2026-03-01T10:00:00.000Z"
        },
        {
          "amount": "200.00",
          "createdAt": "2026-02-19T10:00:00.000Z"
        }
      ]
    }
  ],
  "monthlyStats": [
    {
      "month": "2026-01",
      "currency": "USD",
      "income": "1800.00",
      "expense": "250.00",
      "count": 2
    },
    {
      "month": "2026-02",
      "currency": "EUR",
      "income": "460.00",
      "expense": "0.00",
      "count": 1
    },
    {
      "month": "2026-02",
      "currency": "USD",
      "income": "125.00",
      "expense": "575.25",
      "count": 3
    },
    {
      "month": "2026-03",
      "currency": "EUR",
      "income": "0.10",
      "expense": "0.70",
      "count": 2
    },
    {
      "month": "2026-03",
      "currency": "USD",
      "income": "10.00",
      "expense": "489.18",
      "count": 6
    },
    {
      "month": "2026-04",
      "currency": "USD",
      "income": "400.00",
      "expense": "400.00",
      "count": 2
    }
  ]
}
```

### Charlie
```json
{
  "name": "Charlie",
  "accounts": [
    {
      "currency": "USD",
      "balance": "1047.23",
      "available": "1047.23",
      "transactions": [
        {
          "amount": "5000.00",
          "createdAt": "2026-03-03T10:00:00.000Z"
        },
        {
          "amount": "120.00",
          "createdAt": "2026-03-02T10:00:00.000Z"
        },
        {
          "amount": "120.00",
          "createdAt": "2026-02-06T10:00:00.000Z"
        },
        {
          "amount": "120.00",
          "createdAt": "2026-02-05T10:00:00.000Z"
        },
        {
          "amount": "125.00",
          "createdAt": "2026-02-02T10:00:00.000Z"
        },
        {
          "amount": "77.77",
          "createdAt": "2026-01-22T10:00:00.000Z"
        },
        {
          "amount": "250.00",
          "createdAt": "2026-01-20T10:00:00.000Z"
        },
        {
          "amount": "1000.00",
          "createdAt": "2026-01-01T01:00:00.000Z"
        }
      ]
    },
    {
      "currency": "GBP",
      "balance": "0.00",
      "available": "0.00",
      "transactions": [
        {
          "amount": "300.00",
          "createdAt": "2026-03-05T10:00:00.000Z"
        },
        {
          "amount": "300.00",
          "createdAt": "2026-03-04T10:00:00.000Z"
        }
      ]
    }
  ],
  "monthlyStats": [
    {
      "month": "2026-01",
      "currency": "USD",
      "income": "1250.00",
      "expense": "77.77",
      "count": 3
    },
    {
      "month": "2026-02",
      "currency": "USD",
      "income": "0.00",
      "expense": "245.00",
      "count": 2
    },
    {
      "month": "2026-03",
      "currency": "USD",
      "income": "120.00",
      "expense": "0.00",
      "count": 1
    }
  ]
}
```

## Tests

`npm run test:integration` runs GraphQL integration tests against an already-running instance and requires both `GRAPHQL_URL` and `DATABASE_URL` to be reachable from the test process. `make test` runs them through Compose, where both connections are configured automatically.

The integration suite checks:

- `Query.user` for Alice, Bob and Charlie, including seeded balance and available values.
- Deposit idempotency, including a direct SQL assertion that exactly one ledger row is persisted.
- Two simultaneous withdrawals against one funded account: only one may succeed and only the successful withdrawal may appear in the ledger.
- Atomic transfer, verified as one database row with both account references, matching source/destination balance deltas, and a conserved combined balance.
- Idempotency-key conflicts leave the original database row and account balance unchanged.
- Account balances and available funds returned by GraphQL are independently recomputed from persisted PostgreSQL transaction rows.

Mutation tests create isolated temporary users/accounts and remove their rows during test teardown, so rerunning `make test` does not modify the seeded Alice, Bob or Charlie wallets.

GitHub Actions runs database migrations, builds the project and executes the integration suite on pull requests.

## Database migration lifecycle

Migrations run in the dedicated `migrate` service. API containers start only after that service exits successfully. This avoids two API replicas racing to initialize the database. Prisma's migration table records applied migrations. Seed rows live in the initial SQL migration and are not recreated on each application boot.

The hardening migration converts the original floating-point amount column to `NUMERIC(20,2)`, adds idempotency columns and database constraints, adds indexes, and advances PostgreSQL sequences past the manually seeded IDs.

## Operational notes

The supplied Compose credentials are for local development only. Set strong values in `.env` before exposing the service. Production deployment also needs TLS termination, secrets management, authentication, authorization, rate limiting, structured logging, metrics and backups; these are outside the assignment's stated API contract.
