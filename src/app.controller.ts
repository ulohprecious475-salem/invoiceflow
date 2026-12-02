import { Controller, Get } from '@nestjs/common';

@Controller()
export class AppController {
  @Get()
  getRoot() {
    return {
      name: 'InvoiceFlow API',
      status: 'ok',
      description:
        'Invoicing and payment backend with simulated NRS registration and payment provider',
      repository: 'https://github.com/ulohprecious475-salem/invoiceflow',
    };
  }
}