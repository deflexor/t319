import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { after, test } from 'node:test';

const endpoint = process.env.GRAPHQL_URL ?? 'http://127.0.0.1:3000/graphql';
const databaseUrl = process.env.DATABASE_URL;
assert.ok(databaseUrl, 'DATABASE_URL is required for database-backed integration tests');

const { Pool } = pg;
const pool = new Pool({ connectionString: databaseUrl });
const integrationUserIds = [];

after(async () => {
  for (const userId of integrationUserIds) {
    await queryDatabase(
      'DELETE FROM transactions WHERE account_from IN (SELECT id FROM accounts WHERE user_id = $1) OR account_to IN (SELECT id FROM accounts WHERE user_id = $1)',
      [userId],
    );
    await queryDatabase('DELETE FROM accounts WHERE user_id = $1', [userId]);
    await queryDatabase('DELETE FROM users WHERE id = $1', [userId]);
  }
  await pool.end();
});

async function request(query, variables = {}) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

async function queryDatabase(sql, values = []) {
  return pool.query(sql, values);
}

async function createIntegrationUser(currencies) {
  const { rows } = await queryDatabase(
    'INSERT INTO users (name) VALUES ($1) RETURNING id',
    ['wallet-integration-' + randomUUID()],
  );
  const userId = rows[0].id;
  integrationUserIds.push(userId);

  const accountIds = [];
  for (const currency of currencies) {
    const inserted = await queryDatabase(
      'INSERT INTO accounts (user_id, currency) VALUES ($1, $2) RETURNING id',
      [userId, currency],
    );
    accountIds.push(inserted.rows[0].id);
  }

  return { userId, accountIds };
}

function toCents(value) {
  const text = String(value);
  const negative = text.startsWith('-');
  const normalized = negative ? text.slice(1) : text;
  const [whole, fraction = ''] = normalized.split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
  return negative ? -cents : cents;
}

function fromCents(cents) {
  const negative = cents < 0n;
  const absolute = negative ? -cents : cents;
  const whole = absolute / 100n;
  const fraction = String(absolute % 100n).padStart(2, '0');
  return (negative ? '-' : '') + whole + '.' + fraction;
}

function addMoney(left, right) {
  return fromCents(toCents(left) + toCents(right));
}

async function readAccountState(accountId) {
  const { rows } = await queryDatabase(
    [
      'SELECT',
      '  a.id,',
      '  a.currency::text AS currency,',
      '  COALESCE(SUM(CASE',
      "    WHEN t.status = 'COMPLETED' AND t.account_to = a.id THEN t.amount",
      "    WHEN t.status = 'COMPLETED' AND t.account_from = a.id THEN -t.amount",
      '    ELSE 0::numeric',
      '  END), 0)::text AS balance,',
      '  COALESCE(SUM(CASE',
      "    WHEN t.status = 'HELD' AND t.account_from = a.id",
      '      AND NOT EXISTS (',
      '        SELECT 1 FROM transactions child WHERE child.parent_id = t.id',
      '      ) THEN t.amount',
      '    ELSE 0::numeric',
      '  END), 0)::text AS active_holds,',
      '  COUNT(t.id)::int AS transaction_count',
      'FROM accounts a',
      'LEFT JOIN transactions t ON t.account_from = a.id OR t.account_to = a.id',
      'WHERE a.id = $1',
      'GROUP BY a.id, a.currency',
    ].join('\n'),
    [accountId],
  );

  assert.equal(rows.length, 1, 'expected account ' + accountId + ' to exist');
  const row = rows[0];
  return {
    id: row.id,
    currency: row.currency.trim(),
    balance: fromCents(toCents(row.balance)),
    available: fromCents(toCents(row.balance) - toCents(row.active_holds)),
    transactionCount: row.transaction_count,
  };
}

async function readTransactionsByKeys(keys) {
  const { rows } = await queryDatabase(
    [
      'SELECT',
      '  id, account_from, account_to, amount::text AS amount,',
      '  status::text AS status, idempotency_key, request_hash',
      'FROM transactions',
      'WHERE idempotency_key = ANY($1::text[])',
      'ORDER BY id',
    ].join('\n'),
    [keys],
  );
  return rows;
}

const userQuery = [
  'query User($name: String!) {',
  '  user(name: $name) {',
  '    name',
  '    accounts { id currency balance available transactions { amount createdAt } }',
  '    monthlyStats { month currency income expense count }',
  '  }',
  '}',
].join('\n');

