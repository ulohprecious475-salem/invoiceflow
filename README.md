# InvoiceFlow

A Nigerian invoice and tax reporting backend built with **NestJS, TypeScript, PostgreSQL, and Prisma**.

InvoiceFlow provides business registration, invoice creation, simulated NRS registration, multi-currency accounts, payment initiation, double-entry ledger operations, and payment-provider webhook processing.

## Technology Stack

- **Backend:** NestJS / TypeScript
- **Database:** PostgreSQL
- **ORM:** Prisma
- **Validation:** class-validator and class-transformer
- **Payment integrity:** Double-entry ledger
- **Webhook security:** HMAC-SHA256 signature verification
- **API docs:** Swagger at `/docs`

## Features

- Business and account management.
- Invoice creation with line items and tax calculations.
- Simulated NRS registration and reference generation.
- Invoice lifecycle and status history.
- Invoice listing with pagination and filters.
- Payment initiation with idempotency protection.
- Ledger-based debit, settlement, and reversal operations.
- Payment-provider webhook signature verification.
- Raw webhook payload storage and duplicate-event protection.
- Invoice payment-status updates after successful settlement.
- Health endpoint with database connectivity check.

## Try it live

**Web app:** https://invoiceflow-web-j4qb.onrender.com
**API docs (Swagger):** https://invoiceflow-2-bocs.onrender.com/docs

