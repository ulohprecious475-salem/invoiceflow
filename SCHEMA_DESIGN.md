# InvoiceFlow — Schema Design

## 1. Schema Design Decisions

The schema uses PostgreSQL with Prisma ORM and separates business, invoicing, payments, accounts, tax, and ledger concerns into related models.

Businesses own invoices and business accounts. Invoices contain line items, tax records, payment relationships, and status history. This separation supports clear ownership, traceability, and future extensions without duplicating data.

Financial amounts are stored as `BigInt` in minor currency units to avoid floating-point precision errors. Currency is stored explicitly on accounts, invoices, payments, and ledger entries. Decimal fields are used for tax rates and FX rates where fractional precision is required.

Unique constraints protect business email addresses, invoice numbers within a business, provider references, webhook event IDs, and idempotency keys. Indexes support common invoice, payment, ledger, and webhook lookups.

## 2. Financial Correctness

The ledger uses separate `LedgerTransaction` and `LedgerEntry` models. Each transaction can contain multiple entries linked to accounts and currencies. The ledger service validates that entries balance per currency before committing a transaction.

Wallet debits use conditional database updates to prevent spending beyond available balances. Financial operations use database transactions so related account, ledger, and payment changes succeed or roll back together.

These application-level checks protect financial consistency. Database-level deferred constraints enforcing balanced ledger transactions would provide an additional safeguard.

## 3. Invoice Compliance and Lifecycle

Invoices have explicit states: `DRAFT`, `ISSUED`, `PARTIALLY_PAID`, `PAID`, and `CANCELLED`.

Payments cannot be initiated against draft or cancelled invoices. Invoice status history records transitions and reasons, supporting auditability. Tax records preserve the applicable tax type, rate, taxable base, and calculated amount. The optional NRS reference supports simulated tax registration.

## 4. Extensibility

New currencies can be supported through the existing currency fields without changing the database enum structure. New tax types can be introduced by extending the tax enum and corresponding application rules.

For production, tax rules should be versioned and configurable so historical invoices retain the rates and rules applicable when issued.

## 5. Future Improvement

With more time, I would add deferred database-level constraints to guarantee that every committed ledger transaction balances per currency. This would strengthen financial integrity beyond the existing application-level validation.