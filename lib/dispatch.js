// Despachos: entregas por producto, envío por delivery y cambio de sede.
//
// El stock se descuenta al APROBAR el pedido. Registrar una entrega no lo
// vuelve a descontar; cambiar de sede lo pasa de una sede a la otra.
//
// `dispatch_rev` sube con cada operación y forma parte del filtro al guardar:
// dos personas con el mismo pedido abierto no pueden registrar lo mismo dos veces.

const { physicalUnits, packContents, isPickupOrder, pickupProgress } = require("./orderTracking");

const STALE = "El pedido cambió mientras lo tenías abierto. Revisa los datos actualizados.";

const revOf = (doc) => Number(doc && doc.dispatch_rev) || 0;

/** Solo coincide si el pedido sigue tal como se leyó. */
function unchanged(doc) {
  return {
    id: doc.id,
    status: "approved",
    office: doc.office == null ? null : doc.office,
    delivered: { $ne: true },
    dispatch_rev: revOf(doc) || { $in: [null, 0] },
  };
}

function blockReason(doc, rev) {
  if (doc.status !== "approved") return "El pedido no está liberado: falta aprobar el pago.";
  if (Number(rev) !== revOf(doc)) return STALE;
  if (pickupProgress(doc).state === "complete") return "El pedido ya se entregó por completo.";
  return "";
}

/**
 * items: [{ index, part, id, quantity }]. index es la posición en doc.products
 * y part, en los packs desglosados, la del producto dentro del pack.
 */
async function registerDelivery(Model, doc, { items, rev, reason, adminId }) {
  const blocked = blockReason(doc, rev);
  if (blocked) return { error: blocked };
  const explicitDelivery = doc.delivery_info && doc.delivery_info.method === "delivery";
  if (explicitDelivery && !doc.shipment) return { error: "Registra primero el envío." };

  const wanted = Array.isArray(items) ? items : [];
  const set = {};
  const delivered = [];
  const handed = new Map();
  for (const item of wanted) {
    const index = item && item.index;
    const quantity = item && item.quantity;
    if (!Number.isInteger(index) || !Number.isInteger(quantity) || quantity < 0) return { error: "Las cantidades deben ser números enteros." };
    if (quantity === 0) continue;
    const part = item.part == null ? null : item.part;
    const unit = physicalUnits(doc.products[index], doc).find((u) => u.part === part);
    const key = `${index}.${part}`;
    if (!unit || String(unit.id) !== String(item.id) || handed.has(key)) return { error: STALE };
    handed.set(key, quantity);
    const pending = unit.quantity - unit.picked;
    if (quantity > pending) return { error: `Solo quedan ${pending} unidades pendientes de ${unit.name}.` };
    set[part === null ? `products.${index}.picked` : `products.${index}.contents.${part}.picked`] = unit.picked + quantity;
    delivered.push({ id: unit.id, name: unit.name, quantity });
  }
  if (!delivered.length) return { error: "Indica al menos una unidad entregada." };

  const before = pickupProgress(doc);
  const picked = before.picked + delivered.reduce((sum, d) => sum + d.quantity, 0);
  const partial = picked < before.total;
  if (partial && !reason) return { error: "Quedan unidades pendientes: indica el motivo de la entrega parcial." };
  if (!partial) Object.assign(set, { delivered: true, delivered_at: new Date(), delivered_by: adminId });

  const previous = await Model.findOneAndUpdate(unchanged(doc), { $set: set, $inc: { dispatch_rev: 1 } });
  if (!previous) return { error: STALE };
  const pending = (doc.products || [])
    .flatMap((p, index) => physicalUnits(p, doc).map((u) => ({ name: u.name, quantity: u.quantity - u.picked - (handed.get(`${index}.${u.part}`) || 0) })))
    .filter((u) => u.quantity > 0);
  return {
    log: {
      action: "register_delivery",
      ...(partial ? { reason } : {}),
      state_before: { picked: before.picked },
      state_after: { items: delivered, pending, picked, total: before.total, office: doc.office || null },
    },
  };
}

