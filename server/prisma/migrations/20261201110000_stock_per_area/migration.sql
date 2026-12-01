-- AlterEnum
ALTER TYPE "StockMovementType" ADD VALUE 'TRANSFER';

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "fromStorageAreaId" TEXT,
ADD COLUMN     "storageAreaId" TEXT;

-- CreateTable
CREATE TABLE "StockLocation" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "storageAreaId" TEXT NOT NULL,
    "qty" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "packQty" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "tenantId" TEXT NOT NULL,

    CONSTRAINT "StockLocation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StockLocation_tenantId_idx" ON "StockLocation"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "StockLocation_productId_storageAreaId_key" ON "StockLocation"("productId", "storageAreaId");

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_storageAreaId_fkey" FOREIGN KEY ("storageAreaId") REFERENCES "StorageArea"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_fromStorageAreaId_fkey" FOREIGN KEY ("fromStorageAreaId") REFERENCES "StorageArea"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLocation" ADD CONSTRAINT "StockLocation_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLocation" ADD CONSTRAINT "StockLocation_storageAreaId_fkey" FOREIGN KEY ("storageAreaId") REFERENCES "StorageArea"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StockLocation" ADD CONSTRAINT "StockLocation_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Until now a product had one storage area. Its stock is placed there, so nothing changes
-- until stock starts being split between areas.
INSERT INTO "StockLocation" ("id", "productId", "storageAreaId", "qty", "packQty", "updatedAt", "tenantId")
SELECT 'loc' || substr(md5(random()::text || clock_timestamp()::text || p."id"), 1, 22), p."id", p."storageAreaId", p."stockQty", p."packStock", now(), p."tenantId"
FROM "Product" p
WHERE p."storageAreaId" IS NOT NULL AND (p."stockQty" > 0 OR p."packStock" > 0);
