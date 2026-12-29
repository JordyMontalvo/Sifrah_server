// Mis compras (oficina del socio): código de pedido, avance del recojo por
// unidades y regla del único cambio de sede. Sirve a recompras (activations)
// y afiliaciones (affiliations); ambas comparten el correlativo de códigos.

const ORDER_CODE_PREFIX = "SF-";
const ORDER_COUNTER_ID = "orders";

/** 8421 -> "SF-08421" (5 dígitos como mínimo). */
function formatOrderCode(n) {
  return `${ORDER_CODE_PREFIX}${String(Math.max(0, Number(n) || 0)).padStart(5, "0")}`;
}

async function nextOrderCode(Counter) {
  const previous = await Counter.findOneAndUpdate(
    { _id: ORDER_COUNTER_ID },
    { $inc: { seq: 1 } },
    { upsert: true }
  );
  return formatOrderCode(((previous && Number(previous.seq)) || 0) + 1);
}

/**
 * Devuelve el código del pedido y, si aún no tiene, le asigna uno.
 * La escritura solo ocurre si el pedido sigue sin código, así dos lecturas
 * simultáneas no le dan dos códigos distintos. El código no cambia nunca
 * (tampoco al cambiar de sede).
 */
async function ensureOrderCode(Model, doc, Counter) {
  if (!doc || doc.order_code) return doc && doc.order_code;
  const code = await nextOrderCode(Counter);
  const previous = await Model.findOneAndUpdate(
    { id: doc.id, order_code: { $exists: false } },
    { $set: { order_code: code } }
  );
  if (previous) return code;
  // Otra petición se adelantó: usar el código que quedó guardado
  const fresh = await Model.findOne({ id: doc.id });
  return (fresh && fresh.order_code) || code;
}

/** Unidades pedidas de un producto (las líneas en 0 no cuentan). */
function orderedUnits(product) {
  const n = Math.floor(Number(product && product.total) || 0);
  return n > 0 ? n : 0;
}

/** Contenido del pack guardado al comprar; vacío en productos sueltos y pedidos antiguos. */
function packContents(product) {
  return ((product && Array.isArray(product.contents) && product.contents) || []).filter(
    (c) => c && Math.floor(Number(c.quantity)) > 0
  );
}

/**
 * Lo que se entrega físicamente por una línea del pedido. Un pack con contenido
 * registrado se desglosa: `part` es la posición dentro de `contents`.
 * Sin contenido registrado, la línea se entrega tal como se compró.
 * Un pedido marcado como entregado cuenta como recogido por completo.
 */
function physicalUnits(product, order) {
  const units = orderedUnits(product);
  if (!units) return [];
  const row = (item, quantity, part) => {
    const picked = Math.floor(Number(item.picked) || 0);
    return {
      part,
      id: item.id,
      name: item.name || "Producto",
      quantity,
      picked: order && order.delivered === true ? quantity : Math.min(Math.max(picked, 0), quantity),
    };
  };
  const contents = packContents(product);
  return contents.length
    ? contents.map((c, part) => row(c, Math.floor(Number(c.quantity)) * units, part))
    : [row(product, units, null)];
}

const addUp = (rows, key) => rows.reduce((sum, r) => sum + r[key], 0);
const physicalOrdered = (product) => addUp(physicalUnits(product), "quantity");
const pickedUnits = (product, order) => addUp(physicalUnits(product, order), "picked");

function isPickupOrder(order) {
  const method = order && order.delivery_info && order.delivery_info.method;
  if (method) return method !== "delivery";
  return Boolean(order && order.office);
}

/**
 * Avance del recojo contado en unidades.
 * state: "unavailable" (pago no aprobado), "pending" (0 recogidas),
 *        "partial" o "complete".
 */
function pickupProgress(order) {
  const products = ((order && order.products) || []).filter((p) => orderedUnits(p) > 0);
  const total = products.reduce((sum, p) => sum + physicalOrdered(p), 0);
  const picked = products.reduce((sum, p) => sum + pickedUnits(p, order), 0);

  let state = "pending";
  if (!order || order.status !== "approved") state = "unavailable";
  else if (order.delivered === true || (total > 0 && picked >= total)) state = "complete";
  else if (picked > 0) state = "partial";

  return { total, picked, state };
}

/**
 * Por qué no se puede cambiar de sede ("" si se puede). Regla: pedido de
 * recojo, aprobado, con 0 unidades recogidas y sin haber usado su único cambio.
 */
function officeChangeBlockReason(order) {
  if (!order) return "Pedido no encontrado.";
  if (!isPickupOrder(order)) return "El pedido no es de recojo en sede.";
  if (order.status !== "approved") return "El pedido aún no está aprobado.";
  if (order.office_changed === true) return "El pedido ya usó su único cambio de sede.";
  const { picked, state } = pickupProgress(order);
  if (picked > 0 || state === "complete") return "Ya se recogió al menos una unidad del pedido.";
  return "";
}

module.exports = {
  formatOrderCode,
  nextOrderCode,
  ensureOrderCode,
  orderedUnits,
  packContents,
  physicalUnits,
  physicalOrdered,
  pickedUnits,
  isPickupOrder,
  pickupProgress,
  officeChangeBlockReason,
};
