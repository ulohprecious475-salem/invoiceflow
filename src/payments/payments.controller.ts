import {
  Body,
  Controller,
  Headers,
  Post,
} from '@nestjs/common';

import { CreatePaymentDto } from './dto/create-payment.dto';
import { PaymentsService } from './payments.service';

@Controller('payments')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
  ) {}

  // POST /payments
  @Post()
  async create(
    @Body() dto: CreatePaymentDto,
    @Headers('idempotency-key') idempotencyKey: string,
  ) {
    return this.paymentsService.create(
      dto,
      idempotencyKey,
    );
  }
}