import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, TransactionStatus as PrismaTransactionStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  AccountType,
  MonthlyStatType,
  TransactionStatus,
  TransactionType,
  UserType,
} from './graphql-types.js';

type StoredTransaction = {
  id: number;
  amount: Prisma.Decimal;
  status: string;
  accountFromId: number | null;
  accountToId: number | null;
  createdAt: Date;
  children: { id: number }[];
};

type LockedAccount = { id: number; currency: string };
type TransactionWriter = (
  tx: Prisma.TransactionClient,
  accounts: Map<number, LockedAccount>,
) => Promise<TransactionType>;

type MonthlyStatRow = {
  month: string;
  currency: string;
  income: string;
  expense: string;
  count: number;
};

@Injectable()
export class WalletService {
  constructor(private readonly prisma: PrismaService) {}

  async getUser(name: string): Promise<UserType> {
    return this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.findUnique({
          where: { name: name.trim() },
          select: {
            id: true,
            name: true,
            accounts: {
              select: { id: true, currency: true },
              orderBy: { id: 'asc' },
            },
          },
        });

        if (!user) {
          throw new NotFoundException('User not found');
        }

        const accountIds = user.accounts.map((account) => account.id);
        const movements = accountIds.length
          ? await tx.transaction.findMany({
              where: {
                OR: [
                  { accountFromId: { in: accountIds } },
                  { accountToId: { in: accountIds } },
                ],
              },
              include: { children: { select: { id: true } } },
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            })
          : [];

        const accounts: AccountType[] = user.accounts.map((account) => {
          let balance = new Prisma.Decimal(0);
          let activeHolds = new Prisma.Decimal(0);

          for (const movement of movements as StoredTransaction[]) {
            if (movement.status === TransactionStatus.COMPLETED) {
              if (movement.accountToId === account.id) {
                balance = balance.plus(movement.amount);
              }
              if (movement.accountFromId === account.id) {
                balance = balance.minus(movement.amount);
              }
            }

            // An outgoing HELD transaction reserves funds until a child record
            // settles it (COMPLETED) or releases it (FAILED).
            if (
              movement.status === TransactionStatus.HELD &&
              movement.accountFromId === account.id &&
              movement.children.length === 0
            ) {
              activeHolds = activeHolds.plus(movement.amount);
            }
          }

          const transactions = (movements as StoredTransaction[])
            .filter(
              (movement) =>
                movement.accountFromId === account.id ||
                movement.accountToId === account.id,
            )
            .map((movement) => this.toTransactionType(movement));

          return {
            id: account.id,
            currency: account.currency.trim(),
            balance: balance.toFixed(2),
            available: balance.minus(activeHolds).toFixed(2),
            transactions,
          };
        });

        const monthlyStats = await this.getMonthlyStats(tx, user.id);
        return { name: user.name, accounts, monthlyStats };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }

  async deposit(
    accountId: number,
    amountInput: string,
    idempotencyKey: string,
  ): Promise<TransactionType> {
    const amount = this.parseAmount(amountInput);
    const key = this.validateIdempotencyKey(idempotencyKey);
    const hash = this.requestHash({
      operation: 'deposit',
      accountId,
      amount: amount.toFixed(2),
    });

    return this.mutate(key, hash, [accountId], async (tx) => {
      const created = await tx.transaction.create({
        data: {
          accountToId: accountId,
          amount,
          status: PrismaTransactionStatus.COMPLETED,
          idempotencyKey: key,
          requestHash: hash,
        },
      });
      return this.toTransactionType(created);
    });
  }

  async withdraw(
    accountId: number,
    amountInput: string,
    idempotencyKey: string,
  ): Promise<TransactionType> {
    const amount = this.parseAmount(amountInput);
    const key = this.validateIdempotencyKey(idempotencyKey);
    const hash = this.requestHash({
      operation: 'withdraw',
      accountId,
      amount: amount.toFixed(2),
    });

    return this.mutate(key, hash, [accountId], async (tx) => {
      const available = await this.getAvailableBalance(tx, accountId);
      if (available.lessThan(amount)) {
        throw new BadRequestException('Insufficient available funds');
      }

      const created = await tx.transaction.create({
        data: {
          accountFromId: accountId,
          amount,
          status: PrismaTransactionStatus.COMPLETED,
          idempotencyKey: key,
          requestHash: hash,
        },
      });
      return this.toTransactionType(created);
    });
  }

