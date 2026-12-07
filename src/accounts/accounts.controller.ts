import {
  Body,
  Controller,
  Get,
  Param,
  Post,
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
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/current-user.decorator';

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

  @ApiPropertyOptional({ description: 'Ignored. The account always belongs to your business.' })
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
  async create(
    @Body() dto: CreateAccountDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.accountsService.create({
      ...dto,
      businessId: user.businessId,
    });
  }

  // POST /accounts/:id/fund
  @Post(':id/fund')
  async fund(
    @Param('id') id: string,
    @Body() dto: FundAccountDto,
    @CurrentUser() user: AuthUser,
  ) {
    return this.accountsService.fund(
      id,
      dto.amountKobo,
      user.businessId,
    );
  }

  // GET /accounts
  @Get()
  async findAll(@CurrentUser() user: AuthUser) {
    return this.accountsService.findAll(user.businessId);
  }

  // GET /accounts/:id
  @Get(':id')
  async findOne(
    @Param('id') id: string,
    @CurrentUser() user: AuthUser,
  ) {
    return this.accountsService.findOne(id, user.businessId);
  }
}