test('Query.user returns seeded users and matches balances derived directly from PostgreSQL', async () => {
  const expectedBalances = {
    Alice: [
      ['USD', '5723.68', '5423.68'],
      ['USD', '501.23', '301.23'],
      ['EUR', '972.62', '972.62'],
      ['GBP', '0.00', '0.00'],
    ],
    Bob: [
      ['USD', '620.57', '560.57'],
      ['EUR', '309.40', '309.40'],
      ['EUR', '150.00', '116.67'],
    ],
    Charlie: [
      ['USD', '1047.23', '1047.23'],
      ['GBP', '0.00', '0.00'],
    ],
  };

  for (const name of ['Alice', 'Bob', 'Charlie']) {
    const body = await request(userQuery, { name });
    assert.equal(body.errors, undefined, JSON.stringify(body.errors));
    assert.equal(body.data.user.name, name);

    const accounts = body.data.user.accounts;
    assert.deepEqual(
      accounts.map(({ currency, balance, available }) => [
        currency,
        balance,
        available,
      ]),
      expectedBalances[name],
    );

    for (const account of accounts) {
      assert.match(account.balance, /^-?\d+\.\d{2}$/);
      assert.match(account.available, /^-?\d+\.\d{2}$/);
      assert.ok(Array.isArray(account.transactions));

      const storedState = await readAccountState(account.id);
      assert.equal(account.currency, storedState.currency);
      assert.equal(account.balance, storedState.balance);
      assert.equal(account.available, storedState.available);
    }

    assert.ok(Array.isArray(body.data.user.monthlyStats));
    for (const stat of body.data.user.monthlyStats) {
      assert.match(stat.month, /^\d{4}-\d{2}$/);
      assert.ok(['USD', 'EUR', 'GBP'].includes(stat.currency));
      assert.match(stat.income, /^\d+\.\d{2}$/);
      assert.match(stat.expense, /^\d+\.\d{2}$/);
      assert.ok(Number.isInteger(stat.count));
    }
  }
});

test('deposit persists exactly once and concurrent withdrawals persist only the winner', async () => {
  const { accountIds: [accountId] } = await createIntegrationUser(['USD']);
  const before = await readAccountState(accountId);
  const depositKey = 'integration-deposit-' + randomUUID();
  const depositMutation = [
    'mutation Deposit($accountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  deposit(accountId: $accountId, amount: $amount, idempotencyKey: $idempotencyKey) { id amount status }',
    '}',
  ].join('\n');

  const depositVariables = {
    accountId,
    amount: '10.00',
    idempotencyKey: depositKey,
  };
  const first = await request(depositMutation, depositVariables);
  const second = await request(depositMutation, depositVariables);
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  assert.equal(second.errors, undefined, JSON.stringify(second.errors));
  assert.equal(first.data.deposit.id, second.data.deposit.id);

  const depositRows = await readTransactionsByKeys([depositKey]);
  assert.equal(depositRows.length, 1, 'idempotent retry must create only one database row');
  assert.equal(depositRows[0].id, first.data.deposit.id);
  assert.equal(depositRows[0].account_from, null);
  assert.equal(depositRows[0].account_to, accountId);
  assert.equal(depositRows[0].amount, '10.00');
  assert.equal(depositRows[0].status, 'COMPLETED');
  assert.match(depositRows[0].request_hash, /^[a-f0-9]{64}$/);

  const afterDeposit = await readAccountState(accountId);
  assert.equal(afterDeposit.balance, addMoney(before.balance, '10.00'));
  assert.equal(afterDeposit.available, addMoney(before.available, '10.00'));
  assert.equal(afterDeposit.transactionCount, before.transactionCount + 1);

  const withdrawalMutation = [
    'mutation Withdraw($accountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  withdraw(accountId: $accountId, amount: $amount, idempotencyKey: $idempotencyKey) { id amount }',
    '}',
  ].join('\n');
  const withdrawalRequests = [
    {
      accountId,
      amount: '7.00',
      idempotencyKey: 'integration-withdraw-a-' + randomUUID(),
    },
    {
      accountId,
      amount: '7.00',
      idempotencyKey: 'integration-withdraw-b-' + randomUUID(),
    },
  ];
  const results = await Promise.all(
    withdrawalRequests.map((variables) => request(withdrawalMutation, variables)),
  );

  const succeeded = results
    .map((result, index) => ({ result, key: withdrawalRequests[index].idempotencyKey }))
    .filter(({ result }) => result.errors === undefined);
  const failed = results.filter((result) => result.errors !== undefined);
  assert.equal(succeeded.length, 1, JSON.stringify(results));
  assert.equal(failed.length, 1, JSON.stringify(results));

  const withdrawalRows = await readTransactionsByKeys(
    withdrawalRequests.map(({ idempotencyKey }) => idempotencyKey),
  );
  assert.equal(
    withdrawalRows.length,
    1,
    'the rejected concurrent withdrawal must not leave a ledger row',
  );
  assert.equal(withdrawalRows[0].id, succeeded[0].result.data.withdraw.id);
  assert.equal(withdrawalRows[0].account_from, accountId);
  assert.equal(withdrawalRows[0].account_to, null);
  assert.equal(withdrawalRows[0].amount, '7.00');
  assert.equal(withdrawalRows[0].status, 'COMPLETED');

  const afterWithdrawals = await readAccountState(accountId);
  assert.equal(afterWithdrawals.balance, addMoney(afterDeposit.balance, '-7.00'));
  assert.equal(afterWithdrawals.available, addMoney(afterDeposit.available, '-7.00'));
  assert.equal(afterWithdrawals.balance, '3.00');
  assert.equal(afterWithdrawals.available, '3.00');
  assert.equal(afterWithdrawals.transactionCount, before.transactionCount + 2);
});

