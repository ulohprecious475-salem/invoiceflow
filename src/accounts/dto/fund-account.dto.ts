import { IsString, Matches } from 'class-validator';

export class FundAccountDto {
  @IsString()
  @Matches(/^[1-9]\d*$/, {
    message: 'amountKobo must be a positive whole number expressed in kobo',
  })
  amountKobo: string;
}