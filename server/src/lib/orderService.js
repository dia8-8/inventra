// Creating an order, shared by the order form (POST /orders) and fixed orders, which create
// orders on their own. Runs inside the current tenant's context (see lib/db.js).
const prisma = require("./prisma");
const { getTenantSettings } = require("./settings");
const { computeOrderTaxes, round2 } = require("./tax");
const { toDate } = require("./days");
const { shiftLocations } = require("./stockLocations");

class OrderError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Works out the totals of an order: subtotal, the tax charged under the company's current
// tax list, and the final total. With no taxes set up, `taxes` is null and nothing is added.
async function priceOrder({ lineItems, productMap, discount, deliveryFee }) {
  const subtotal = lineItems.reduce((sum, li) => sum + li.lineTotal, 0);
  const taxList = await prisma.tax.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
  let taxes = null;
  let taxTotal = 0;
  if (taxList.length) {
    const lines = lineItems.map((li) => ({ lineTotal: li.lineTotal, taxable: productMap.get(li.productId)?.taxable !== false }));
    ({ taxes, taxTotal } = computeOrderTaxes({ lines, discount, deliveryFee, taxes: taxList }));
  }
  const total = round2(Math.max(0, subtotal - discount) + deliveryFee + taxTotal);
  return { subtotal, total, taxes, taxTotal };
}

// ORD-0001, ORD-0002 ... Counting orders alone isn't enough: once an order has been deleted the
// count is lower than the highest number, so step forward until the number is free.
async function nextOrderNumber() {
  const settings = await getTenantSettings();
  let n = (await prisma.order.count()) + 1;
  for (let tries = 0; tries < 1000; tries++, n++) {
    const candidate = `${settings.invoicePrefix}-${String(n).padStart(4, "0")}`;
    if (!(await prisma.order.findFirst({ where: { orderNumber: candidate }, select: { id: true } }))) return candidate;
  }
  return `${settings.invoicePrefix}-${Date.now()}`;
}

// items: [{ productId, quantity, unitPrice? }]. Without a unitPrice the customer's special price
// is used, else the product's selling price.
async function createOrder({ customerId, items, discount = 0, deliveryFee = 0, notes = null, deliveryDate = null, deliveryTime = null, assignedDriverId = null, recurringOrderId = null, userId = null }) {
  const customer = await prisma.customer.findUnique({ where: { id: customerId } });
  if (!customer) throw new OrderError(404, "Customer not found");

  const productIds = [...new Set(items.map((i) => i.productId))];
  const products = await prisma.product.findMany({ where: { id: { in: productIds } } });
  const productMap = new Map(products.map((p) => [p.id, p]));
  // a product listed on two lines needs the stock for both
  const needed = new Map();
  for (const item of items) needed.set(item.productId, (needed.get(item.productId) || 0) + item.quantity);
  for (const [productId, quantity] of needed) {
    const product = productMap.get(productId);
    if (!product || !product.active) throw new OrderError(404, `Product ${productId} not found`);
    if (Number(product.stockQty) < quantity) {
      throw new OrderError(400, `Insufficient stock for ${product.name} (have ${Number(product.stockQty)}, need ${quantity})`);
    }
  }
  // the second unit (boxes ...) when the order says how many
  const packsNeeded = new Map();
  for (const item of items) if (item.packQty) packsNeeded.set(item.productId, (packsNeeded.get(item.productId) || 0) + item.packQty);
  for (const [productId, packs] of packsNeeded) {
    const product = productMap.get(productId);
    if (!product.packUnit) throw new OrderError(400, `${product.name} has no second unit`);
    if (Number(product.packStock) < packs) {
      throw new OrderError(400, `Insufficient stock for ${product.name} (have ${Number(product.packStock)} ${product.packUnit.toLowerCase()}, need ${packs})`);
    }
  }

  const special = await prisma.customerPrice.findMany({ where: { customerId, productId: { in: productIds } } });
  const specialMap = new Map(special.map((s) => [s.productId, Number(s.unitPrice)]));

  const lineItems = items.map((item) => {
    const product = productMap.get(item.productId);
    const unitPrice = item.unitPrice !== undefined ? item.unitPrice : specialMap.get(item.productId) ?? Number(product.sellingPrice);
    return { productId: item.productId, quantity: item.quantity, packQty: item.packQty || null, unitPrice, lineTotal: unitPrice * item.quantity };
  });

  const { subtotal, total, taxes, taxTotal } = await priceOrder({ lineItems, productMap, discount, deliveryFee });

  const orderNumber = await nextOrderNumber();

  return prisma.$transaction(async (tx) => {
    const created = await tx.order.create({
      data: {
        orderNumber,
        customerId,
        discount,
        deliveryFee,
        subtotal,
        taxTotal,
        ...(taxes ? { taxes } : {}),
        total,
        notes,
        deliveryDate: deliveryDate ? toDate(deliveryDate) : null,
        deliveryTime: deliveryTime || null,
        assignedDriverId,
        recurringOrderId,
        createdById: userId,
        items: { create: lineItems },
      },
      include: { items: { include: { product: true } }, customer: true },
    });

    for (const li of lineItems) {
      await tx.product.update({ where: { id: li.productId }, data: { stockQty: { decrement: li.quantity }, ...(li.packQty ? { packStock: { decrement: li.packQty } } : {}) } });
      await shiftLocations(tx, li.productId, -li.quantity, -(li.packQty || 0));
      await tx.stockMovement.create({
        data: {
          productId: li.productId,
          type: "OUT",
          quantity: -li.quantity,
          packQty: li.packQty ? -li.packQty : null,
          reason: `Order ${orderNumber}`,
          orderId: created.id,
          createdById: userId,
        },
      });
    }
    return created;
  });
}

module.exports = { OrderError, priceOrder, createOrder };
