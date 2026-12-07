import {
  Body,
  Controller,
  Get,
  Headers,
  Post,
  Query,
} from '@nestjs/common';

import { CreatePaymentDto } from './dto/create-payment.dto';
import { PaymentsService } from './payments.service';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';

@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
  ) {}

  // GET /payments?invoiceId=
  @Get()
  async findAll(
    @Query('invoiceId') invoiceId: string | undefined,
    @CurrentUser() user: AuthUser,
  ) {
    return this.paymentsService.findAll(invoiceId, user.businessId);
  }

  // POST /payments
  @Post()
  async create(
    @Body() dto: CreatePaymentDto,
    @Headers('idempotency-key') idempotencyKey: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.paymentsService.create(
      dto,
      idempotencyKey,
      user.businessId,
    );
  }
}