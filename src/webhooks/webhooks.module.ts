import { Module } from '@nestjs/common';
import { WebhooksController } from './webhooks.controller';
import { WebhooksService } from './webhooks.service';
import { LedgerModule } from '../ledger/ledger.module';
import { DemoController } from './demo.controller';

@Module({
  imports: [LedgerModule],
  controllers: [WebhooksController, DemoController],
  providers: [WebhooksService],
})
export class WebhooksModule {}