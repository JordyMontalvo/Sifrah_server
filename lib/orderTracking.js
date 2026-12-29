// Mis compras (oficina del socio): código de pedido, avance del recojo por
// unidades y regla del único cambio de sede. Sirve a recompras (activations)
// y afiliaciones (affiliations); ambas comparten el correlativo de códigos.

/** SF-26-000029: año de registro (hora de Lima) y correlativo de ese año. */
const ORDER_CODE = /^SF-\d{2}-\d{6,}$/;
const LIMA_OFFSET_MS = 5 * 60 * 60 * 1000; // Perú no cambia de horario

const orderYear = (date) => new Date(new Date(date).getTime() - LIMA_OFFSET_MS).getUTCFullYear();

/** Seis dígitos como mínimo; después de 999999 continúa sin límite. */
const formatOrderCode = (year, n) => `SF-${String(year).slice(-2)}-${String(n).padStart(6, "0")}`;

/**
 * Marca en `counters` que los pedidos antiguos ya tienen el código anual. Hasta
 * entonces las compras siguen con el correlativo anterior (SF-02751): así no
 * toman números que les tocan a pedidos más antiguos.
 */
const ANNUAL_CODES_ID = "orders-annual";
const LEGACY_COUNTER_ID = "orders";

/** Un contador por año, común a todos los tipos de pedido. */
const orderCounterId = (year) => `orders-${year}`;

/**
 * Código para un pedido que se registra en `date`. El incremento es atómico:
 * dos compras simultáneas no reciben el mismo número.
 */
async function nextOrderCode(Counter, date = new Date()) {
  const year = orderYear(date);
  const annual = !!(await Counter.findOne({ _id: ANNUAL_CODES_ID }));
  const _id = annual ? orderCounterId(year) : LEGACY_COUNTER_ID;
  const take = () => Counter.findOneAndUpdate({ _id }, { $inc: { seq: 1 } }, { upsert: true });
  let previous;
  try {
    previous = await take();
  } catch (e) {
    // Las dos primeras compras del año pueden crear el contador a la vez
    if (e.code !== 11000) throw e;
    previous = await take();
  }
  const n = ((previous && Number(previous.seq)) || 0) + 1;
  return annual ? formatOrderCode(year, n) : `SF-${String(n).padStart(5, "0")}`;
}

/** Condiciones para buscar un pedido por su código, el actual o el anterior. */
function orderCodeSearch(text) {
  const rx = { $regex: String(text).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  return [{ order_code: rx }, { order_code_previous: rx }];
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
  ORDER_CODE,
  ANNUAL_CODES_ID,
  orderYear,
  formatOrderCode,
  orderCounterId,
  nextOrderCode,
  orderCodeSearch,
  orderedUnits,
  packContents,
  physicalUnits,
  physicalOrdered,
  pickedUnits,
  isPickupOrder,
  pickupProgress,
  officeChangeBlockReason,
};
