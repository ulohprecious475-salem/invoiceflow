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