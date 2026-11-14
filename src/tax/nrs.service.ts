import { Injectable, InternalServerErrorException } from '@nestjs/common';

@Injectable()
export class NrsService {
  async registerInvoice(invoiceId: string) {
    // Simulate communication with the NRS API.
    await new Promise((resolve) => setTimeout(resolve, 500));

    // Simulate a successful registration response.
    const registrationSuccessful = true;

    if (!registrationSuccessful) {
      throw new InternalServerErrorException(
        'NRS invoice registration failed',
      );
    }

    return {
      success: true,
      reference: `NRS-${Date.now()}-${invoiceId.slice(-6)}`,
      registeredAt: new Date(),
    };
  }
}