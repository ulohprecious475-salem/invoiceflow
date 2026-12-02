import { createHmac, randomUUID } from 'node:crypto';

const [, , baseUrl, reference, amountKobo, currency = 'NGN', type = 'payment.completed'] =
  process.argv;
const secret = process.env.WEBHOOK_SECRET;

if (!baseUrl || !reference || !amountKobo || !secret) {
  console.error(
    'Usage: $env:WEBHOOK_SECRET="..."; node scripts/send-webhook.mjs <baseUrl> <reference> <amountKobo> [currency] [type]',
  );
  process.exit(1);
}

const body = JSON.stringify({
  eventId: randomUUID(),
  type,
  reference,
  amountKobo: String(amountKobo),
  currency,
});

const signature = createHmac('sha256', secret).update(body).digest('hex');

const res = await fetch(`${baseUrl}/webhooks/provider`, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'x-provider-signature': signature,
  },
  body,
});

console.log(res.status, await res.text());