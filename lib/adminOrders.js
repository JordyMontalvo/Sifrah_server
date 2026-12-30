// Gestión de pedidos (admin): normaliza afiliaciones, recompras, canjes de Bono
// Ahorro y ventas de tienda a una misma forma. Solo lee y transforma: los
// pedidos siguen viviendo en `affiliations` y `activations`, sin copias.

const crypto = require("crypto");
const { proofText } = require("./proof");
const { orderedUnits, packContents, physicalUnits, physicalOrdered, pickedUnits, isPickupOrder, pickupProgress } = require("./orderTracking");

const KINDS = ["affiliation", "activation", "savings", "store"];
const EPS = 0.0001;

const num = (v) => Number(v) || 0;

/** Filtro de cada tipo; los mismos criterios que usan las pestañas actuales. */
function kindFilter(kind) {
  if (kind === "affiliation") return {};
  if (kind === "savings") return { order_type: "savings_bonus" };
  if (kind === "store") return { channel: "shared_store", order_type: { $ne: "savings_bonus" } };
  return { order_type: { $ne: "savings_bonus" }, channel: { $ne: "shared_store" } };
}

function kindOfActivation(doc) {
  if (doc.order_type === "savings_bonus") return "savings";
  if (doc.channel === "shared_store") return "store";
  return "activation";
}

/** `verified` es un estado histórico que equivale a pendiente. */
function orderStatus(doc) {
  const s = String((doc && doc.status) || "pending").toLowerCase();
  return s === "verified" ? "pending" : s;
}

function orderTotal(kind, doc) {
  return kind === "affiliation" ? num(doc.plan && doc.plan.amount) : num(doc.price);
}

function orderPoints(kind, doc) {
  return kind === "affiliation"
    ? num(doc.plan && doc.plan.affiliation_points)
    : num(doc.points);
}

/** Separa saldo interno, Bono Ahorro y dinero externo. */
function paymentBreakdown(kind, doc) {
  const total = orderTotal(kind, doc);
  const amounts = Array.isArray(doc.amounts) && doc.amounts.length >= 3 ? doc.amounts.map(num) : null;
  let balance = 0;
  let bonus = 0;
  let external = 0;
  let unknown = false;

  if (kind === "savings") {
    const pb = doc.payment_breakdown;
    if (pb && !pb.legacy_missing_amounts) {
      bonus = num(pb.paid_savings != null ? pb.paid_savings : pb.paid_balance != null ? pb.paid_balance : total);
      external = num(pb.due);
    } else if (doc.pay_method !== "savings_bonus" && amounts && amounts.some((n) => n > 0)) {
      bonus = amounts[0] + amounts[1];
      external = amounts[2];
    } else {
      bonus = total;
    }
  } else if (amounts) {
    balance = amounts[0] + amounts[1];
    external = amounts[2];
  } else if (doc.use_balance === true) {
    unknown = true; // histórico: usó saldo pero no quedó guardado cuánto
  } else {
    external = total;
  }

  let mode = "external";
  if (unknown) mode = "unknown";
  else if (bonus > EPS) mode = external > EPS ? "bonus_mixed" : "bonus";
  else if (balance > EPS) mode = external > EPS ? "mixed" : "balance";

  return { total, balance, bonus, external, mode };
}

/**
 * Canal legible. `bank` es texto libre en los históricos, por eso se agrupa.
 * `methods`: medios configurados en Medios de pago; algunos pedidos guardaron su id.
 */
