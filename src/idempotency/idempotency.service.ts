import {
  Injectable,
  ConflictException,
} from '@nestjs/common';

import {
  Prisma,
  IdempotencyScope,
  IdempotencyStatus,
  IdempotencyKey,
} from '@prisma/client';

import { createHash } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';

type IdempotencyClaimResult =
  | {
      isNew: true;
      record: IdempotencyKey;
    }
  | {
      isNew: false;
      response: Prisma.JsonValue | null;
    };

@Injectable()
export class IdempotencyService {
  // Requests processing for longer than this may be recovered.
  private readonly staleAfterMs = 10 * 60 * 1000;

  constructor(private readonly prisma: PrismaService) {}

  createRequestHash(body: unknown): string {
    return createHash('sha256')
      .update(JSON.stringify(body))
      .digest('hex');
  }

  async claim(
    businessId: string,
    scope: IdempotencyScope,
    key: string,
    requestHash: string,
  ): Promise<IdempotencyClaimResult> {
    try {
      const record = await this.prisma.idempotencyKey.create({
        data: {
          businessId,
          scope,
          key,
          requestHash,
          status: IdempotencyStatus.PROCESSING,
        },
      });

      return { isNew: true, record };
    } catch (error) {
      if (
        !(
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        )
      ) {
        throw error;
      }

      const existing = await this.prisma.idempotencyKey.findUnique({
        where: {
          businessId_scope_key: {
            businessId,
            scope,
            key,
          },
        },
      });

      if (!existing) {
        throw new ConflictException(
          'Unable to retrieve the existing idempotency record',
        );
      }

      if (existing.requestHash !== requestHash) {
        throw new ConflictException(
          'This Idempotency-Key was already used with a different request',
        );
      }

      if (existing.status === IdempotencyStatus.COMPLETED) {
        return {
          isNew: false,
          response: existing.response,
        };
      }

      const staleBefore = new Date(
        Date.now() - this.staleAfterMs,
      );

      const canRecover =
        existing.status === IdempotencyStatus.FAILED ||
        (
          existing.status === IdempotencyStatus.PROCESSING &&
          existing.updatedAt < staleBefore
        );

      if (!canRecover) {
        throw new ConflictException(
          'A request with this Idempotency-Key is already being processed',
        );
      }

      // Atomic claim: only one retry can recover this record.
      const recovered = await this.prisma.idempotencyKey.updateMany({
        where: {
          id: existing.id,
          status: existing.status,
          updatedAt: existing.updatedAt,
        },
        data: {
          status: IdempotencyStatus.PROCESSING,
          response: Prisma.JsonNull,
          resourceId: null,
        },
      });

      if (recovered.count !== 1) {
        throw new ConflictException(
          'Another request has already claimed this idempotency key',
        );
      }

      const record = await this.prisma.idempotencyKey.findUniqueOrThrow({
        where: { id: existing.id },
      });

      return { isNew: true, record };
    }
  }

  async complete(
    id: string,
    response: Prisma.InputJsonValue,
    resourceId?: string,
  ) {
    return this.prisma.idempotencyKey.update({
      where: { id },
      data: {
        status: IdempotencyStatus.COMPLETED,
        response,
        resourceId,
      },
    });
  }

  async fail(id: string) {
    return this.prisma.idempotencyKey.update({
      where: { id },
      data: {
        status: IdempotencyStatus.FAILED,
      },
    });
  }
}