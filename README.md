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

Use a secure webhook secret in your environment. Never commit real credentials or secrets.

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

Further implementation details, design decisions, code-review findings, and trade-offs are documented in `ANALYSIS.md`.

## Project Structure

```text
invoiceflow/
├── prisma/
│   ├── migrations/
│   └── schema.prisma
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