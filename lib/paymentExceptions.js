// Casos excepcionales de un pago pendiente: el importe que ingresó no coincide
// con el que correspondía pagar.
//
// `received_payment` guarda el importe real del pago declarado y
// `extra_payments`, los pagos complementarios. El total del pedido, los puntos,
// el saldo y las ventas no cambian: un excedente solo queda por regularizar.
//
// `payment_rev` sube con cada registro y forma parte del filtro al guardar: dos
// personas con el mismo pedido abierto no registran el mismo pago dos veces.

const MAX_AMOUNT = 100000;
const MAX_EXTRA = 10;
const STALE = "El pago cambió mientras lo tenías abierto. Revisa los datos actualizados.";

const cents = (n) => Math.round((Number(n) || 0) * 100);
const paymentRev = (doc) => Number(doc && doc.payment_rev) || 0;
const extrasOf = (doc) => (Array.isArray(doc.extra_payments) ? doc.extra_payments : []);
const receivedOf = (doc) =>
  doc.received_payment && typeof doc.received_payment.amount === "number" ? doc.received_payment : null;

/** Compara lo que correspondía pagar por fuera con lo que realmente ingresó. */
function reconcile(doc, breakdown) {
  const due = cents(breakdown.external);
  if (!due) return { received: 0, missing: 0, excess: 0, exceptional: false };
  const real = receivedOf(doc);
  const received = (real ? cents(real.amount) : due) + extrasOf(doc).reduce((sum, p) => sum + cents(p.amount), 0);
  return {
    received: received / 100,
    missing: Math.max(0, due - received) / 100,
    excess: Math.max(0, received - due) / 100,
    exceptional: !!real || extrasOf(doc).length > 0,
  };
}

/** Cada medio externo con su importe: el pago declarado y los complementarios. */
function externalParts(doc, breakdown, channel) {
  if (!cents(breakdown.external)) return [];
  const real = receivedOf(doc);
  return [
    { id: null, channel, amount: real ? real.amount : breakdown.external },
    ...extrasOf(doc).map((p) => ({
      id: p.id, channel: p.channel, amount: p.amount, reference: p.reference || "", office: p.office || null, support: p.support || "",
    })),
  ];
}

/** Importe en soles con dos decimales como máximo; null si no es válido. */
function parseAmount(value) {
  const n = typeof value === "number" ? value : /^\d+(\.\d{1,2})?$/.test(String(value || "").trim()) ? Number(value) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > MAX_AMOUNT || Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return null;
  return Math.round(n * 100) / 100;
}

function blockReason(doc, breakdown, rev) {
  if (!["pending", "verified", null, undefined].includes(doc.status)) return "Solo se puede registrar en un pago pendiente.";
  if (breakdown.mode === "unknown") return "Este pedido no guardó cuánto saldo usó: no se puede conciliar el importe.";
  if (!cents(breakdown.external)) return "Este pedido no tiene un pago externo.";
  if (Number(rev) !== paymentRev(doc)) return STALE;
  return "";
}

async function save(Model, doc, update) {
  const previous = await Model.findOneAndUpdate(
    {
      id: doc.id,
      status: { $in: ["pending", "verified", null] },
      review_lock: { $exists: false },
      payment_rev: paymentRev(doc) || { $in: [null, 0] },
    },
    { ...update, $inc: { payment_rev: 1 } }
  );
  return !!previous;
}

async function registerReceived(Model, doc, breakdown, { amount, reason, rev, adminId }) {
  const blocked = blockReason(doc, breakdown, rev);
  if (blocked) return { error: blocked };
  const value = parseAmount(amount);
  if (value === null) return { error: "Indica un importe válido, con dos decimales como máximo." };
  if (!reason) return { error: "Indica el motivo del registro." };
  const real = receivedOf(doc);
  const before = real ? real.amount : breakdown.external;
  if (cents(before) === cents(value)) return { error: "El importe es igual al que ya figura en el pedido." };

  const received_payment = { amount: value, reason, date: new Date(), admin_id: adminId };
  if (!(await save(Model, doc, { $set: { received_payment } }))) return { error: STALE };
  const { missing, excess } = reconcile({ ...doc, received_payment }, breakdown);
  return { log: { action: "register_received", reason, state_before: { amount: before }, state_after: { amount: value, missing, excess } } };
}

/**
 * Suma otro pago al declarado. Si todavía no consta cuánto ingresó en el primero,
 * `received` lo indica y se guarda en la misma operación.
 */
async function addExtraPayment(Model, doc, breakdown, { payment, received, reason, rev, adminId }) {
  const blocked = blockReason(doc, breakdown, rev);
  if (blocked) return { error: blocked };
  const first = receivedOf(doc) ? null : parseAmount(received);
  if (!receivedOf(doc) && first === null) return { error: "Indica cuánto se recibió en el primer pago." };
  if (extrasOf(doc).length >= MAX_EXTRA) return { error: "El pedido ya tiene demasiados pagos complementarios." };

  const extra = { ...payment, reason, date: new Date(), admin_id: adminId };
  const set = first === null ? {} : {
    received_payment: { amount: first, reason: "Registrado junto con el pago complementario", date: new Date(), admin_id: adminId },
  };
  const update = { $push: { extra_payments: extra }, ...(first === null ? {} : { $set: set }) };
  if (!(await save(Model, doc, update))) return { error: STALE };
  const { missing, excess } = reconcile({ ...doc, ...set, extra_payments: [...extrasOf(doc), extra] }, breakdown);
  const { channel, amount, reference, office } = extra;
  return {
    log: {
      action: "add_extra_payment", reason,
      state_after: { channel, amount, reference, office, missing, excess, ...(first === null ? {} : { first }) },
    },
  };
}

/** Retira un complemento registrado por error; queda en el historial. */
async function removeExtraPayment(Model, doc, breakdown, { extraId, reason, rev }) {
  const blocked = blockReason(doc, breakdown, rev);
  if (blocked) return { error: blocked };
  const extra = extrasOf(doc).find((p) => p.id === extraId);
  if (!extra) return { error: STALE };
  if (!reason) return { error: "Indica el motivo." };
  if (!(await save(Model, doc, { $pull: { extra_payments: { id: extraId } } }))) return { error: STALE };
  return { log: { action: "remove_extra_payment", reason, state_before: extra } };
}

module.exports = { reconcile, externalParts, parseAmount, paymentRev, extrasOf, blockReason, registerReceived, addExtraPayment, removeExtraPayment };
