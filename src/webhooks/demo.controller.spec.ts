import { NotFoundException } from '@nestjs/common';
import { DemoController } from './demo.controller';

describe('DemoController', () => {
  const originalEnv = { ...process.env };

  const payment = {
    id: 'pay_1',
    providerReference: 'SIM-test-reference',
    amount: 5375000n,
    currency: 'NGN',
  };

  let prisma: { payment: { findUnique: jest.Mock } };
  let webhooksService: { handleWebhook: jest.Mock };
  let controller: DemoController;

  beforeEach(() => {
    prisma = { payment: { findUnique: jest.fn().mockResolvedValue(payment) } };
    webhooksService = {
      handleWebhook: jest.fn().mockResolvedValue({ received: true }),
    };
    controller = new DemoController(prisma as never, webhooksService as never);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('returns 404 when DEMO_MODE is not enabled', async () => {
    delete process.env.DEMO_MODE;
    process.env.WEBHOOK_SECRET = 'test-secret';

    await expect(controller.settle('pay_1')).rejects.toBeInstanceOf(NotFoundException);
    expect(webhooksService.handleWebhook).not.toHaveBeenCalled();
  });

  it('returns 404 when the payment does not exist', async () => {
    process.env.DEMO_MODE = 'true';
    process.env.WEBHOOK_SECRET = 'test-secret';
    prisma.payment.findUnique.mockResolvedValue(null);

    await expect(controller.settle('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('sends a signed payment.completed event when enabled', async () => {
    process.env.DEMO_MODE = 'true';
    process.env.WEBHOOK_SECRET = 'test-secret';

    await controller.settle('pay_1');

    expect(webhooksService.handleWebhook).toHaveBeenCalledTimes(1);
    const [rawBody, payload, signature] = webhooksService.handleWebhook.mock.calls[0];

    expect(payload.type).toBe('payment.completed');
    expect(payload.reference).toBe('SIM-test-reference');
    expect(payload.amountKobo).toBe('5375000');
    expect(Buffer.isBuffer(rawBody)).toBe(true);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sends a payment.failed event from the fail route', async () => {
    process.env.DEMO_MODE = 'true';
    process.env.WEBHOOK_SECRET = 'test-secret';

    await controller.fail('pay_1');

    const [, payload] = webhooksService.handleWebhook.mock.calls[0];
    expect(payload.type).toBe('payment.failed');
  });
});