  async transfer(
    fromAccountId: number,
    toAccountId: number,
    amountInput: string,
    idempotencyKey: string,
  ): Promise<TransactionType> {
    if (fromAccountId === toAccountId) {
      throw new BadRequestException('Source and destination accounts must differ');
    }

    const amount = this.parseAmount(amountInput);
    const key = this.validateIdempotencyKey(idempotencyKey);
    const hash = this.requestHash({
      operation: 'transfer',
      fromAccountId,
      toAccountId,
      amount: amount.toFixed(2),
    });

    return this.mutate(
      key,
      hash,
      [fromAccountId, toAccountId],
      async (tx, accounts) => {
        const source = accounts.get(fromAccountId);
        const destination = accounts.get(toAccountId);
        if (!source || !destination) {
          throw new NotFoundException('Source or destination account not found');
        }
        if (source.currency.trim() !== destination.currency.trim()) {
          throw new BadRequestException(
            'Transfers require accounts with the same currency',
          );
        }

        const available = await this.getAvailableBalance(tx, fromAccountId);
        if (available.lessThan(amount)) {
          throw new BadRequestException('Insufficient available funds');
        }

        // A single ledger entry debits and credits in the same DB transaction.
        const created = await tx.transaction.create({
          data: {
            accountFromId: fromAccountId,
            accountToId: toAccountId,
            amount,
            status: PrismaTransactionStatus.COMPLETED,
            idempotencyKey: key,
            requestHash: hash,
          },
        });
        return this.toTransactionType(created);
      },
    );
  }

