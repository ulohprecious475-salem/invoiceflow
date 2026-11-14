import {
  IsString,
  IsNotEmpty,
  Matches,
} from 'class-validator';

export class CreatePaymentDto {
  @IsString()
  @IsNotEmpty()
  invoiceId: string;

  @IsString()
  @IsNotEmpty()
  payerAccountId: string;

  @IsString()
  @IsNotEmpty()
  recipientAccountId: string;

  @IsString()
  @Matches(/^[1-9]\d*$/, {
    message: 'amountKobo must be a positive whole number expressed in kobo',
  })
  amountKobo: string;
}