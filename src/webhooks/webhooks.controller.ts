import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  BadRequestException,
} from '@nestjs/common';
import { Public } from '../auth/public.decorator';

import type { Request } from 'express';

import { WebhooksService } from './webhooks.service';

@Public()
@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly webhooksService: WebhooksService,
  ) {}

  @Post('provider')
  @HttpCode(HttpStatus.OK)
  async handleProviderWebhook(
    @Req() req: Request,
    @Headers('x-provider-signature')
    signature?: string,
  ) {
    if (!Buffer.isBuffer(req.body)) {
      throw new BadRequestException(
        'Webhook body was not received as raw bytes',
      );
    }

    const rawBody = req.body as Buffer;

    let payload;

    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException(
        'Webhook body contains invalid JSON',
      );
    }

    return this.webhooksService.handleWebhook(
      rawBody,
      payload,
      signature,
    );
  }
}