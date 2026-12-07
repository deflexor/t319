import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

const endpoint = process.env.GRAPHQL_URL ?? 'http://127.0.0.1:3000/graphql';

async function request(query, variables = {}) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  assert.equal(response.status, 200);
  return response.json();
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

test('Query.user returns seeded users and the expected financial snapshot', async () => {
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

test('deposit is idempotent and concurrent withdrawals cannot overdraw', async () => {
  const accountId = 104;
  const key = 'integration-deposit-' + randomUUID();
  const depositMutation = [
    'mutation Deposit($accountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  deposit(accountId: $accountId, amount: $amount, idempotencyKey: $idempotencyKey) { id amount status }',
    '}',
  ].join('\n');

  const variables = { accountId, amount: '10.00', idempotencyKey: key };
  const first = await request(depositMutation, variables);
  const second = await request(depositMutation, variables);
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  assert.equal(second.errors, undefined, JSON.stringify(second.errors));
  assert.equal(first.data.deposit.id, second.data.deposit.id);

  const withdrawalMutation = [
    'mutation Withdraw($accountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  withdraw(accountId: $accountId, amount: $amount, idempotencyKey: $idempotencyKey) { id amount }',
    '}',
  ].join('\n');
  const results = await Promise.all([
    request(withdrawalMutation, {
      accountId,
      amount: '7.00',
      idempotencyKey: 'integration-withdraw-a-' + randomUUID(),
    }),
    request(withdrawalMutation, {
      accountId,
      amount: '7.00',
      idempotencyKey: 'integration-withdraw-b-' + randomUUID(),
    }),
  ]);

  const succeeded = results.filter((result) => result.errors === undefined);
  const failed = results.filter((result) => result.errors !== undefined);
  assert.equal(succeeded.length, 1, JSON.stringify(results));
  assert.equal(failed.length, 1, JSON.stringify(results));

  const after = await request(userQuery, { name: 'Alice' });
  const account = after.data.user.accounts.find((item) => item.id === accountId);
  assert.equal(account.balance, '3.00');
  assert.equal(account.available, '3.00');
});

test('transfer moves funds atomically between equal-currency accounts', async () => {
  const transferMutation = [
    'mutation Transfer($fromAccountId: Int!, $toAccountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  transfer(fromAccountId: $fromAccountId, toAccountId: $toAccountId, amount: $amount, idempotencyKey: $idempotencyKey) { id amount status }',
    '}',
  ].join('\n');
  const body = await request(transferMutation, {
    fromAccountId: 104,
    toAccountId: 302,
    amount: '1.00',
    idempotencyKey: 'integration-transfer-' + randomUUID(),
  });
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  assert.equal(body.data.transfer.amount, '1.00');
  assert.equal(body.data.transfer.status, 'COMPLETED');
});

test('same idempotency key cannot be reused for a different request', async () => {
  const mutation = [
    'mutation Deposit($accountId: Int!, $amount: String!, $idempotencyKey: String!) {',
    '  deposit(accountId: $accountId, amount: $amount, idempotencyKey: $idempotencyKey) { id }',
    '}',
  ].join('\n');
  const key = 'integration-key-conflict-' + randomUUID();
  const first = await request(mutation, {
    accountId: 104,
    amount: '0.01',
    idempotencyKey: key,
  });
  const second = await request(mutation, {
    accountId: 104,
    amount: '0.02',
    idempotencyKey: key,
  });
  assert.equal(first.errors, undefined, JSON.stringify(first.errors));
  assert.ok(second.errors?.length, 'expected idempotency conflict');
});
