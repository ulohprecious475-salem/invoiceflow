import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MinLength,
} from 'class-validator';

import { AccountType } from '@prisma/client';
import { AccountsService } from './accounts.service';

// DTO for creating an account
class CreateAccountDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  name: string;

  @IsEnum(AccountType)
  type: AccountType;

  @IsString()
  @IsOptional()
  businessId?: string;

  @IsString()
  @IsOptional()
  currency?: string;
}

// DTO for funding an account
class FundAccountDto {
  @IsString()
  @Matches(/^[1-9]\d*$/, {
    message: 'amountKobo must be a positive whole number expressed in kobo',
  })
  amountKobo: string;
}

@Controller('accounts')
export class AccountsController {
  constructor(
    private readonly accountsService: AccountsService,
  ) {}

  // POST /accounts
  @Post()
  async create(@Body() dto: CreateAccountDto) {
    return this.accountsService.create(dto);
  }

  // POST /accounts/:id/fund
  @Post(':id/fund')
  async fund(
    @Param('id') id: string,
    @Body() dto: FundAccountDto,
  ) {
    return this.accountsService.fund(
      id,
      dto.amountKobo,
    );
  }

  // GET /accounts?businessId=
  @Get()
  async findAll(@Query('businessId') businessId?: string) {
    return this.accountsService.findAll(businessId);
  }

  // GET /accounts/:id
  @Get(':id')
  async findOne(@Param('id') id: string) {
    return this.accountsService.findOne(id);
  }
}