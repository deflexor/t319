import { Args, Int, Mutation, Query, Resolver } from '@nestjs/graphql';
import { TransactionType, UserType } from './graphql-types.js';
import { WalletService } from './wallet.service.js';

@Resolver()
export class WalletResolver {
  constructor(private readonly walletService: WalletService) {}

  @Query(() => UserType, { name: 'user' })
  user(@Args('name', { type: () => String }) name: string): Promise<UserType> {
    return this.walletService.getUser(name);
  }

  @Mutation(() => TransactionType)
  deposit(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => String }) amount: string,
    @Args('idempotencyKey', { type: () => String }) idempotencyKey: string,
  ): Promise<TransactionType> {
    return this.walletService.deposit(accountId, amount, idempotencyKey);
  }

  @Mutation(() => TransactionType)
  withdraw(
    @Args('accountId', { type: () => Int }) accountId: number,
    @Args('amount', { type: () => String }) amount: string,
    @Args('idempotencyKey', { type: () => String }) idempotencyKey: string,
  ): Promise<TransactionType> {
    return this.walletService.withdraw(accountId, amount, idempotencyKey);
  }

  @Mutation(() => TransactionType)
  transfer(
    @Args('fromAccountId', { type: () => Int }) fromAccountId: number,
    @Args('toAccountId', { type: () => Int }) toAccountId: number,
    @Args('amount', { type: () => String }) amount: string,
    @Args('idempotencyKey', { type: () => String }) idempotencyKey: string,
  ): Promise<TransactionType> {
    return this.walletService.transfer(
      fromAccountId,
      toAccountId,
      amount,
      idempotencyKey,
    );
  }
}
