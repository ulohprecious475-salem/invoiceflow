-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AccountType" ADD VALUE 'ACCOUNTS_RECEIVABLE';
ALTER TYPE "AccountType" ADD VALUE 'SYSTEM_TAX_PAYABLE';

-- AlterEnum
ALTER TYPE "LedgerTxType" ADD VALUE 'INVOICE_ISSUED';

-- AlterTable
ALTER TABLE "InvoiceLineItem" ADD COLUMN     "taxRate" DECIMAL(5,2) NOT NULL DEFAULT 7.50;

-- AlterTable
ALTER TABLE "LedgerTransaction" ADD COLUMN     "invoiceId" TEXT;

-- CreateIndex
CREATE INDEX "LedgerTransaction_invoiceId_idx" ON "LedgerTransaction"("invoiceId");

-- AddForeignKey
ALTER TABLE "LedgerTransaction" ADD CONSTRAINT "LedgerTransaction_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