function paymentChannel(doc, breakdown, methods = []) {
  if (breakdown.mode === "bonus") return "Bono Ahorro";
  if (breakdown.mode === "balance") return "Saldo";
  const pm = String(doc.pay_method || "").toLowerCase();
  if (pm === "cash") return "Efectivo";
  if (pm === "credit-card") return "Tarjeta";
  const chosen = methods.find((m) => m.id && String(m.id) === String(doc.bank || "").trim());
  const text = `${(doc.bank_info && doc.bank_info.name) || ""} ${doc.bank || ""} ${(chosen && chosen.banco) || ""} ${pm}`.toLowerCase();
  if (text.includes("yape")) return "Yape";
  if (text.includes("plin")) return "Plin";
  if (text.includes("interbank")) return "Interbank";
  if (text.includes("bcp")) return "BCP";
  if (text.includes("bbva")) return "BBVA";
  if (text.includes("scotiabank")) return "Scotiabank";
  if (text.includes("banbif")) return "BanBif";
  if (text.includes("pichincha")) return "Pichincha";
  if (/naci[oó]n/.test(text)) return "Banco de la Nación";
  if (text.includes("izi") || text.includes("visa") || /\bpos\b/.test(text)) return "Tarjeta";
  if (text.includes("efectivo")) return "Efectivo";
  const configured = methods.find((m) => plain(m.banco) && plain(text).includes(plain(m.banco)));
  if (configured) return String(configured.banco).trim();
  return pm === "bank" ? "Banco (sin especificar)" : "Sin especificar";
}

/**
 * Medios que se pueden elegir: los activos en Medios de pago y la tarjeta, que
 * se cobra por Izipay en la tienda y no se configura ahí.
 */
function channelNames(methods) {
  const configured = methods
    .filter((m) => m.active !== false)
    .map((m) => paymentChannel({ pay_method: "bank", bank: m.banco }, { mode: "external" }, methods))
    .filter((name) => name !== "Banco (sin especificar)");
  return [...new Set([...configured, "Tarjeta"])];
}

function deliveryState(doc) {
  const method = isPickupOrder(doc) ? "pickup" : "delivery";
  const progress = pickupProgress({ ...doc, status: orderStatus(doc) });
  // Enviado pero sin ninguna unidad recibida todavía
  if (method === "delivery" && progress.state === "pending" && doc.shipment) progress.state = "transit";
  return { method, ...progress };
}

function productLines(doc) {
  return (doc.products || [])
    .map((p, index) => ({ p, index }))
    .filter(({ p }) => orderedUnits(p) > 0)
    .map(({ p, index }) => {
      const quantity = orderedUnits(p);
      return {
        index,
        id: p.id,
        name: p.name || "Producto",
        quantity,
        units: physicalOrdered(p),
        picked: pickedUnits(p, doc),
        price: num(p.price),
        subtotal: num(p.price) * quantity,
        points: num(p.points),
        points_total: num(p.points) * quantity,
        is_promotion: isPromotionLine(p),
        content: isPromotionLine(p) ? promotionContent(p) : [],
      };
    });
}

/** Lo que se entrega físicamente, con los packs desglosados en sus productos. */
function deliveryLines(doc) {
  return (doc.products || []).flatMap((p, index) =>
    physicalUnits(p, doc).map((u) => ({ index, ...u, pack: u.part === null ? "" : p.name || "Promoción" }))
  );
}

const plain = (v) =>
  String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();

/** Los históricos no tienen la marca de promoción: se reconocen por tipo o nombre. */
function isPromotionLine(p) {
  return (
    p.is_promotion === true ||
    p.catalog_type === "promotion" ||
    plain(p.type).startsWith("promocion") ||
    /\bpromo(cion)?\b/.test(plain(p.name))
  );
}

/**
 * Contenido por pack: el registrado al comprar o, en ventas anteriores a ese
 * registro, el texto de la descripción o del nombre.
 */
function promotionContent(p) {
  const contents = packContents(p);
  if (contents.length) return contents.map((c) => `${c.quantity} × ${c.name}`);
  const text = [p.description, p.name].map((v) => String(v || "").trim()).find((v) => v.includes("+"));
  return text ? text.split("+").map((v) => v.trim()).filter(Boolean) : [];
}

/**
 * Ventas por promoción a partir de pedidos ya filtrados. El mismo producto se
 * reutilizó para promociones distintas, así que nombre, precio, puntos y
 * contenido guardados en cada pedido definen la versión.
 * `costs`: Map de id de pedido a costo por línea; sin él no se calcula costo.
 */
