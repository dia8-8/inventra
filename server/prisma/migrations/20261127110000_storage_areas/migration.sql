-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "storageAreaId" TEXT;

-- CreateTable
CREATE TABLE "StorageArea" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'OTHER',
    "temperature" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tenantId" TEXT NOT NULL,

    CONSTRAINT "StorageArea_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StorageArea_tenantId_idx" ON "StorageArea"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "StorageArea_tenantId_name_key" ON "StorageArea"("tenantId", "name");

-- AddForeignKey
ALTER TABLE "Product" ADD CONSTRAINT "Product_storageAreaId_fkey" FOREIGN KEY ("storageAreaId") REFERENCES "StorageArea"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StorageArea" ADD CONSTRAINT "StorageArea_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

