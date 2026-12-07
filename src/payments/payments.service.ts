import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  AccountType,
  FxQuoteStatus,
  IdempotencyScope,
  InvoiceStatus,
  LedgerTxType,
  PaymentStatus,
  Prisma,
} from '@prisma/client';

import { randomUUID } from 'crypto';

import { PrismaService } from '../prisma/prisma.service';
import { LedgerService } from '../ledger/ledger.service';
import { IdempotencyService } from '../idempotency/idempotency.service';

import { CreatePaymentDto } from './dto/create-payment.dto';

import { serializeBigInts } from '../common/utils/serialize-bigints';

@Injectable()
export class PaymentsService {

    // GET /payments?invoiceId=
  async findAll(invoiceId: string | undefined, businessId: string) {
    const payments = await this.prisma.payment.findMany({
      where: {
        invoice: { businessId },
        ...(invoiceId ? { invoiceId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });

    return payments.map((payment) => serializeBigInts(payment));
  }

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledgerService: LedgerService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  async create(dto: CreatePaymentDto, idempotencyKey: string, businessId: string) {
    if (!idempotencyKey || idempotencyKey.trim() === '') {
      throw new BadRequestException('Idempotency-Key header is required');
    }

    let amount: bigint;

    try {
      amount = BigInt(dto.amountKobo);
    } catch {
      throw new BadRequestException(
        'Payment amount must be a valid integer in kobo',
      );
    }

    if (amount <= 0n) {
      throw new BadRequestException(
        'Payment amount must be greater than zero',
      );
    }

    const invoice = await this.prisma.invoice.findUnique({
      where: { id: dto.invoiceId },
    });

    if (!invoice || invoice.businessId !== businessId) {
      throw new NotFoundException('Invoice not found');
    }

    // Check idempotency before checking the invoice balance.
    const requestHash =
      this.idempotencyService.createRequestHash(dto);

    const claim = await this.idempotencyService.claim(
      invoice.businessId,
      IdempotencyScope.PAYMENT_CREATE,
      idempotencyKey,
      requestHash,
    );

    // Return the original response for an already completed request.
    if (!claim.isNew) {
      return serializeBigInts(claim.response);
    }

    try {
      if (
        invoice.status === InvoiceStatus.DRAFT ||
        invoice.status === InvoiceStatus.CANCELLED
      ) {
        throw new BadRequestException(
          'This invoice is not available for payment',
        );
      }

      const invoiceWithPayments =
        await this.prisma.invoice.findUnique({
          where: { id: invoice.id },
          include: { payments: true },
        });

      if (!invoiceWithPayments) {
        throw new NotFoundException('Invoice not found');
      }

      const reservedPayments = invoiceWithPayments.payments
        .filter(
          (payment) =>
            payment.status === PaymentStatus.COMPLETED ||
            payment.status === PaymentStatus.PROCESSING ||
            payment.status === PaymentStatus.INITIATED,
        )
        .reduce((total, payment) => total + payment.amount, 0n);

      const outstandingAmount =
        invoiceWithPayments.totalAmount - reservedPayments;

      if (
        amount > outstandingAmount ||
        outstandingAmount <= 0n
      ) {
        throw new BadRequestException(
          'Payment amount exceeds the outstanding invoice balance',
        );
      }

      const payer = await this.prisma.account.findUnique({
        where: { id: dto.payerAccountId },
      });

      if (!payer || !payer.isActive) {
        throw new NotFoundException(
          'Payer account not found or inactive',
        );
      }

      if (payer.type !== AccountType.CUSTOMER_WALLET) {
        throw new BadRequestException(
          'Payer must be a customer wallet',
        );
      }

      if (payer.businessId !== businessId) {
        throw new BadRequestException(
          'Payer wallet does not belong to your business',
        );
      }

      if (payer.currency !== invoice.currency) {
        throw new BadRequestException(
          'Payer wallet currency must match invoice currency',
        );
      }

      const recipient = await this.prisma.account.findUnique({
        where: { id: dto.recipientAccountId },
      });

      if (!recipient || !recipient.isActive) {
        throw new NotFoundException(
          'Recipient account not found or inactive',
        );
      }

      if (recipient.type !== AccountType.BUSINESS_WALLET) {
        throw new BadRequestException(
          'Recipient must be a business wallet',
        );
      }

      if (recipient.currency !== invoice.currency) {
        throw new BadRequestException(
          'Recipient currency must match invoice currency',
        );
      }

      if (recipient.businessId !== invoice.businessId) {
        throw new BadRequestException(
          'Recipient wallet does not belong to the invoice business',
        );
      }

      const clearingAccount =
        await this.prisma.account.findFirst({
          where: {
            type: AccountType.SYSTEM_CLEARING,
            currency: payer.currency,
            isActive: true,
          },
        });

      if (!clearingAccount) {
        throw new NotFoundException(
          'System clearing account not found',
        );
      }

      const maxAttempts = 3;
      let response: any;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
          response = await this.prisma.$transaction(
            async (tx) => {
              const currentInvoice =
                await tx.invoice.findUnique({
                  where: { id: invoice.id },
                  include: { payments: true },
                });

              if (
                !currentInvoice ||
                currentInvoice.status === InvoiceStatus.DRAFT ||
                currentInvoice.status === InvoiceStatus.CANCELLED
              ) {
                throw new BadRequestException(
                  'Invoice is no longer available for payment',
                );
              }

              const currentReservedAmount =
                currentInvoice.payments
                  .filter(
                    (payment) =>
                      payment.status === PaymentStatus.COMPLETED ||
                      payment.status === PaymentStatus.PROCESSING ||
                      payment.status === PaymentStatus.INITIATED,
                  )
                  .reduce(
                    (total, payment) => total + payment.amount,
                    0n,
                  );

              const currentOutstanding =
                currentInvoice.totalAmount - currentReservedAmount;

              if (
                amount > currentOutstanding ||
                currentOutstanding <= 0n
              ) {
                throw new ConflictException(
                  'Invoice balance has changed. The requested payment exceeds the remaining balance.',
                );
              }

              const fxQuote = await tx.fxQuote.create({
                data: {
                  baseCurrency: payer.currency,
                  quoteCurrency: recipient.currency,
                  rate: new Prisma.Decimal(1),
                  status: FxQuoteStatus.LOCKED,
                  provider: 'SIMULATED_FX_PROVIDER',
                  expiresAt: new Date(Date.now() + 5 * 60 * 1000),
                  lockedAt: new Date(),
                },
              });

              const providerReference = `SIM-${randomUUID()}`;

              const payment = await tx.payment.create({
                data: {
                  invoiceId: currentInvoice.id,
                  payerAccountId: payer.id,
                  recipientAccountId: recipient.id,
                  amount,
                  currency: currentInvoice.currency,
                  sourceAmount: amount,
                  sourceCurrency: payer.currency,
                  fxQuoteId: fxQuote.id,
                  status: PaymentStatus.PROCESSING,
                  providerReference,
                },
              });

              await this.ledgerService.createTransactionInTransaction(
                tx,
                {
                  reference: `PAYMENT-DEBIT-${payment.id}`,
                  type: LedgerTxType.PAYMENT_DEBIT,
                  description: `Payment initiated for invoice ${currentInvoice.invoiceNumber}`,
                  paymentId: payment.id,
                  entries: [
                    {
                      accountId: payer.id,
                      amount,
                      currency: payer.currency,
                    },
                    {
                      accountId: clearingAccount.id,
                      amount: -amount,
                      currency: payer.currency,
                    },
                  ],
                },
              );

              await tx.fxQuote.update({
                where: { id: fxQuote.id },
                data: { status: FxQuoteStatus.USED },
              });

              const paymentResponse = {
                message:
                  'Payment submitted successfully to simulated provider',
                paymentId: payment.id,
                invoiceId: currentInvoice.id,
                amountKobo: amount.toString(),
                currency: currentInvoice.currency,
                status: PaymentStatus.PROCESSING,
                providerReference: payment.providerReference,
                fxQuote: {
                  id: fxQuote.id,
                  rate: fxQuote.rate.toString(),
                  status: FxQuoteStatus.USED,
                },
              };

              // Save the response atomically with the payment.
              await tx.idempotencyKey.update({
                where: { id: claim.record.id },
                data: {
                  status: 'COMPLETED',
                  response: paymentResponse,
                  resourceId: payment.id,
                },
              });

              return paymentResponse;
            },
            {
              isolationLevel:
                Prisma.TransactionIsolationLevel.Serializable,
            },
          );

          // Transaction committed successfully.
          break;
        } catch (error) {
          const isSerializationConflict =
            error instanceof Prisma.PrismaClientKnownRequestError &&
            error.code === 'P2034';

          if (!isSerializationConflict) {
            throw error;
          }

          if (attempt === maxAttempts) {
            throw new ConflictException(
              'Payment could not be completed because of concurrent account activity. Please retry with a new request.',
            );
          }

          // Brief delay before starting a fresh transaction.
          await new Promise((resolve) =>
            setTimeout(resolve, attempt * 100),
          );
        }
      }

      return serializeBigInts(response);
    } catch (error) {
      try {
        await this.idempotencyService.fail(claim.record.id);
      } catch {
        // Preserve the original payment error.
      }

      throw error;
    }
  }
}