function promotionSales(orders, costs = null) {
  const groups = new Map();
  for (const { kind, doc } of orders) {
    for (const [index, p] of (doc.products || []).entries()) {
      const quantity = orderedUnits(p);
      if (!quantity || !isPromotionLine(p)) continue;
      const price = num(p.price);
      const points = num(p.points);
      const content = promotionContent(p);
      const key = crypto
        .createHash("sha1")
        .update(JSON.stringify([String(p.id), plain(p.name), price, points, content.map(plain)]))
        .digest("hex")
        .slice(0, 12);
      if (!groups.has(key)) {
        groups.set(key, {
          key, product_id: String(p.id), code: "", name: String(p.name || "Promoción").trim(), price, points, content,
          units: 0, cost: 0, costed: 0,
          quantity: 0, amount: 0, points_total: 0, first_sale: null, last_sale: null, sales: [],
        });
      }
      const g = groups.get(key);
      if (p.code) g.code = String(p.code);
      // Sin contenido registrado no se sabe cuántas unidades físicas son
      g.units = packContents(p).length && g.units !== null ? g.units + physicalOrdered(p) : null;
      const unitCost = costs && costs.has(String(doc.id)) ? costs.get(String(doc.id))[index] : null;
      if (typeof unitCost === "number") {
        g.cost = Math.round((g.cost + unitCost * quantity) * 100) / 100;
        g.costed += quantity;
      }
      g.quantity += quantity;
      g.amount = Math.round((g.amount + price * quantity) * 100) / 100;
      g.points_total += points * quantity;
      if (doc.date) {
        if (!g.first_sale || doc.date < g.first_sale) g.first_sale = doc.date;
        if (!g.last_sale || doc.date > g.last_sale) g.last_sale = doc.date;
      }
      g.sales.push({ kind, doc, quantity, amount: price * quantity });
    }
  }
  return [...groups.values()].sort((a, b) => new Date(b.last_sale || 0) - new Date(a.last_sale || 0));
}

/** Versión de cada promoción (1, 2…) según el orden en que se vendió por primera vez. */
function promotionVersions(groups) {
  const versions = new Map();
  const count = {};
  [...groups]
    .sort((a, b) => new Date(a.first_sale || 0) - new Date(b.first_sale || 0))
    .forEach((g) => {
      count[g.product_id] = (count[g.product_id] || 0) + 1;
      versions.set(g.key, { number: count[g.product_id], since: g.first_sale });
    });
  return versions;
}

function vouchersOf(doc) {
  const out = [];
  const push = (index, url, number) => {
    const clean = typeof url === "string" ? url.trim() : "";
    const num_ = number == null ? "" : String(number).trim();
    if (clean || num_) out.push({ index, url: clean, number: num_ });
  };
  push(1, doc.voucher, doc.voucher_number);
  push(2, doc.voucher2, doc.voucher_number2);
  return out;
}

const AUDIT_LABELS = {
  approve: "Pago aprobado",
  approve_savings_bonus: "Canje aprobado",
  reject: "Pago rechazado",
  reject_savings_bonus: "Canje rechazado",
  cancel: "Pedido anulado",
  cancel_savings_bonus: "Canje anulado",
  correct_payment: "Datos de pago corregidos",
  request_cancel: "Solicitud de anulación registrada",
  register_received: "Importe real recibido registrado",
  add_extra_payment: "Pago complementario registrado",
  remove_extra_payment: "Pago complementario retirado",
  set_proof: "Comprobante solicitado registrado",
  register_delivery: "Entrega registrada",
  register_shipment: "Envío registrado",
  change_office: "Cambio de sede",
  check_delivered: "Pedido marcado como entregado",
  uncheck_delivered: "Entrega desmarcada",
};

const soles = (n) => `S/ ${num(n).toFixed(2)}`;
const balanceText = (missing, excess) =>
  missing > 0 ? `Faltan ${soles(missing)}` : excess > 0 ? `Excedente por regularizar: ${soles(excess)}` : "Importe conciliado";
const extraText = (p, officeName) =>
  [p.channel, soles(p.amount), p.reference && `N° ${p.reference}`, p.office && `Sede: ${officeName(p.office)}`].filter(Boolean).join(" · ");

/**
 * Línea de tiempo del pedido: hechos guardados en el propio pedido más los
 * registros de auditoría. Lo que no quedó registrado no se inventa.
 */
