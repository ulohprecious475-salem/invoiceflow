import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';

import {
  Prisma,
  IdempotencyScope,
  AccountType,
  LedgerTxType,
} from '@prisma/client';

import { randomUUID } from 'crypto';

import { PrismaService } from '../prisma/prisma.service';
import { NrsService } from '../tax/nrs.service';
import { IdempotencyService } from '../idempotency/idempotency.service';
import { LedgerService } from '../ledger/ledger.service';

import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { ListInvoicesDto } from './dto/list-invoices.dto';

import { serializeBigInts } from '../common/utils/serialize-bigints';

@Injectable()
export class InvoicesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly nrsService: NrsService,
    private readonly idempotencyService: IdempotencyService,
    private readonly ledgerService: LedgerService,
  ) {}

  // ==========================================
  // CREATE INVOICE
  // ==========================================

  async create(dto: CreateInvoiceDto, idempotencyKey: string, businessId: string) {
    const business = await this.prisma.business.findUnique({
      where: { id: businessId },
    });

    if (!business) {
      throw new NotFoundException('Business not found');
    }

    if (!dto.lineItems || dto.lineItems.length === 0) {
      throw new BadRequestException(
        'An invoice must contain at least one line item',
      );
    }

    const currency = dto.currency ?? business.defaultCurrency;

    const requestHash =
      this.idempotencyService.createRequestHash(dto);

    const idempotency = await this.idempotencyService.claim(
      businessId,
      IdempotencyScope.INVOICE_CREATE,
      idempotencyKey,
      requestHash,
    );

    if (!idempotency.isNew) {
      return idempotency.response;
    }

    try {
      // Calculate each line item's subtotal and tax.
      const lineItems = dto.lineItems.map((item) => {
        const unitPrice = BigInt(item.unitPrice) * 100n;
        const lineTotal = unitPrice * BigInt(item.quantity);

        const taxRate = item.taxRate ?? 7.5;
        const taxRateBasisPoints = BigInt(
          Math.round(taxRate * 100),
        );

        const taxAmount =
          (lineTotal * taxRateBasisPoints + 5000n) / 10000n;

        return {
          description: item.description,
          quantity: item.quantity,
          unitPrice,
          lineTotal,
          taxRate: new Prisma.Decimal(taxRate),
          taxAmount,
        };
      });

      const subtotal = lineItems.reduce(
        (total, item) => total + item.lineTotal,
        0n,
      );

      const taxTotal = lineItems.reduce(
        (total, item) => total + item.taxAmount,
        0n,
      );

      const totalAmount = subtotal + taxTotal;

      // Group tax records by tax rate.
      const taxGroups = new Map<
        number,
        { taxableBase: bigint; amount: bigint }
      >();

      for (const item of lineItems) {
        const rate = Number(item.taxRate.toString());

        const existing = taxGroups.get(rate) ?? {
          taxableBase: 0n,
          amount: 0n,
        };

        existing.taxableBase += item.lineTotal;
        existing.amount += item.taxAmount;

        taxGroups.set(rate, existing);
      }

      // First save the invoice as DRAFT.
      const invoice = await this.prisma.$transaction(async (tx) => {
        return tx.invoice.create({
          data: {
            businessId: dto.businessId,
            invoiceNumber: dto.invoiceNumber,
            currency,
            subtotal,
            taxTotal,
            totalAmount,
            dueDate: dto.dueDate ? new Date(dto.dueDate) : null,

            lineItems: {
              create: lineItems.map((item) => ({
                description: item.description,
                quantity: item.quantity,
                unitPrice: item.unitPrice,
                lineTotal: item.lineTotal,
                taxRate: item.taxRate,
              })),
            },

            taxRecords: {
              create: Array.from(taxGroups.entries()).map(
                ([rate, values]) => ({
                  type: 'VAT',
                  rate: new Prisma.Decimal(rate),
                  taxableBase: values.taxableBase,
                  amount: values.amount,
                }),
              ),
            },

            statusHistory: {
              create: {
                fromStatus: null,
                toStatus: 'DRAFT',
                reason: 'Invoice created',
              },
            },
          },

          include: {
            lineItems: true,
            taxRecords: true,
          },
        });
      });

      // Register the invoice with the simulated NRS.
      const registration =
        await this.nrsService.registerInvoice(invoice.id);

      // Only issue the invoice after successful registration.
      const issuedInvoice = await this.prisma.$transaction(
        async (tx) => {
          const updatedInvoice = await tx.invoice.update({
            where: { id: invoice.id },
            data: {
              status: 'ISSUED',
              nrsReference: registration.reference,
              issuedAt: registration.registeredAt,
            },
            include: {
              lineItems: true,
              taxRecords: true,
            },
          });

          await tx.invoiceStatusHistory.create({
            data: {
              invoiceId: invoice.id,
              fromStatus: 'DRAFT',
              toStatus: 'ISSUED',
              reason: 'Successfully registered with NRS',
            },
          });

          // Find or create the accounting accounts.
          const receivablesAccount =
            await this.getOrCreateSystemAccount(
              tx,
              AccountType.ACCOUNTS_RECEIVABLE,
              'Accounts Receivable',
              currency,
            );

          const revenueAccount =
            await this.getOrCreateSystemAccount(
              tx,
              AccountType.SYSTEM_REVENUE,
              'Sales Revenue',
              currency,
            );

          const entries = [
            {
              accountId: receivablesAccount.id,
              amount: totalAmount,
              currency,
            },
            {
              accountId: revenueAccount.id,
              amount: -subtotal,
              currency,
            },
          ];

          // Record tax payable separately when tax applies.
          if (taxTotal > 0n) {
            const taxAccount =
              await this.getOrCreateSystemAccount(
                tx,
                AccountType.SYSTEM_TAX_PAYABLE,
                'Tax Payable',
                currency,
              );

            entries.push({
              accountId: taxAccount.id,
              amount: -taxTotal,
              currency,
            });
          }

          // Record the balanced invoice issuance transaction.
          await this.ledgerService.createTransactionInTransaction(
            tx,
            {
              reference: `INV-ISSUE-${randomUUID()}`,
              type: LedgerTxType.INVOICE_ISSUED,
              description: `Invoice ${invoice.invoiceNumber} issued`,
              invoiceId: invoice.id,
              entries,
            },
          );

          return updatedInvoice;
        },
      );

      const response = serializeBigInts({
        message: 'Invoice created and registered successfully',
        nrs_reference: registration.reference,
        data: issuedInvoice,
      });

      await this.idempotencyService.complete(
        idempotency.record.id,
        response,
      );

      return response;
    } catch (error) {
      try {
        await this.idempotencyService.fail(idempotency.record.id);
      } catch (failureError) {
        console.error(
          'Could not update idempotency record:',
          failureError,
        );
      }

      throw error;
    }
  }

  // ==========================================
  // FIND OR CREATE SYSTEM ACCOUNT
  // ==========================================

  private async getOrCreateSystemAccount(
    tx: Prisma.TransactionClient,
    type: AccountType,
    name: string,
    currency: string,
  ) {
    const existing = await tx.account.findFirst({
      where: {
        type,
        currency,
        isActive: true,
      },
    });

    if (existing) {
      return existing;
    }

    return tx.account.create({
      data: {
        name,
        type,
        currency,
        balance: 0n,
        isActive: true,
      },
    });
  }

  // ==========================================
  // GET ONE INVOICE
  // ==========================================

  async findOne(id: string, businessId: string) {
    const invoice = await this.prisma.invoice.findUnique({
      where: { id },

      include: {
        business: { select: { id: true, name: true } },
        lineItems: true,
        taxRecords: true,

        // Ledger entries created when the invoice was issued.
        ledgerTransactions: {
          include: {
            entries: {
              include: {
                account: true,
              },
            },
          },
        },

        payments: {
          include: {
            payerAccount: true,
            recipientAccount: true,
            fxQuote: true,

            ledgerTransactions: {
              include: {
                entries: {
                  include: {
                    account: true,
                  },
                },
              },
            },
          },
        },

        statusHistory: {
          orderBy: {
            createdAt: 'asc',
          },
        },
      },
    });

    if (!invoice || invoice.businessId !== businessId) {
     throw new NotFoundException('Invoice not found');
    }

    return serializeBigInts(invoice);
  }

  // ==========================================
  // GET ALL INVOICES
  // WITH PAGINATION AND FILTERING
  // ==========================================

  async findAll(query: ListInvoicesDto, businessId: string) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;

    const skip = (page - 1) * limit;

    const where: Prisma.InvoiceWhereInput = { businessId };

    if (query.status) {
      where.status = query.status;
    }

    if (query.startDate || query.endDate) {
      where.createdAt = {};

      if (query.startDate) {
        where.createdAt.gte = new Date(query.startDate);
      }

      if (query.endDate) {
        const endDate = new Date(query.endDate);
        endDate.setUTCHours(23, 59, 59, 999);
        where.createdAt.lte = endDate;
      }
    }

    const [invoices, total] = await this.prisma.$transaction([
      this.prisma.invoice.findMany({
        where,
        skip,
        take: limit,

        orderBy: {
          createdAt: 'desc',
        },

        include: {
          business: { select: { id: true, name: true } },
          lineItems: true,
          taxRecords: true,

          statusHistory: {
            orderBy: {
              createdAt: 'asc',
            },
          },
        },
      }),

      this.prisma.invoice.count({ where }),
    ]);

    return {
      data: serializeBigInts(invoices),

      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
        hasNextPage: page * limit < total,
        hasPreviousPage: page > 1,
      },
    };
  }
}