/** Registra o corrige operador y guía. Enviado no significa recibido. */
async function registerShipment(Model, doc, { operator, tracking, rev, adminId }) {
  const reason = blockReason(doc, rev);
  if (reason) return { error: reason };
  if (isPickupOrder(doc)) return { error: "El pedido es de recojo en sede." };
  if (!operator) return { error: "Indica el operador logístico." };

  const shipment = { operator, tracking, date: new Date(), admin_id: adminId };
  const previous = await Model.findOneAndUpdate(unchanged(doc), { $set: { shipment }, $inc: { dispatch_rev: 1 } });
  if (!previous) return { error: STALE };
  const ref = (s) => (s ? { operator: s.operator, tracking: s.tracking } : null);
  return { log: { action: "register_shipment", state_before: ref(doc.shipment), state_after: ref(shipment) } };
}

/**
 * Pasa el stock ya descontado del pedido de una sede a otra. Mismo criterio que
 * la aprobación: por posición del producto en el pedido.
 */
async function moveOfficeStock(Office, products, fromId, toId) {
  const items = products || [];
  if (!items.length) return;
  const from = fromId ? await Office.findOne({ id: fromId }) : null;
  const to = await Office.findOne({ id: toId });

  if (from && Array.isArray(from.products)) {
    items.forEach((p, i) => {
      if (from.products[i]) from.products[i].total += Number(p.total) || 0;
    });
    await Office.update({ id: fromId }, { products: from.products });
  }
  if (to && Array.isArray(to.products)) {
    items.forEach((p, i) => {
      if (to.products[i]) to.products[i].total -= Number(p.total) || 0;
    });
    await Office.update({ id: toId }, { products: to.products });
  }
}

/**
 * Cambio de sede hecho por un administrador, solo antes del primer recojo.
 * No usa ni depende del único cambio que el socio puede hacer en Mis compras.
 */
async function changePickupOffice(Model, Office, doc, { officeId, reason, rev }) {
  const blocked = blockReason(doc, rev);
  if (blocked) return { error: blocked };
  if (!isPickupOrder(doc)) return { error: "El pedido es de delivery: no tiene sede de recojo." };
  if (pickupProgress(doc).picked > 0) return { error: "Este pedido ya registra una entrega. El cambio de sede está bloqueado." };
  if (!reason) return { error: "Indica el motivo del cambio." };
  if (!officeId || String(officeId) === String(doc.office)) return { error: "Elige una sede distinta a la actual." };
  const office = await Office.findOne({ id: officeId, active: { $ne: false } });
  if (!office) return { error: "La sede elegida no está disponible." };

  const set = { office: office.id };
  // La tienda externa copia los datos de la sede dentro del pedido
  if (doc.delivery_info && doc.delivery_info.office_id) {
    set["delivery_info.office_id"] = office.id;
    set["delivery_info.office_name"] = office.name || "";
    set["delivery_info.office_address"] = office.address || "";
    set["delivery_info.office_phone"] = office.phone || "";
  }
  const previous = await Model.findOneAndUpdate(unchanged(doc), { $set: set, $inc: { dispatch_rev: 1 } });
  if (!previous) return { error: STALE };
  await moveOfficeStock(Office, doc.products, doc.office, office.id);
  return { log: { action: "change_office", reason, state_before: { office: doc.office || null }, state_after: { office: office.id } } };
}

/** «Entregado» marcado o desmarcado en las pestañas anteriores, con su registro. */
async function setDelivered(Model, AuditLog, lib, doc, delivered, { collection, adminId }) {
  if ((doc.delivered === true) === delivered) return;
  const set = { delivered };
  if (delivered) Object.assign(set, { delivered_at: new Date(), delivered_by: adminId });
  // Si todas las unidades constaban como entregadas, desmarcar las devuelve a pendientes
  else if (pickupProgress({ ...doc, delivered: false }).state === "complete") {
    (doc.products || []).forEach((p, i) => {
      if (p.picked) set[`products.${i}.picked`] = 0;
      packContents(p).forEach((c, part) => {
        if (c.picked) set[`products.${i}.contents.${part}.picked`] = 0;
      });
    });
  }
  await Model.findOneAndUpdate({ id: doc.id }, { $set: set, $inc: { dispatch_rev: 1 } });
  await lib.createAuditLog(AuditLog, {
    collection,
    action: delivered ? "check_delivered" : "uncheck_delivered",
    target_id: doc.id,
    user_id: doc.userId,
    admin_id: adminId,
  });
}

module.exports = { revOf, registerDelivery, registerShipment, moveOfficeStock, changePickupOffice, setDelivered };
