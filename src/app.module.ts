import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { HealthController } from './health.controller.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { WalletResolver } from './wallet/wallet.resolver.js';
import { WalletService } from './wallet/wallet.service.js';

@Module({
  imports: [
    GraphQLModule.forRoot<ApolloDriverConfig>({
      driver: ApolloDriver,
      autoSchemaFile: true,
      sortSchema: true,
      playground: false,
      introspection: process.env.NODE_ENV !== 'production',
    }),
    PrismaModule,
  ],
  controllers: [HealthController],
  providers: [WalletResolver, WalletService],
})
export class AppModule {}
