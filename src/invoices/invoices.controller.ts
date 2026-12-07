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
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';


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
    @CurrentUser() user: AuthUser,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException('Idempotency-Key header is required');
    }
    return this.invoicesService.create(dto, idempotencyKey, user.businessId);
  }

  // GET /invoices/:id
  @Get(':id')
  async findOne(@Param('id') id: string, @CurrentUser() user: AuthUser) {
    return this.invoicesService.findOne(id, user.businessId);
  }

  // GET /invoices
  @Get()
  async findAll(@Query() query: ListInvoicesDto, @CurrentUser() user: AuthUser) {
    return this.invoicesService.findAll(query, user.businessId);
  }
}