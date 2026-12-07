import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';

import {
  AccountType,
  LedgerTxType,
  Prisma,
} from '@prisma/client';

import { randomUUID } from 'crypto';

import { PrismaService } from '../prisma/prisma.service';
import { LedgerService } from '../ledger/ledger.service';
import { serializeBigInts } from '../common/utils/serialize-bigints';

interface CreateAccountInput {
  businessId?: string;
  name: string;
  type: AccountType;
  currency?: string;
}

@Injectable()
export class AccountsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledgerService: LedgerService,
  ) {}

  // POST /accounts
  async create(input: CreateAccountInput) {
    const currency = input.currency ?? 'NGN';

    if (currency !== 'NGN') {
      throw new BadRequestException(
        'Only NGN accounts are currently supported',
      );
    }

    if (input.businessId) {
      const business = await this.prisma.business.findUnique({
        where: { id: input.businessId },
      });

      if (!business) {
        throw new NotFoundException('Business not found');
      }
    }

    try {
      const account = await this.prisma.account.create({
        data: {
          businessId: input.businessId,
          name: input.name,
          type: input.type,
          currency,
          balance: 0n,
        },
      });

      return serializeBigInts(account);
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw new ConflictException(
          'The supplied business reference is invalid',
        );
      }

      throw error;
    }
  }

  // GET /accounts (always scoped to the logged-in user's business)
  async findAll(businessId: string) {
    const accounts = await this.prisma.account.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return accounts.map((account) => serializeBigInts(account));
  }

  // GET /accounts/:id
  async findOne(id: string, businessId: string) {
    const account = await this.prisma.account.findUnique({
      where: { id },
      include: {
        ledgerEntries: {
          orderBy: { createdAt: 'desc' },
          take: 20,
        },
      },
    });

    if (!account || account.businessId !== businessId) {
      throw new NotFoundException('Account not found');
    }

    return serializeBigInts(account);
  }

  // POST /accounts/:id/fund
  async fund(id: string, amountKobo: string, businessId: string) {
    const amount = BigInt(amountKobo);

    if (amount <= 0n) {
      throw new BadRequestException(
        'Funding amount must be greater than zero',
      );
    }

    // Find the customer wallet.
    const customerAccount = await this.prisma.account.findUnique({
      where: { id },
    });

    if (!customerAccount || customerAccount.businessId !== businessId) {
      throw new NotFoundException('Customer account not found');
    }

    if (!customerAccount.isActive) {
      throw new BadRequestException(
        'Cannot fund an inactive account',
      );
    }

    if (customerAccount.type !== AccountType.CUSTOMER_WALLET) {
      throw new BadRequestException(
        'Only customer wallets can be funded through this endpoint',
      );
    }

    if (customerAccount.currency !== 'NGN') {
      throw new BadRequestException(
        'Only NGN wallets are currently supported',
      );
    }

    // Find the system clearing account.
    const clearingAccount = await this.prisma.account.findFirst({
      where: {
        type: AccountType.SYSTEM_CLEARING,
        currency: customerAccount.currency,
        isActive: true,
      },
    });

    if (!clearingAccount) {
      throw new NotFoundException(
        'Active system clearing account not found',
      );
    }

    // Record the funding through a balanced ledger transaction.
    const transaction = await this.ledgerService.createTransaction({
      reference: `FUND-${randomUUID()}`,
      type: LedgerTxType.FUNDING,
      description: `Simulated wallet funding for ${customerAccount.name}`,

      entries: [
        {
          // Debit clearing account.
          // Positive amount reduces its balance.
          accountId: clearingAccount.id,
          amount,
          currency: customerAccount.currency,
        },
        {
          // Credit customer wallet.
          // Negative amount increases its balance.
          accountId: customerAccount.id,
          amount: -amount,
          currency: customerAccount.currency,
        },
      ],
    });

    // Retrieve the updated customer account.
    const updatedAccount = await this.prisma.account.findUnique({
      where: { id },
    });

    if (!updatedAccount) {
      throw new NotFoundException('Updated account not found');
    }

    return {
      message: 'Wallet funded successfully',
      fundingType: 'SIMULATED',
      amountKobo: amount.toString(),
      account: serializeBigInts(updatedAccount),
      ledgerTransaction: transaction,
    };
  }
}