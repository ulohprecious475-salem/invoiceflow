import { Module } from '@nestjs/common';
import { TaxService } from './tax.service';
import { NrsService } from './nrs.service';

@Module({
  providers: [TaxService, NrsService],
  exports: [TaxService, NrsService],
})
export class TaxModule {}