-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "deliveryDate" DATE,
ADD COLUMN     "deliveryTime" TEXT,
ADD COLUMN     "recurringOrderId" TEXT;

-- AlterTable
ALTER TABLE "Setting" ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'America/Toronto';

-- CreateTable
CREATE TABLE "Category" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tenantId" TEXT NOT NULL,

    CONSTRAINT "Category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RecurringOrder" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "customerId" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "discount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "deliveryFee" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "notes" TEXT,
    "frequency" TEXT NOT NULL DEFAULT 'WEEKLY',
    "intervalWeeks" INTEGER NOT NULL DEFAULT 1,
    "weekdays" INTEGER[],
    "monthDay" INTEGER,
    "startDate" DATE NOT NULL,
    "endDate" DATE,
    "deliveryTime" TEXT,
    "leadDays" INTEGER NOT NULL DEFAULT 1,
    "skipDates" TEXT[],
    "active" BOOLEAN NOT NULL DEFAULT true,
    "lastRunNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "assignedDriverId" TEXT,
    "createdById" TEXT,
    "tenantId" TEXT NOT NULL,

    CONSTRAINT "RecurringOrder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Category_tenantId_idx" ON "Category"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "Category_tenantId_name_key" ON "Category"("tenantId", "name");

-- CreateIndex
CREATE INDEX "RecurringOrder_tenantId_idx" ON "RecurringOrder"("tenantId");

-- CreateIndex
CREATE INDEX "Order_tenantId_deliveryDate_idx" ON "Order"("tenantId", "deliveryDate");

-- CreateIndex
CREATE UNIQUE INDEX "Order_recurringOrderId_deliveryDate_key" ON "Order"("recurringOrderId", "deliveryDate");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_recurringOrderId_fkey" FOREIGN KEY ("recurringOrderId") REFERENCES "RecurringOrder"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Category" ADD CONSTRAINT "Category_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringOrder" ADD CONSTRAINT "RecurringOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringOrder" ADD CONSTRAINT "RecurringOrder_assignedDriverId_fkey" FOREIGN KEY ("assignedDriverId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringOrder" ADD CONSTRAINT "RecurringOrder_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RecurringOrder" ADD CONSTRAINT "RecurringOrder_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Products already have a free-text category. Turn those into the category list, merging
-- spellings that differ only in case or surrounding spaces ("Beef", "beef ") into one:
-- the spelling most products use wins, and every product is given that exact spelling.
UPDATE "Product" SET "category" = btrim("category") WHERE "category" <> btrim("category");

WITH spellings AS (
  SELECT "tenantId", lower("category") AS key, "category" AS name, count(*) AS n
  FROM "Product"
  WHERE "category" <> ''
  GROUP BY "tenantId", lower("category"), "category"
), chosen AS (
  SELECT DISTINCT ON ("tenantId", key) "tenantId", key, name
  FROM spellings
  ORDER BY "tenantId", key, n DESC, name
)
INSERT INTO "Category" ("id", "name", "tenantId")
SELECT 'cat' || substr(md5(random()::text || clock_timestamp()::text || "tenantId" || key), 1, 22), name, "tenantId"
FROM chosen;

UPDATE "Product" p
SET "category" = c."name"
FROM "Category" c
WHERE c."tenantId" = p."tenantId" AND lower(c."name") = lower(p."category") AND p."category" <> c."name";
