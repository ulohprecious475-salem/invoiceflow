/*
  Warnings:

  - A unique constraint covering the columns `[nrsReference]` on the table `Invoice` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE "Invoice" ADD COLUMN     "nrsReference" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_nrsReference_key" ON "Invoice"("nrsReference");