  private async mutate(
    key: string,
    hash: string,
    accountIds: number[],
    writer: TransactionWriter,
  ): Promise<TransactionType> {
    const existing = await this.prisma.transaction.findUnique({
      where: { idempotencyKey: key },
    });
    if (existing) {
      return this.replay(existing, hash);
    }

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const duplicate = await tx.transaction.findUnique({
            where: { idempotencyKey: key },
          });
          if (duplicate) {
            return this.replay(duplicate, hash);
          }

          const accounts = await this.lockAccounts(tx, accountIds);
          // READ COMMITTED gives this statement a fresh snapshot after a lock wait.
          const afterLock = await tx.transaction.findUnique({
            where: { idempotencyKey: key },
          });
          if (afterLock) {
            return this.replay(afterLock, hash);
          }

          return writer(tx, accounts);
        },
        {
          isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
          maxWait: 5_000,
          timeout: 10_000,
        },
      );
    } catch (error) {
      if (this.prismaErrorCode(error) === 'P2002') {
        const winner = await this.prisma.transaction.findUnique({
          where: { idempotencyKey: key },
        });
        if (winner) {
          return this.replay(winner, hash);
        }
      }
      throw error;
    }
  }

  private async lockAccounts(
    tx: Prisma.TransactionClient,
    accountIds: number[],
  ): Promise<Map<number, LockedAccount>> {
    const ids = [...new Set(accountIds)].sort((a, b) => a - b);

    // PostgreSQL row locks coordinate withdrawals on both app replicas.
    // Sorted account IDs give transfers a stable lock order.
    for (const id of ids) {
      await tx.$queryRawUnsafe(
        'SELECT id FROM accounts WHERE id = $1 FOR UPDATE',
        id,
      );
    }

    const rows = await tx.account.findMany({
      where: { id: { in: ids } },
      select: { id: true, currency: true },
    });
    if (rows.length !== ids.length) {
      throw new NotFoundException('Account not found');
    }

    return new Map(rows.map((account) => [account.id, account]));
  }

  private async getAvailableBalance(
    tx: Prisma.TransactionClient,
    accountId: number,
  ): Promise<Prisma.Decimal> {
    const completed = await tx.transaction.findMany({
      where: {
        status: PrismaTransactionStatus.COMPLETED,
        OR: [{ accountFromId: accountId }, { accountToId: accountId }],
      },
      select: { amount: true, accountFromId: true, accountToId: true },
    });

    let balance = new Prisma.Decimal(0);
    for (const movement of completed) {
      if (movement.accountToId === accountId) {
        balance = balance.plus(movement.amount);
      }
      if (movement.accountFromId === accountId) {
        balance = balance.minus(movement.amount);
      }
    }

    const holds = await tx.transaction.findMany({
      where: {
        accountFromId: accountId,
        status: PrismaTransactionStatus.HELD,
        children: { none: {} },
      },
      select: { amount: true },
    });

    return holds.reduce(
      (available, hold) => available.minus(hold.amount),
      balance,
    );
  }

  private async getMonthlyStats(
    tx: Prisma.TransactionClient,
    userId: number,
  ): Promise<MonthlyStatType[]> {
    const query = [
      'SELECT',
      "  TO_CHAR(DATE_TRUNC('month', t.created_at AT TIME ZONE 'UTC'), 'YYYY-MM') AS month,",
      '  CASE WHEN destination.user_id = $1 THEN destination.currency ELSE source.currency END::text AS currency,',
      '  COALESCE(SUM(CASE WHEN destination.user_id = $1',
      '    AND source.user_id IS DISTINCT FROM $1 THEN t.amount ELSE 0 END), 0)::text AS income,',
      '  COALESCE(SUM(CASE WHEN source.user_id = $1',
      '    AND destination.user_id IS DISTINCT FROM $1 THEN t.amount ELSE 0 END), 0)::text AS expense,',
      '  COUNT(*)::int AS count',
      'FROM transactions t',
      'LEFT JOIN accounts source ON source.id = t.account_from',
      'LEFT JOIN accounts destination ON destination.id = t.account_to',
      "WHERE t.status = 'COMPLETED'",
      '  AND (source.user_id = $1 OR destination.user_id = $1)',
      '  AND ((destination.user_id = $1 AND source.user_id IS DISTINCT FROM $1)',
      '    OR (source.user_id = $1 AND destination.user_id IS DISTINCT FROM $1))',
      "GROUP BY DATE_TRUNC('month', t.created_at AT TIME ZONE 'UTC'),",
      '  CASE WHEN destination.user_id = $1 THEN destination.currency ELSE source.currency END',
      "ORDER BY DATE_TRUNC('month', t.created_at AT TIME ZONE 'UTC'),",
      '  CASE WHEN destination.user_id = $1 THEN destination.currency ELSE source.currency END',
    ].join('\n');

    const rows = await tx.$queryRawUnsafe<MonthlyStatRow[]>(query, userId);
    return rows.map((row) => ({
      month: row.month,
      currency: row.currency.trim(),
      income: new Prisma.Decimal(row.income).toFixed(2),
      expense: new Prisma.Decimal(row.expense).toFixed(2),
      count: Number(row.count),
    }));
  }

  private parseAmount(input: string): Prisma.Decimal {
    if (
      typeof input !== 'string' ||
      !/^(0|[1-9][0-9]{0,17})(\.[0-9]{1,2})?$/.test(input)
    ) {
      throw new BadRequestException(
        'Amount must be a positive decimal with at most 2 fractional digits',
      );
    }

    const amount = new Prisma.Decimal(input);
    if (!amount.isFinite() || amount.lessThanOrEqualTo(0)) {
      throw new BadRequestException('Amount must be greater than zero');
    }
    return amount.toDecimalPlaces(2);
  }

  private validateIdempotencyKey(input: string): string {
    const key = typeof input === 'string' ? input.trim() : '';
    if (key.length < 8 || key.length > 128) {
      throw new BadRequestException(
        'Idempotency key must contain between 8 and 128 characters',
      );
    }
    return key;
  }

  private requestHash(payload: Record<string, string | number>): string {
    return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  }

  private replay(
    transaction: {
      id: number;
      amount: Prisma.Decimal;
      status: string;
      createdAt: Date;
      requestHash?: string | null;
    },
    expectedHash: string,
  ): TransactionType {
    if (transaction.requestHash !== expectedHash) {
      throw new ConflictException(
        'Idempotency key was already used for a different request',
      );
    }
    return this.toTransactionType(transaction);
  }

  private prismaErrorCode(error: unknown): string | undefined {
    if (typeof error === 'object' && error !== null && 'code' in error) {
      return String((error as { code: unknown }).code);
    }
    return undefined;
  }

  private toTransactionType(transaction: {
    id: number;
    amount: Prisma.Decimal;
    status: string;
    createdAt: Date;
  }): TransactionType {
    return {
      id: transaction.id,
      amount: transaction.amount.toFixed(2),
      status: transaction.status as TransactionStatus,
      createdAt: transaction.createdAt,
    };
  }
}
