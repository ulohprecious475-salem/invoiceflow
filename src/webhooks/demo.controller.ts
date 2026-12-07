import {
  BadRequestException,
  Controller,
  HttpCode,
  HttpStatus,
  InternalServerErrorException,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { Public } from '../auth/public.decorator';

import { ApiTags } from '@nestjs/swagger';
import { createHmac, randomUUID } from 'crypto';

import { PrismaService } from '../prisma/prisma.service';
import { WebhooksService } from './webhooks.service';

/**
 * Demo-only helpers that let a browser play the payment provider.
 * Disabled (404) unless DEMO_MODE=true. The event is signed on the
 * server and sent through the real webhook pipeline, so signature
 * checks, event storage and locking all still run.
 */
@Public()
@ApiTags('demo')
@Controller('demo/payments')
export class DemoController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly webhooksService: WebhooksService,
  ) {}

  @Post(':id/settle')
  @HttpCode(HttpStatus.OK)
  settle(@Param('id') id: string) {
    return this.simulate(id, 'payment.completed');
  }

  @Post(':id/fail')
  @HttpCode(HttpStatus.OK)
  fail(@Param('id') id: string) {
    return this.simulate(id, 'payment.failed');
  }

  private async simulate(
    paymentId: string,
    type: 'payment.completed' | 'payment.failed',
  ) {
    if (process.env.DEMO_MODE !== 'true') {
      throw new NotFoundException();
    }

    const secret = process.env.WEBHOOK_SECRET;

    if (!secret) {
      throw new InternalServerErrorException(
        'WEBHOOK_SECRET is not configured',
      );
    }

    const payment = await this.prisma.payment.findUnique({
      where: { id: paymentId },
    });

    if (!payment) {
      throw new NotFoundException('Payment not found');
    }

    if (!payment.providerReference) {
      throw new BadRequestException(
        'Payment has no provider reference',
      );
    }

    const payload = {
      eventId: randomUUID(),
      type,
      reference: payment.providerReference,
      amountKobo: payment.amount.toString(),
      currency: payment.currency,
    };

    const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');

    const signature = createHmac('sha256', secret)
      .update(rawBody)
      .digest('hex');

    return this.webhooksService.handleWebhook(
      rawBody,
      payload,
      signature,
    );
  }
}