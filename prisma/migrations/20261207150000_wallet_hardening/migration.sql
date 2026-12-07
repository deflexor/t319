-- Use exact decimal arithmetic for all monetary values.
ALTER TABLE "transactions"
  ALTER COLUMN "amount" TYPE NUMERIC(20, 2)
  USING ROUND("amount"::numeric, 2);

-- Let PostgreSQL create timestamps and default transaction state for new rows.
ALTER TABLE "transactions"
  ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "status" SET DEFAULT 'COMPLETED';

-- Idempotency is enforced by the database and shared by all app replicas.
ALTER TABLE "transactions"
  ADD COLUMN "idempotency_key" TEXT,
  ADD COLUMN "request_hash" TEXT;

CREATE UNIQUE INDEX "transactions_idempotency_key_key"
  ON "transactions"("idempotency_key");

-- Keep malformed ledger entries out even if a future writer bypasses GraphQL.
ALTER TABLE "transactions"
  ADD CONSTRAINT "transactions_amount_positive_check" CHECK ("amount" > 0),
  ADD CONSTRAINT "transactions_has_account_check"
    CHECK ("account_from" IS NOT NULL OR "account_to" IS NOT NULL),
  ADD CONSTRAINT "transactions_distinct_accounts_check"
    CHECK ("account_from" IS NULL OR "account_to" IS NULL OR "account_from" <> "account_to");

CREATE UNIQUE INDEX "users_name_key" ON "users"("name");
CREATE INDEX "accounts_user_id_idx" ON "accounts"("user_id");
CREATE INDEX "transactions_account_from_created_at_idx"
  ON "transactions"("account_from", "created_at");
CREATE INDEX "transactions_account_to_created_at_idx"
  ON "transactions"("account_to", "created_at");
CREATE INDEX "transactions_status_account_from_idx"
  ON "transactions"("status", "account_from");

-- The seed migration inserts explicit SERIAL ids. Advance all sequences so
-- the first application-created row cannot collide with a seed row.
SELECT setval(
  pg_get_serial_sequence('"users"', 'id'),
  GREATEST(COALESCE((SELECT MAX("id") FROM "users"), 1), 1),
  true
);
SELECT setval(
  pg_get_serial_sequence('"accounts"', 'id'),
  GREATEST(COALESCE((SELECT MAX("id") FROM "accounts"), 1), 1),
  true
);
SELECT setval(
  pg_get_serial_sequence('"transactions"', 'id'),
  GREATEST(COALESCE((SELECT MAX("id") FROM "transactions"), 1), 1),
  true
);
