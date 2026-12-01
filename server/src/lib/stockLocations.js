// Stock per storage area. A product's stockQty / packStock are the totals; StockLocation rows say how
// much of that is in each area, and whatever is left over is "not placed".
//
// When the totals change, the areas follow:
//   - stock coming in goes to the area given, else the product's main area (Product.storageAreaId),
//     else it stays "not placed";
//   - stock going out comes from the area given, else first from what isn't placed, then the main
//     area, then the other areas in the order of the storage area list.
// These functions take the transaction client so they run in the same transaction as the change.

const round2 = (n) => Math.round(Number(n) * 100) / 100;

async function load(tx, productId) {
  const product = await tx.product.findUnique({ where: { id: productId }, select: { id: true, name: true, stockQty: true, packStock: true, storageAreaId: true, unit: true, packUnit: true } });
  const locs = await tx.stockLocation.findMany({ where: { productId }, include: { storageArea: { select: { sortOrder: true } } } });
  const state = new Map(locs.map((l) => [l.storageAreaId, { qty: Number(l.qty), pack: Number(l.packQty), sort: l.storageArea.sortOrder, exists: true }]));
  return { product, state };
}

async function save(tx, productId, state) {
  for (const [storageAreaId, l] of state) {
    if (l.qty <= 0 && l.pack <= 0) {
      if (l.exists) await tx.stockLocation.deleteMany({ where: { productId, storageAreaId } });
      continue;
    }
    await tx.stockLocation.upsert({
      where: { productId_storageAreaId: { productId, storageAreaId } },
      update: { qty: round2(l.qty), packQty: round2(l.pack) },
      create: { productId, storageAreaId, qty: round2(l.qty), packQty: round2(l.pack) },
    });
  }
}

const placed = (state, key) => round2([...state.values()].reduce((s, l) => s + l[key], 0));

// Call right after a product's totals changed by (qtyDelta, packDelta).
async function shiftLocations(tx, productId, qtyDelta, packDelta, areaId = null) {
  const dq = round2(qtyDelta || 0);
  const dp = round2(packDelta || 0);
  if (!dq && !dp) return;
  const { product, state } = await load(tx, productId);
  const ensure = (id) => {
    if (!state.has(id)) state.set(id, { qty: 0, pack: 0, sort: 0, exists: false });
    return state.get(id);
  };

  const apply = (key, delta, newTotal) => {
    if (!delta) return;
    if (delta > 0) {
      const target = areaId || product.storageAreaId;
      if (target) ensure(target)[key] = round2(ensure(target)[key] + delta);
      return;
    }
    let need = -delta;
    const oldTotal = newTotal - delta;
    if (areaId) {
      const l = ensure(areaId);
      const take = Math.min(l[key], need);
      l[key] = round2(l[key] - take);
      need = round2(need - take);
    } else {
      const unplaced = Math.max(0, round2(oldTotal - placed(state, key)));
      need = round2(need - Math.min(unplaced, need));
    }
    if (need > 0) {
      const order = [...state.entries()].sort(([a, x], [b, y]) => (a === product.storageAreaId ? -1 : b === product.storageAreaId ? 1 : x.sort - y.sort));
      for (const [, l] of order) {
        if (need <= 0) break;
        const take = Math.min(l[key], need);
        l[key] = round2(l[key] - take);
        need = round2(need - take);
      }
    }
    // never more in the areas than there is in total
    let over = round2(placed(state, key) - newTotal);
    for (const l of state.values()) {
      if (over <= 0) break;
      const take = Math.min(l[key], over);
      l[key] = round2(l[key] - take);
      over = round2(over - take);
    }
  };
  apply("qty", dq, Number(product.stockQty));
  apply("pack", dp, Number(product.packStock));
  await save(tx, productId, state);
}

// How much of a product sits in one area (or, with areaId null, isn't placed anywhere)
async function availableIn(tx, productId, areaId) {
  const { product, state } = await load(tx, productId);
  if (areaId) {
    const l = state.get(areaId);
    return { qty: l ? l.qty : 0, pack: l ? l.pack : 0, product };
  }
  return { qty: Math.max(0, round2(Number(product.stockQty) - placed(state, "qty"))), pack: Math.max(0, round2(Number(product.packStock) - placed(state, "pack"))), product };
}

// Moves stock from one area to another (null = not placed). The totals don't change.
async function transfer(tx, productId, fromId, toId, qty, pack) {
  const q = round2(qty || 0);
  const p = round2(pack || 0);
  const { state } = await load(tx, productId);
  const ensure = (id) => {
    if (!state.has(id)) state.set(id, { qty: 0, pack: 0, sort: 0, exists: false });
    return state.get(id);
  };
  if (fromId) {
    const l = ensure(fromId);
    l.qty = round2(l.qty - q);
    l.pack = round2(l.pack - p);
  }
  if (toId) {
    const l = ensure(toId);
    l.qty = round2(l.qty + q);
    l.pack = round2(l.pack + p);
  }
  await save(tx, productId, state);
}

// Everything of a product in one area (or nowhere, with areaId null): used when organizing
async function placeAll(tx, productId, areaId) {
  const { product, state } = await load(tx, productId);
  for (const l of state.values()) {
    l.qty = 0;
    l.pack = 0;
  }
  if (areaId) {
    if (!state.has(areaId)) state.set(areaId, { qty: 0, pack: 0, sort: 0, exists: false });
    Object.assign(state.get(areaId), { qty: Number(product.stockQty), pack: Number(product.packStock) });
  }
  await save(tx, productId, state);
}

module.exports = { shiftLocations, availableIn, transfer, placeAll };
