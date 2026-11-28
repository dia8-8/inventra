-- AlterTable
ALTER TABLE "DeliveryRoute" ADD COLUMN     "lastAccuracy" DOUBLE PRECISION,
ADD COLUMN     "lastLat" DOUBLE PRECISION,
ADD COLUMN     "lastLng" DOUBLE PRECISION,
ADD COLUMN     "lastSeenAt" TIMESTAMP(3),
ADD COLUMN     "lastSpeed" DOUBLE PRECISION;

-- CreateTable
CREATE TABLE "RoutePing" (
    "id" TEXT NOT NULL,
    "routeId" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "accuracy" DOUBLE PRECISION,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tenantId" TEXT NOT NULL,

    CONSTRAINT "RoutePing_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RoutePing_routeId_at_idx" ON "RoutePing"("routeId", "at");

-- CreateIndex
CREATE INDEX "RoutePing_tenantId_idx" ON "RoutePing"("tenantId");

-- AddForeignKey
ALTER TABLE "RoutePing" ADD CONSTRAINT "RoutePing_routeId_fkey" FOREIGN KEY ("routeId") REFERENCES "DeliveryRoute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoutePing" ADD CONSTRAINT "RoutePing_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

