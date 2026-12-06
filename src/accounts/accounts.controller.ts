import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';

import {
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MinLength,
} from 'class-validator';

import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { AccountType } from '@prisma/client';
import { AccountsService } from './accounts.service';

// DTO for creating an account
class CreateAccountDto {
  @ApiProperty({ example: 'Payer Wallet' })
  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  name: string;

  @ApiProperty({ enum: AccountType, example: AccountType.CUSTOMER_WALLET })
  @IsEnum(AccountType)
  type: AccountType;

  @ApiPropertyOptional({ description: 'The business this account belongs to' })
  @IsString()
  @IsOptional()
  businessId?: string;

  @ApiPropertyOptional({ example: 'NGN', default: 'NGN' })
  @IsString()
  @IsOptional()
  currency?: string;
}

// DTO for funding an account
class FundAccountDto {
  @ApiProperty({
    example: '10000000',
    description: 'Amount in kobo (10000000 = ₦100,000)',
  })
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