function buildTimeline(doc, logs, { ownerName, adminName, officeName }) {
  const events = [];
  const has = (...actions) => logs.some((l) => actions.includes(l.action));
  const add = (date, title, detail, by) => date && events.push({ date, title, detail: detail || "", by: by || "" });

  add(doc.date, "Pedido registrado", doc.channel === "shared_store" ? "Canal: tienda externa" : "Canal: plataforma del socio", ownerName);
  if (doc.voucher || doc.voucher2) add(doc.date, "Evidencia de pago recibida", "Comprobante adjuntado", ownerName);
  if (doc.approved_at && !has("approve", "approve_savings_bonus")) {
    add(doc.approved_at, "Pago aprobado", "Responsable no registrado");
  }
  if (doc.cancelled_at && !has("cancel", "cancel_savings_bonus")) {
    add(doc.cancelled_at, "Pedido anulado", "Responsable no registrado");
  }
  if (doc.office_changed_at) {
    // Un cambio posterior del administrador parte de la sede que eligió el socio
    const later = logs
      .filter((l) => l.action === "change_office" && new Date(l.date) > new Date(doc.office_changed_at))
      .sort((a, b) => new Date(a.date) - new Date(b.date))[0];
    add(
      doc.office_changed_at,
      "Cambio de sede",
      `${officeName(doc.previous_office)} → ${officeName(later ? later.state_before.office : doc.office)}`,
      ownerName
    );
  }

  for (const l of logs) {
    const title = AUDIT_LABELS[l.action];
    if (!title) continue;
    let detail = l.reason ? `Motivo: ${l.reason}` : "";
    if (l.action === "correct_payment" && l.state_before && l.state_after) {
      const ref = (s) => [s.channel, s.number || "sin número"].filter(Boolean).join(" / ");
      detail = `${ref(l.state_before)} → ${ref(l.state_after)}. ${detail}`;
    }
    if (l.action === "set_proof") {
      detail = `${proofText(l.state_before)} → ${proofText(l.state_after)}. ${detail}`;
    }
    if (l.action === "change_office") {
      detail = `${officeName(l.state_before.office)} → ${officeName(l.state_after.office)}. ${detail}`;
    }
    if (l.action === "register_shipment") {
      const ref = (s) => `${s.operator} / ${s.tracking || "sin código"}`;
      detail = `${l.state_before ? `${ref(l.state_before)} → ` : ""}${ref(l.state_after)}`;
    }
    if (l.action === "register_received") {
      const { amount, missing, excess } = l.state_after;
      detail = `${soles(l.state_before.amount)} → ${soles(amount)}. ${balanceText(missing, excess)}. ${detail}`;
    }
    if (l.action === "add_extra_payment") {
      const { missing, excess, first } = l.state_after;
      detail = `${first ? `Primer pago recibido: ${soles(first)}. ` : ""}${extraText(l.state_after, officeName)}. ${balanceText(missing, excess)}${detail ? `. ${detail}` : ""}`;
    }
    if (l.action === "remove_extra_payment") {
      detail = `${extraText(l.state_before, officeName)}. ${detail}`;
    }
    if (l.action === "register_delivery") {
      const { items, pending, picked, total } = l.state_after;
      const list = (rows) => rows.map((d) => `${d.quantity} × ${d.name}`).join(", ");
      detail = [
        `Entregado: ${list(items)}`,
        pending && pending.length && `Pendiente: ${list(pending)}`,
        `${picked} de ${total} unidades entregadas`,
        detail,
      ].filter(Boolean).join(". ");
    }
    if (l.action.startsWith("reject") && doc.reject_reason) {
      detail = `Motivo: ${doc.reject_reason}${doc.reject_detail ? `. ${doc.reject_detail}` : ""}`;
    }
    add(l.date, title, detail, adminName(l.admin_id));
  }

  return events.sort((a, b) => new Date(a.date) - new Date(b.date));
}

module.exports = {
  KINDS,
  kindFilter,
  kindOfActivation,
  orderStatus,
  orderTotal,
  orderPoints,
  paymentBreakdown,
  paymentChannel,
  channelNames,
  deliveryState,
  productLines,
  deliveryLines,
  isPromotionLine,
  promotionSales,
  promotionVersions,
  vouchersOf,
  buildTimeline,
};
