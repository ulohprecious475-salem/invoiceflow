import { Injectable } from '@nestjs/common';

@Injectable()
export class TaxService {
  private readonly VAT_RATE = 750n;
  private readonly RATE_DIVISOR = 10000n;

  calculateVat(subtotal: bigint) {
    const vatAmount =
      (subtotal * this.VAT_RATE + this.RATE_DIVISOR / 2n) /
      this.RATE_DIVISOR;

    return {
      type: 'VAT' as const,
      rate: '7.50',
      taxableBase: subtotal,
      amount: vatAmount,
    };
  }
}