import {
  Body,
  Controller,
  Headers,
  Post,
  Get,
  Param,
  Query,
  BadRequestException,
} from '@nestjs/common';

import { InvoicesService } from './invoices.service';
import { CreateInvoiceDto } from './dto/create-invoice.dto';
import { ListInvoicesDto } from './dto/list-invoices.dto';

@Controller('invoices')
export class InvoicesController {
  constructor(
    private readonly invoicesService: InvoicesService,
  ) {}

  // POST /invoices
  @Post()
  async create(
    @Body() dto: CreateInvoiceDto,
    @Headers('idempotency-key') idempotencyKey: string,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException(
        'Idempotency-Key header is required',
      );
    }

    return this.invoicesService.create(dto, idempotencyKey);
  }

  // GET /invoices/:id
  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.invoicesService.findOne(id);
  }

  // GET /invoices
  @Get()
  async findAll(@Query() query: ListInvoicesDto) {
    return this.invoicesService.findAll(query);
  }
}