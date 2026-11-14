import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  AccountType,
  LedgerTxType,
  Prisma,
} from '@prisma/client';

import { PrismaService } from '../prisma/prisma.service';
import { serializeBigInts } from '../common/utils/serialize-bigints';

interface LedgerEntryInput {
  accountId: string;
  amount: bigint;
  currency: string;
}

interface CreateLedgerTransactionInput {
  reference: string;
  type: LedgerTxType;
  description?: string;
  paymentId?: string;
  invoiceId?: string;
  entries: LedgerEntryInput[];
}

@Injectable()
export class LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async createTransaction(input: CreateLedgerTransactionInput) {
    return this.prisma.$transaction((tx) =>
      this.createTransactionInTransaction(tx, input),
    );
  }

  async createTransactionInTransaction(
    tx: Prisma.TransactionClient,
    input: CreateLedgerTransactionInput,
  ) {
    if (input.entries.length < 2) {
      throw new BadRequestException(
        'A ledger transaction must contain at least two entries',
      );
    }

    const currencyTotals = new Map<string, bigint>();

    for (const entry of input.entries) {
      if (entry.amount === 0n) {
        throw new BadRequestException(
          'Ledger entries cannot have a zero amount',
        );
      }

      const currentTotal = currencyTotals.get(entry.currency) ?? 0n;

      currencyTotals.set(
        entry.currency,
        currentTotal + entry.amount,
      );
    }

    for (const [currency, total] of currencyTotals) {
      if (total !== 0n) {
        throw new BadRequestException(
          `Ledger entries for ${currency} must balance to zero`,
        );
      }
    }

    const accountIds = [
      ...new Set(input.entries.map((entry) => entry.accountId)),
    ];

    const accounts = await tx.account.findMany({
      where: {
        id: { in: accountIds },
        isActive: true,
      },
    });

    if (accounts.length !== accountIds.length) {
      throw new NotFoundException(
        'One or more ledger accounts were not found or are inactive',
      );
    }

    const accountMap = new Map(
      accounts.map((account) => [account.id, account]),
    );

    for (const entry of input.entries) {
      const account = accountMap.get(entry.accountId);

      if (!account) {
        throw new NotFoundException('Ledger account not found');
      }

      if (account.currency !== entry.currency) {
        throw new BadRequestException(
          `Currency mismatch for account ${account.id}`,
        );
      }
    }

    for (const entry of input.entries) {
      const account = accountMap.get(entry.accountId)!;

      if (entry.amount > 0n) {
        // Positive amount represents a debit.
        // System accounting accounts may carry debit balances.
        const allowsNegativeBalance =
          account.type === AccountType.SYSTEM_CLEARING ||
          account.type === AccountType.ACCOUNTS_RECEIVABLE;

        if (allowsNegativeBalance) {
          await tx.account.update({
            where: { id: account.id },
            data: {
              balance: { decrement: entry.amount },
            },
          });
        } else {
          const result = await tx.account.updateMany({
            where: {
              id: account.id,
              isActive: true,
              balance: { gte: entry.amount },
            },
            data: {
              balance: { decrement: entry.amount },
            },
          });

          if (result.count !== 1) {
            throw new BadRequestException(
              `Insufficient balance in account ${account.id}`,
            );
          }
        }
      } else {
        // Negative amount represents a credit.
        await tx.account.update({
          where: { id: account.id },
          data: {
            balance: { decrement: entry.amount },
          },
        });
      }
    }

    const transaction = await tx.ledgerTransaction.create({
      data: {
        reference: input.reference,
        type: input.type,
        description: input.description,
        paymentId: input.paymentId,
        invoiceId: input.invoiceId,
        entries: {
          create: input.entries.map((entry) => ({
            accountId: entry.accountId,
            amount: entry.amount,
            currency: entry.currency,
          })),
        },
      },
      include: {
        entries: true,
      },
    });

    return serializeBigInts(transaction);
  }
}