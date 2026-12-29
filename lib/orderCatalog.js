// Lo que valía el catálogo al momento de la compra: contenido de cada pack y
// costo de los productos. Se guarda una vez, al registrar el pedido, para que
// un cambio posterior en el catálogo no altere las ventas anteriores.
//
// El contenido queda en la línea del pedido (`products[i].contents`). El costo
// va en `order_costs`, nunca en el pedido ni en el producto: esos documentos
// se envían a la aplicación del socio.

const { orderedUnits } = require("./orderTracking");
const { isPromotionProduct } = require("./productCatalog");

const byId = (list) => new Map(list.map((x) => [String(x.id), x]));
const validItems = (items) =>
  (Array.isArray(items) ? items : []).filter((c) => c && c.id != null && Number.isInteger(c.quantity) && c.quantity > 0);

/**
 * Costo de una unidad vendida. El de un pack sale de sus productos; si falta
 * el costo de uno, el del pack no se conoce (null), no se completa con cero.
 */
function unitCost(product, costs) {
  const cost = (id) => {
    const c = costs.get(String(id));
    return c && typeof c.cost === "number" ? c.cost : null;
  };
  const items = isPromotionProduct(product) ? validItems(product.pack_items) : [];
  if (!items.length) return cost(product.id);
  let sum = 0;
  for (const item of items) {
    const c = cost(item.id);
    if (c === null) return null;
    sum += c * item.quantity;
  }
  return Math.round(sum * 100) / 100;
}

async function snapshot({ Product, ProductCost, OrderCost }, Model, orderId) {
  const order = await Model.findOne({ id: orderId });
  const lines = (order && order.products) || [];
  const [catalogList, costList] = await Promise.all([Product.find({}), ProductCost.find({})]);
  const catalog = byId(catalogList);
  const costs = byId(costList);

  const set = {};
  const unset = {};
  const orderCosts = {};
  lines.forEach((line, i) => {
    // Nunca se aceptan estos datos desde la petición de compra
    if ("contents" in line) unset[`products.${i}.contents`] = "";
    if ("picked" in line) unset[`products.${i}.picked`] = "";
    const product = catalog.get(String(line.id));
    if (!product || !orderedUnits(line)) return;

    if (!line.name && product.name) set[`products.${i}.name`] = product.name;
    const cost = unitCost(product, costs);
    if (cost !== null) orderCosts[i] = cost;
    if (!isPromotionProduct(product)) return;

    const items = validItems(product.pack_items);
    if (items.length) {
      delete unset[`products.${i}.contents`];
      set[`products.${i}.contents`] = items.map((c) => ({
        id: c.id,
        name: (catalog.get(String(c.id)) || {}).name || c.name || "Producto",
        quantity: c.quantity,
      }));
    }
    if (product.code) set[`products.${i}.code`] = product.code;
    set[`products.${i}.is_promotion`] = true;
  });

  const update = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;
  if (Object.keys(update).length) await Model.findOneAndUpdate({ id: orderId }, update);
  if (Object.keys(orderCosts).length) await OrderCost.insert({ order_id: orderId, date: new Date(), lines: orderCosts });
}

/** El pedido ya está registrado: un fallo aquí no debe hacer fallar la compra. */
async function snapshotOrder(db, Model, orderId) {
  try {
    await snapshot(db, Model, orderId);
  } catch (e) {
    console.error("[orderCatalog]", orderId, e);
  }
}

module.exports = { snapshotOrder, unitCost, validItems };