test('transfer is one persisted ledger row and changes both account balances atomically', async () => {
  const { accountIds: [fromAccountId, toAccountId] } =
    await createIntegrationUser(['USD', 'USD']);
  const amount = '1.00';
  const idempotencyKey = 'integration-transfer-' + randomUUID();
  const fundingKey = 'integration-transfer-funding-' + randomUUID();
  const depositMutation = [
    'mutation Deposit($accountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  deposit(accountId: $accountId, amount: $amount, idempotencyKey: $idempotencyKey) { id amount status }',
    '}',
  ].join('\\n');
  const funding = await request(depositMutation, {
    accountId: fromAccountId,
    amount: '5.00',
    idempotencyKey: fundingKey,
  });
  assert.equal(funding.errors, undefined, JSON.stringify(funding.errors));
  const fundingRows = await readTransactionsByKeys([fundingKey]);
  assert.equal(fundingRows.length, 1);
  assert.equal(fundingRows[0].account_to, fromAccountId);
  assert.equal(fundingRows[0].amount, '5.00');
  assert.equal(fundingRows[0].status, 'COMPLETED');

  const beforeFrom = await readAccountState(fromAccountId);
  const beforeTo = await readAccountState(toAccountId);
  assert.equal(beforeFrom.balance, '5.00');
  assert.equal(beforeFrom.available, '5.00');
  assert.equal(beforeFrom.currency, beforeTo.currency);

  const transferMutation = [
    'mutation Transfer($fromAccountId: Int!, $toAccountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  transfer(fromAccountId: $fromAccountId, toAccountId: $toAccountId, amount: $amount, idempotencyKey: $idempotencyKey) { id amount status }',
    '}',
  ].join('\n');
  const body = await request(transferMutation, {
    fromAccountId,
    toAccountId,
    amount,
    idempotencyKey,
  });
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  assert.equal(body.data.transfer.amount, amount);
  assert.equal(body.data.transfer.status, 'COMPLETED');

  const rows = await readTransactionsByKeys([idempotencyKey]);
  assert.equal(rows.length, 1, 'transfer must be represented by exactly one ledger row');
  assert.equal(rows[0].id, body.data.transfer.id);
  assert.equal(rows[0].account_from, fromAccountId);
  assert.equal(rows[0].account_to, toAccountId);
  assert.equal(rows[0].amount, amount);
  assert.equal(rows[0].status, 'COMPLETED');
  assert.match(rows[0].request_hash, /^[a-f0-9]{64}$/);

  const afterFrom = await readAccountState(fromAccountId);
  const afterTo = await readAccountState(toAccountId);
  assert.equal(afterFrom.balance, addMoney(beforeFrom.balance, '-' + amount));
  assert.equal(afterFrom.available, addMoney(beforeFrom.available, '-' + amount));
  assert.equal(afterTo.balance, addMoney(beforeTo.balance, amount));
  assert.equal(afterTo.available, addMoney(beforeTo.available, amount));
  assert.equal(afterFrom.transactionCount, beforeFrom.transactionCount + 1);
  assert.equal(afterTo.transactionCount, beforeTo.transactionCount + 1);
  assert.equal(
    addMoney(afterFrom.balance, afterTo.balance),
    addMoney(beforeFrom.balance, beforeTo.balance),
    'same-currency transfer must conserve the combined account balance',
  );
});

test('same idempotency key cannot be reused for a different request or alter persisted data', async () => {
  const { accountIds: [accountId] } = await createIntegrationUser(['USD']);
  const before = await readAccountState(accountId);
  const mutation = [
    'mutation Deposit($accountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  deposit(accountId: $accountId, amount: $amount, idempotencyKey: $idempotencyKey) { id }',
    '}',
  ].join('\n');
  const key = 'integration-key-conflict-' + randomUUID();
  const first = await request(mutation, {
    accountId,
    amount: '0.01',
    idempotencyKey: key,
  });
  const second = await request(mutation, {
    accountId,
    amount: '0.02',
    idempotencyKey: key,
  });
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  assert.ok(second.errors?.length, 'expected idempotency conflict');

  const rows = await readTransactionsByKeys([key]);
  assert.equal(rows.length, 1, 'conflicting replay must not insert or replace a row');
  assert.equal(rows[0].id, first.data.deposit.id);
  assert.equal(rows[0].account_to, accountId);
  assert.equal(rows[0].amount, '0.01');
  assert.equal(rows[0].status, 'COMPLETED');
  assert.match(rows[0].request_hash, /^[a-f0-9]{64}$/);

  const after = await readAccountState(accountId);
  assert.equal(after.balance, addMoney(before.balance, '0.01'));
  assert.equal(after.available, addMoney(before.available, '0.01'));
  assert.equal(after.transactionCount, before.transactionCount + 1);
});
