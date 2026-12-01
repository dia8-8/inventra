-- AlterTable
ALTER TABLE "OrderItem" ADD COLUMN     "packQty" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "packStock" DECIMAL(10,2) NOT NULL DEFAULT 0,
ADD COLUMN     "packUnit" "Unit",
ADD COLUMN     "scaleLabel" JSONB;

-- AlterTable
ALTER TABLE "StockMovement" ADD COLUMN     "packQty" DECIMAL(10,2);


-- Scale-label layouts used to be one company setting. Give that layout to each product whose
-- barcode is the item code inside the label (that is how labels were matched until now).
UPDATE "Product" p
SET "scaleLabel" = jsonb_build_object(
  'prefix', s."variableWeightPrefix",
  'itemCode', p."barcode",
  'itemStart', s."variableWeightItemStart",
  'itemLength', s."variableWeightItemLength",
  'weightStart', s."variableWeightWeightStart",
  'weightLength', s."variableWeightWeightLength",
  'decimals', s."variableWeightDecimals",
  'unit', s."variableWeightUnit"
)
FROM "Setting" s
WHERE s."tenantId" = p."tenantId"
  AND s."variableWeightEnabled" = true
  AND p."barcode" IS NOT NULL
  AND length(p."barcode") = s."variableWeightItemLength"
  AND p."barcode" ~ '^[0-9]+$';
