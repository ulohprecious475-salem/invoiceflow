/*
  Warnings:

  - Made the column `providerEventId` on table `WebhookEvent` required. This step will fail if there are existing NULL values in that column.

*/
-- AlterTable
ALTER TABLE "WebhookEvent" ALTER COLUMN "providerEventId" SET NOT NULL;