The web app is a React client for this API ([source](https://github.com/ulohprecious475-salem/invoiceflow-web)). The demo runs with **demo mode on**, so you can create an invoice, pay it and confirm the payment from the browser, without Swagger or the webhook script.

Both services run on Render's free tier. The first request after a quiet period can take up to a minute while they wake up. NRS registration, funding and the payment provider are all **simulated**, so no real money moves. There is no login, so anyone can use the demo.

### Walk through one payment (web app)

1. Open **New invoice**, enter a new invoice number, a due date and a line item, and create it.
2. On the invoice page, click **Pay invoice**. The payment stays `PROCESSING`.
3. Click **Simulate confirmation**. The invoice becomes `PAID`.
4. Create another invoice and click **Simulate failure** on its payment. The payer's funds are reversed and the invoice stays `ISSUED`.

### Demo mode

When `DEMO_MODE=true`, two extra endpoints exist: `POST /demo/payments/:id/settle` and `POST /demo/payments/:id/fail`. They build a provider event on the server, sign it with `WEBHOOK_SECRET`, and send it through the same handler as the real webhook. Signature verification, event storage and the duplicate check all still run. A browser can't hold the webhook secret, which is why these exist. With the flag off or unset, both return 404. Because they are public on the demo, anyone can settle or fail any payment there, which is acceptable for simulated money.

### Walk through one payment (Swagger and the webhook script)

Keep your existing numbered steps here (businesses, accounts, funding, invoice, payment), followed by your "Play the payment provider" section with the `send-webhook.mjs` command.
In Swagger, run these in order:

1. `POST /businesses`: create a business and copy its `id`.
2. `POST /accounts`: create three accounts for that business, all in `NGN`, each with a `name`:
   - a payer (`CUSTOMER_WALLET`)
   - a recipient (`BUSINESS_WALLET`)
   - a clearing account (`SYSTEM_CLEARING`), which the payment flow uses internally

   Copy the payer and recipient IDs.
3. `POST /accounts/{id}/fund`: fund the payer, for example `{ "amountKobo": "100000000" }`.
4. `POST /invoices`: create an invoice with a unique `Idempotency-Key` header (for example `inv-001`). Copy the invoice `id` and `totalAmount`.
5. `POST /payments`: use a unique `Idempotency-Key` (for example `pay-001`) and pay the invoice from the payer to the recipient, with `amountKobo` equal to the invoice total. Copy `providerReference` (it starts with `SIM-`).

The payment stays pending until the provider confirms it.

### Play the payment provider

Webhooks are signed with HMAC-SHA256 over the raw request body, so they can't be sent from Swagger. Use the helper script `scripts/send-webhook.mjs`:

```powershell
$env:WEBHOOK_SECRET = "<your-webhook-secret>"
node scripts/send-webhook.mjs <baseUrl> <providerReference> <amountKobo> NGN
Remove-Item Env:WEBHOOK_SECRET
```

A settled payment replies with `"paymentStatus":"COMPLETED"` and `"invoiceStatus":"PAID"`. A `200` alone is not proof of settlement, because unknown references are acknowledged and ignored. Confirm with `GET /invoices/{id}`.

Optional checks:

- Send the same webhook again: the payment is already settled, so it is not processed twice.
- Use a wrong secret: the request is rejected with `401 Invalid webhook signature`.
- Send `payment.failed` as the last argument on a second payment to see the reversal.

The live demo's webhook secret is not published. To run the settlement step yourself, start the app locally (see Getting Started) with your own `WEBHOOK_SECRET`.

## Prerequisites

- Node.js
- npm
- Docker and Docker Compose
- PostgreSQL (if running the database separately)

## Getting Started

### 1. Clone the repository

```bash
git clone https://github.com/ulohprecious475-salem/invoiceflow
cd invoiceflow
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Copy the example environment file:

```bash
cp .env.example .env
```

Configure the following variables:

```env
DATABASE_URL="postgresql://postgres:postgres@localhost:5432/invoiceflow?schema=public"
WEBHOOK_SECRET="replace_with_a_secure_secret"
PORT=3000
```

Use a secure webhook secret in your environment. You can generate one with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Never commit real credentials or secrets.

### 4. Start PostgreSQL

```bash
docker compose up -d postgres
```

### 5. Apply database migrations

```bash
npx prisma migrate deploy
```

Generate the Prisma client:

```bash
npx prisma generate
```

### 6. Start the application

Development mode:

```bash
npm run start:dev
```

The API runs at:

`http://localhost:3000`

Swagger docs are available at:

`http://localhost:3000/docs`

## Running with Docker Compose

Start the application and PostgreSQL:

```bash
docker compose up --build
```

Stop the services:

```bash
docker compose down
```

## API Endpoints

All endpoints use the base URL:

`http://localhost:3000`

| Method | Endpoint | Description |
|---|---|---|
| GET | `/` | Application welcome endpoint |
| GET | `/health` | Application and database health check |
| GET | `/docs` | Swagger API documentation |
| POST | `/businesses` | Create a business |
| POST | `/accounts` | Create an account |
| GET | `/accounts/:id` | Retrieve an account |
| POST | `/accounts/:id/fund` | Fund an account |
| POST | `/invoices` | Create an invoice |
| GET | `/invoices/:id` | Retrieve invoice details |
| GET | `/invoices` | List invoices with filters and pagination |
| POST | `/payments` | Initiate a payment |
| POST | `/webhooks/provider` | Receive payment-provider webhooks |

### Idempotency

Invoice creation and payment initiation require an `Idempotency-Key` request header.

Repeated requests using the same key and identical payload return the stored response. Reusing a key with a different payload is rejected.

### Payment Webhooks

The webhook endpoint is:

`POST /webhooks/provider`

It expects the provider signature in the `x-provider-signature` header.

Signatures are verified using HMAC-SHA256 against the original raw request body and the configured `WEBHOOK_SECRET`.

Webhook events are stored with their raw payload and hash. Duplicate events are detected, and payment state transitions are protected against repeated settlement or reversal.

Unknown payment references and unsupported event types are acknowledged without attempting financial processing.

A helper script, `scripts/send-webhook.mjs`, signs and sends test events. See [Try it live](#try-it-live).

## Database Migrations

Migration files are located in:

`prisma/migrations/`

Apply migrations:

```bash
npx prisma migrate deploy
```

Check migration status:

```bash
npx prisma migrate status
```

Open Prisma Studio:

```bash
npx prisma studio
```

## Testing

Run the test suite:

```bash
npm run test
```

Run end-to-end tests:

```bash
npm run test:e2e
```

Run lint checks:

```bash
npm run lint
```

Build the application:

```bash
npm run build
```

## Important Assumptions and Limitations

- NRS registration is simulated; no real tax-authority integration is performed.
- Payment-provider interactions are simulated.
- Payment initiation currently requires the payer account, recipient account, and invoice to use the same currency.
- The FX quote mechanism is represented, but live currency conversion is not implemented.
- Webhook processing is synchronous; background workers and queue-based retries are future improvements.
- Webhook event outcome recording is separate from the financial transaction that processes the payment.
- The live demo runs on Render's free tier, so it sleeps when idle and its free database may expire.

Further implementation details, design decisions, code-review findings, and trade-offs are documented in `ANALYSIS.md`.

## Project Structure

```text
invoiceflow/
├── prisma/
│   ├── migrations/
│   └── schema.prisma
├── scripts/
│   └── send-webhook.mjs
├── src/
│   ├── accounts/
│   ├── businesses/
│   ├── health/
│   ├── invoices/
│   ├── payments/
│   ├── webhooks/
│   ├── ledger/
│   └── prisma/
├── test/
├── .env.example
├── docker-compose.yml
├── ANALYSIS.md
├── README.md
└── package.json
```