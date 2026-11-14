import {
  Injectable,
  BadRequestException,
  UnauthorizedException,
  ConflictException,
} from '@nestjs/common';

import {
  AccountType,
  InvoiceStatus,
  LedgerTxType,
  PaymentStatus,
  Prisma,
  WebhookOutcome,
} from '@prisma/client';

import {
  createHash,
  createHmac,
  timingSafeEqual,
} from 'crypto';

import { PrismaService } from '../prisma/prisma.service';
import { LedgerService } from '../ledger/ledger.service';

interface ProviderWebhookPayload {
  eventId: string;
  type: string;
  reference: string;
  amountKobo?: string;
  currency?: string;
}

@Injectable()
export class WebhooksService {
  private readonly staleEventMinutes = 5;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ledgerService: LedgerService,
  ) {}

  private verifySignature(
    rawBody: Buffer,
    signature?: string,
  ): boolean {
    const secret = process.env.WEBHOOK_SECRET;

    if (!secret || !signature) {
      return false;
    }

    const suppliedHex = signature.replace(/^sha256=/, '');

    if (!/^[a-fA-F0-9]{64}$/.test(suppliedHex)) {
      return false;
    }

    const expected = createHmac('sha256', secret)
      .update(rawBody)
      .digest();

    const supplied = Buffer.from(suppliedHex, 'hex');

    return timingSafeEqual(expected, supplied);
  }

  async handleWebhook(
    rawBody: Buffer | undefined,
    payload: ProviderWebhookPayload,
    signature?: string,
  ) {
    if (!rawBody) {
      throw new BadRequestException(
        'Raw webhook body is missing',
      );
    }

    if (
      !payload ||
      typeof payload.eventId !== 'string' ||
      !payload.eventId.trim() ||
      typeof payload.type !== 'string' ||
      !payload.type.trim() ||
      typeof payload.reference !== 'string' ||
      !payload.reference.trim()
    ) {
      throw new BadRequestException(
        'Invalid webhook payload: eventId, type and reference are required',
      );
    }

    // Authenticate the provider before persisting or claiming an event.
    if (!this.verifySignature(rawBody, signature)) {
      throw new UnauthorizedException(
        'Invalid webhook signature',
      );
    }

    const eventId = payload.eventId.trim();

    const normalizedPayload: ProviderWebhookPayload = {
      ...payload,
      eventId,
    };

    const bodyHash = createHash('sha256')
      .update(rawBody)
      .digest('hex');

    // Only authenticated events are persisted.
    const result = await this.createOrFindEvent(
      normalizedPayload,
      signature,
      rawBody,
      bodyHash,
    );

    let event = result.event;

    if (
      event.outcome === WebhookOutcome.PROCESSED ||
      event.outcome === WebhookOutcome.IGNORED
    ) {
      return {
        received: true,
        duplicate: true,
        message: 'Webhook event already handled',
      };
    }

    if (!result.isNew) {
      if (event.outcome === WebhookOutcome.FAILED) {
        const claimed = await this.prisma.webhookEvent.updateMany({
          where: {
            id: event.id,
            outcome: WebhookOutcome.FAILED,
            bodyHash,
          },
          data: {
            outcome: WebhookOutcome.RECEIVED,
            attempts: { increment: 1 },
            lastError: null,
            signature: signature || null,
            receivedAt: new Date(),
          },
        });

        if (claimed.count !== 1) {
          return {
            received: true,
            duplicate: true,
            message: 'Webhook is already being processed',
          };
        }

        event = await this.prisma.webhookEvent.findUniqueOrThrow({
          where: { id: event.id },
        });
      } else if (event.outcome === WebhookOutcome.RECEIVED) {
        const cutoff = new Date(
          Date.now() - this.staleEventMinutes * 60 * 1000,
        );

        const claimed = await this.prisma.webhookEvent.updateMany({
          where: {
            id: event.id,
            outcome: WebhookOutcome.RECEIVED,
            bodyHash,
            receivedAt: { lt: cutoff },
          },
          data: {
            attempts: { increment: 1 },
            receivedAt: new Date(),
            signature: signature || null,
          },
        });

        if (claimed.count !== 1) {
          return {
            received: true,
            duplicate: true,
            message: 'Webhook is already being processed',
          };
        }

        event = await this.prisma.webhookEvent.findUniqueOrThrow({
          where: { id: event.id },
        });
      }
    }

    try {
      const processingResult = await this.processEvent(
        normalizedPayload,
      );

      await this.prisma.webhookEvent.update({
        where: { id: event.id },
        data: {
          outcome: processingResult.ignored
            ? WebhookOutcome.IGNORED
            : WebhookOutcome.PROCESSED,
          processedAt: new Date(),
          lastError: null,
        },
      });

      return {
        received: true,
        ...processingResult,
      };
    } catch (error) {
      await this.prisma.webhookEvent.update({
        where: { id: event.id },
        data: {
          outcome: WebhookOutcome.FAILED,
          lastError:
            error instanceof Error
              ? error.message
              : 'Unknown processing error',
        },
      });

      throw error;
    }
  }

  private async createOrFindEvent(
    payload: ProviderWebhookPayload,
    signature: string | undefined,
    rawBody: Buffer,
    bodyHash: string,
  ): Promise<{
    event: Prisma.WebhookEventGetPayload<object>;
    isNew: boolean;
  }> {
    try {
      const created = await this.prisma.webhookEvent.create({
        data: {
          provider: 'SIMULATED_PROVIDER',
          providerEventId: payload.eventId,
          reference: payload.reference,
          signature: signature || null,
          rawBody: rawBody.toString('utf8'),
          bodyHash,
          outcome: WebhookOutcome.RECEIVED,
          attempts: 1,
        },
      });

      return {
        event: created,
        isNew: true,
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const existing = await this.prisma.webhookEvent.findUnique({
          where: {
            providerEventId: payload.eventId,
          },
        });

        if (existing) {
          if (existing.bodyHash !== bodyHash) {
            throw new ConflictException(
              'Provider event ID was reused with a different payload',
            );
          }

          return {
            event: existing,
            isNew: false,
          };
        }
      }

      throw error;
    }
  }

  private async processEvent(
    payload: ProviderWebhookPayload,
  ) {
    const payment = await this.prisma.payment.findUnique({
      where: {
        providerReference: payload.reference,
      },
    });

    if (!payment) {
      return {
        ignored: true,
        message: 'Unknown payment reference acknowledged',
      };
    }

    if (
      typeof payload.amountKobo !== 'string' ||
      !/^[1-9]\d*$/.test(payload.amountKobo)
    ) {
      throw new BadRequestException(
        'Webhook amountKobo must be a positive integer string',
      );
    }

    if (BigInt(payload.amountKobo) !== payment.amount) {
      throw new BadRequestException(
        'Webhook amount does not match the payment amount',
      );
    }

    if (
      typeof payload.currency !== 'string' ||
      payload.currency !== payment.currency
    ) {
      throw new BadRequestException(
        'Webhook currency does not match the payment currency',
      );
    }

    const isSuccessful =
      payload.type === 'payment.completed';

    const isFailed =
      payload.type === 'payment.failed';

    if (!isSuccessful && !isFailed) {
      return {
        ignored: true,
        message: 'Unsupported provider event acknowledged',
      };
    }

    return this.prisma.$transaction(
      async (tx) => {
        const locked = await tx.$queryRaw<
          { id: string; status: PaymentStatus }[]
        >`
          SELECT id, status
          FROM "Payment"
          WHERE id = ${payment.id}
          FOR UPDATE
        `;

        const current = locked[0];

        if (
          !current ||
          current.status !== PaymentStatus.PROCESSING
        ) {
          return {
            ignored: true,
            message: 'Payment has already been processed',
          };
        }

        const clearingAccount = await tx.account.findFirst({
          where: {
            type: AccountType.SYSTEM_CLEARING,
            currency: payment.currency,
            isActive: true,
          },
        });

        if (!clearingAccount) {
          throw new Error(
            'System clearing account not found',
          );
        }

        if (isSuccessful) {
          await this.ledgerService.createTransactionInTransaction(
            tx,
            {
              reference: `PAYMENT-SETTLEMENT-${payment.id}`,
              type: LedgerTxType.PAYMENT_SETTLEMENT,
              description: `Settlement for payment ${payment.id}`,
              paymentId: payment.id,
              entries: [
                {
                  accountId: clearingAccount.id,
                  amount: payment.amount,
                  currency: payment.currency,
                },
                {
                  accountId: payment.recipientAccountId,
                  amount: -payment.amount,
                  currency: payment.currency,
                },
              ],
            },
          );

          await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: PaymentStatus.COMPLETED,
            },
          });
        }

        if (isFailed) {
          await this.ledgerService.createTransactionInTransaction(
            tx,
            {
              reference: `PAYMENT-REVERSAL-${payment.id}`,
              type: LedgerTxType.PAYMENT_REVERSAL,
              description: `Reversal for payment ${payment.id}`,
              paymentId: payment.id,
              entries: [
                {
                  accountId: clearingAccount.id,
                  amount: payment.amount,
                  currency: payment.currency,
                },
                {
                  accountId: payment.payerAccountId,
                  amount: -payment.amount,
                  currency: payment.currency,
                },
              ],
            },
          );

          await tx.payment.update({
            where: { id: payment.id },
            data: {
              status: PaymentStatus.FAILED,
            },
          });
        }

        const completed = await tx.payment.aggregate({
          where: {
            invoiceId: payment.invoiceId,
            status: PaymentStatus.COMPLETED,
          },
          _sum: {
            amount: true,
          },
        });

        const totalPaid = completed._sum.amount ?? 0n;

        const invoice = await tx.invoice.findUniqueOrThrow({
          where: {
            id: payment.invoiceId,
          },
        });

        let newStatus: InvoiceStatus;

        if (totalPaid >= invoice.totalAmount) {
          newStatus = InvoiceStatus.PAID;
        } else if (totalPaid > 0n) {
          newStatus = InvoiceStatus.PARTIALLY_PAID;
        } else {
          newStatus = InvoiceStatus.ISSUED;
        }

        if (invoice.status !== newStatus) {
          await tx.invoice.update({
            where: {
              id: invoice.id,
            },
            data: {
              status: newStatus,
            },
          });

          await tx.invoiceStatusHistory.create({
            data: {
              invoiceId: invoice.id,
              fromStatus: invoice.status,
              toStatus: newStatus,
              reason: isSuccessful
                ? 'Provider confirmed successful payment'
                : 'Payment failed and payer funds were reversed',
              changedBy: 'SYSTEM_WEBHOOK',
            },
          });
        }

        return {
          ignored: false,
          paymentId: payment.id,
          paymentStatus: isSuccessful
            ? PaymentStatus.COMPLETED
            : PaymentStatus.FAILED,
          invoiceStatus: newStatus,
          message: isSuccessful
            ? 'Payment settled successfully'
            : 'Payment failed and payer funds were reversed',
        };
      },
      {
        isolationLevel:
          Prisma.TransactionIsolationLevel.Serializable,
      },
    );
  }
}