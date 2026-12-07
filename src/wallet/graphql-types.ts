import {
  Field,
  GraphQLISODateTime,
  Int,
  ObjectType,
  registerEnumType,
} from '@nestjs/graphql';

export enum TransactionStatus {
  HELD = 'HELD',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
}

registerEnumType(TransactionStatus, { name: 'TransactionStatus' });

@ObjectType()
export class TransactionType {
  @Field(() => Int)
  id!: number;

  @Field(() => String)
  amount!: string;

  @Field(() => GraphQLISODateTime)
  createdAt!: Date;

  @Field(() => TransactionStatus)
  status!: TransactionStatus;
}

@ObjectType()
export class AccountType {
  @Field(() => Int)
  id!: number;

  @Field(() => String)
  currency!: string;

  @Field(() => String)
  balance!: string;

  @Field(() => String)
  available!: string;

  @Field(() => [TransactionType])
  transactions!: TransactionType[];
}

@ObjectType()
export class MonthlyStatType {
  @Field(() => String)
  month!: string;

  // Stats are split by currency; values from different currencies must never
  // be added together without a specified FX conversion policy.
  @Field(() => String)
  currency!: string;

  @Field(() => String)
  income!: string;

  @Field(() => String)
  expense!: string;

  @Field(() => Int)
  count!: number;
}

@ObjectType()
export class UserType {
  @Field(() => String)
  name!: string;

  @Field(() => [AccountType])
  accounts!: AccountType[];

  @Field(() => [MonthlyStatType])
  monthlyStats!: MonthlyStatType[];
}
