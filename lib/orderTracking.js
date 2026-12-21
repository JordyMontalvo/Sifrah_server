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

/**
 * Unidades recogidas de un producto (products[i].picked, que registra el
 * admin). Un pedido marcado como entregado cuenta como recogido por completo.
 */
function pickedUnits(product, order) {
  const ordered = orderedUnits(product);
  if (order && order.delivered === true) return ordered;
  const picked = Math.floor(Number(product && product.picked) || 0);
  return Math.min(Math.max(picked, 0), ordered);
}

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
  const total = products.reduce((sum, p) => sum + orderedUnits(p), 0);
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
  pickedUnits,
  isPickupOrder,
  pickupProgress,
  officeChangeBlockReason,
};
