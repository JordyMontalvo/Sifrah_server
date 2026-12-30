// Gestión de pedidos: consulta (Comercial), validación de pagos (Finanzas) y
// entregas (Despachos).
//
// Trabaja sobre los MISMOS registros que Afiliaciones, Activaciones, Tienda y
// Canjes. Aprobar y rechazar se delegan en los endpoints actuales, así puntos,
// bonos, stock y saldo se calculan una sola vez y ambas pantallas coinciden.
import db from "../../../components/db";
import lib from "../../../components/lib";
import { requireAdmin } from "../../../components/adminAuth";
import affiliationsApi from "./affiliations";
import activationsApi from "./activations";
import savingsApi from "./savings-redemptions";
import {
  KINDS,
  kindFilter,
  kindOfActivation,
  orderStatus,
  orderTotal,
  orderPoints,
  paymentBreakdown,
  paymentChannel,
  deliveryState,
  productLines,
  deliveryLines,
  promotionSales,
  promotionVersions,
  vouchersOf,
  buildTimeline,
} from "../../../lib/adminOrders";
import { ACTION_AREA, INTERNAL, accessOf, canUseArea, canDispatchOffice } from "../../../lib/adminAccess";
import { readSupport } from "../../../lib/paymentSupport";
import { revOf, registerDelivery, registerShipment, changePickupOffice } from "../../../lib/dispatch";

const { Affiliation, Activation, User, Office, Period, AuditLog, AdminAccount, OrderCost, PaymentMethod } = db;
const {
  reconcile, externalParts, parseAmount, paymentRev, extrasOf, blockReason, registerReceived, addExtraPayment, removeExtraPayment,
} = require("../../../lib/paymentExceptions");
const { storedProof, checkProof, proofText } = require("../../../lib/proof");
const { error, success, midd, rand } = lib;

// El soporte de un pago complementario viaja en base64
export const config = { api: { bodyParser: { sizeLimit: "6mb" } } };

const CHANNELS = [
  "Yape", "Plin", "BCP", "Interbank", "BBVA", "Scotiabank", "BanBif",
  "Pichincha", "Banco de la Nación", "Efectivo", "Tarjeta",
];
const REJECT_REASONS = [
  "Duplicado confirmado", "Comprobante inválido", "Importe incorrecto", "Otro",
];
const LOCK_MS = 2 * 60 * 1000;
const PERU_OFFSET = "-05:00";

const text = (v) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const modelOf = (kind) => (kind === "affiliation" ? Affiliation : Activation);
const fullName = (u) => (u ? [u.name, u.lastName].filter(Boolean).join(" ").trim() : "");

// Los ids históricos pueden estar guardados como texto o número
const expandIds = (ids) => {
  const out = new Set();
  ids.filter((id) => id != null && id !== "").forEach((id) => {
    out.add(id);
    out.add(String(id));
    if (!Number.isNaN(Number(id))) out.add(Number(id));
  });
  return [...out];
};

async function usersById(ids) {
  const list = expandIds(ids);
  const users = list.length ? await User.find({ id: { $in: list } }) : [];
  return new Map(users.map((u) => [String(u.id), u]));
}

async function officeNames() {
  const offices = await Office.find({});
  return new Map(offices.map((o) => [String(o.id), o.name]));
}

/** Medios que se pueden elegir: los habituales y los configurados en Medios de pago. */
function channelNames(methods) {
  const configured = methods
    .filter((m) => m.active !== false)
    .map((m) => paymentChannel({ pay_method: "bank", bank: m.banco }, { mode: "external" }, methods))
    .filter((name) => name !== "Banco (sin especificar)");
  return [...new Set([...CHANNELS, ...configured])];
}

async function searchFilter(search, offices) {
  const words = search.split(/\s+/).filter(Boolean).slice(0, 6);
  const rx = (s) => ({ $regex: escapeRegex(s), $options: "i" });
  const users = await User.find({
    $and: words.map((w) => ({
      $or: [{ name: rx(w) }, { lastName: rx(w) }, { dni: rx(w) }, { phone: rx(w) }],
    })),
  });
  const officeIds = [...offices.entries()]
    .filter(([, name]) => String(name || "").toLowerCase().includes(search.toLowerCase()))
    .map(([id]) => id);

  return {
    $or: [
      { order_code: rx(search) },
      { order_code_previous: rx(search) },
      { id: search },
      { voucher_number: rx(search) },
      { voucher_number2: rx(search) },
      { "extra_payments.reference": rx(search) },
      { "buyer.name": rx(search) },
      { "buyer.document": rx(search) },
      { userId: { $in: expandIds(users.map((u) => u.id)) } },
      { office: { $in: officeIds } },
    ],
  };
}

const NO_PERMISSION = "Tu cuenta no tiene permiso para esta operación.";

async function findOrders(query, offices, access) {
  const kind = KINDS.includes(query.kind) ? query.kind : "all";
  const and = [];

  const search = text(query.search).slice(0, 80);
  if (search) and.push(await searchFilter(search, offices));

  const year = parseInt(query.year, 10);
  if (year > 2000 && year < 2100) {
    and.push({
      date: {
        $gte: new Date(`${year}-01-01T00:00:00${PERU_OFFSET}`),
        $lt: new Date(`${year + 1}-01-01T00:00:00${PERU_OFFSET}`),
      },
    });
  }
  const period = text(query.period);
  if (period === "none") and.push({ period_key: { $in: [null, ""] } });
  else if (period) and.push({ period_key: period });
  const office = text(query.office);
  if (office) and.push({ office });

  const where = (base) => (and.length ? { $and: [base, ...and] } : base);
  const [methods, affs, acts] = await Promise.all([
    PaymentMethod.find({}),
    kind === "all" || kind === "affiliation" ? Affiliation.find(where({})) : [],
    kind === "affiliation" ? [] : Activation.find(where(kind === "all" ? {} : kindFilter(kind))),
  ]);

  let orders = [
    ...affs.map((doc) => ({ kind: "affiliation", doc })),
    ...acts.map((doc) => ({ kind: kindOfActivation(doc), doc })),
  ].map((o) => {
    const payment = paymentBreakdown(o.kind, o.doc);
    return { ...o, payment, channel: paymentChannel(o.doc, payment, methods), status: orderStatus(o.doc) };
  });

  // Estado y canal se normalizan primero porque los históricos son irregulares
  // Despachos solo recibe pedidos liberados, y de las sedes de la cuenta, pida
  // lo que pida la pantalla
  if (query.area === "despachos") orders = orders.filter((o) => canDispatchOffice(access, o.doc.office));
  const wantsCancel = query.status === "cancel_requested";
  const status = query.area === "despachos" || wantsCancel ? "approved" : text(query.status);
  if (wantsCancel) orders = orders.filter((o) => o.doc.cancel_request);
  if (status) orders = orders.filter((o) => o.status === status);
  const channel = text(query.channel);
  if (channel) orders = orders.filter((o) => o.channel === channel);
  const delivery = text(query.delivery);
  const method = text(query.method);
  if (delivery || method) {
    orders = orders.filter((o) => {
      const d = deliveryState(o.doc);
      return (!delivery || d.state === delivery) && (!method || d.method === method);
    });
  }

  return orders.sort((a, b) => new Date(b.doc.date || 0) - new Date(a.doc.date || 0));
}

function computeStats(orders) {
  const sum = (list, get) => Math.round(list.reduce((s, o) => s + get(o), 0) * 100) / 100;
  const approved = orders.filter((o) => o.status === "approved");
  const pending = orders.filter((o) => o.status === "pending");
  const states = approved.map((o) => deliveryState(o.doc).state);
  const inState = (...wanted) => states.filter((s) => wanted.includes(s)).length;
  return {
    delivery_pending: inState("pending", "transit"),
    delivery_partial: inState("partial"),
    delivery_complete: inState("complete"),
    total: orders.length,
    approved: approved.length,
    pending: pending.length,
    approved_amount: sum(approved, (o) => o.payment.total),
    external_pending: sum(pending, (o) => o.payment.external),
    external_approved: sum(approved, (o) => o.payment.external),
  };
}

/** Estado del patrocinador, con las mismas reglas que la lista de Afiliaciones. */
async function sponsorsFor(users) {
  const parents = await usersById([...users.values()].map((u) => u.parentId));
  const unaffiliated = [...parents.values()].filter((p) => p.affiliated !== true).map((p) => p.id);
  const pending = unaffiliated.length
    ? await Affiliation.find({ userId: { $in: expandIds(unaffiliated) }, status: "pending" })
    : [];
  const pendingIds = new Set(pending.map((a) => String(a.userId)));

  return (user) => {
    if (!user || user.parentId == null || user.parentId === "") return null;
    const p = parents.get(String(user.parentId));
    if (!p) return { name: "Patrocinador no encontrado", dni: "", status: "unknown", label: "Sin datos" };
    const status = p.affiliated === true ? "affiliated" : pendingIds.has(String(p.id)) ? "pending" : "none";
    const label = { affiliated: "Afiliado", pending: "Solicitud pendiente", none: "No afiliado" }[status];
    return { name: fullName(p), dni: p.dni || "", status, label };
  };
}

function toRow(order, users, sponsorOf, offices) {
  const { kind, doc, payment, channel, status } = order;
  const user = users.get(String(doc.userId));
  const buyer = kind === "store" && doc.buyer ? doc.buyer : null;
  return {
    id: doc.id,
    kind,
    order_code: doc.order_code || null,
    order_code_previous: doc.order_code_previous || null,
    date: doc.date,
    period_label: doc.period_label || doc.period_key || null,
    customer: buyer
      ? { name: buyer.name || "Sin nombre", dni: buyer.document || "", phone: buyer.phone || "" }
      : { name: fullName(user) || "Usuario no encontrado", dni: (user && user.dni) || "", phone: (user && user.phone) || "" },
    seller: buyer ? { name: fullName(user), dni: (user && user.dni) || "" } : null,
    sponsor: sponsorOf(user),
    office: doc.office || null,
    office_name: doc.office ? offices.get(String(doc.office)) || String(doc.office) : "",
    plan: kind === "affiliation" && doc.plan ? doc.plan.name || "" : "",
    is_upgrade: kind === "affiliation" && doc.type === "upgrade",
    products: productLines(doc),
    delivery_lines: deliveryLines(doc),
    points: orderPoints(kind, doc),
    total: orderTotal(kind, doc),
    payment: { ...payment, ...reconcile(doc, payment), parts: externalParts(doc, payment, channel) },
    channel,
    vouchers: vouchersOf(doc),
    status,
    delivery: deliveryState(doc),
    cancel_requested: !!doc.cancel_request,
  };
}

async function toRows(orders, offices) {
  const users = await usersById(orders.map((o) => o.doc.userId));
  const sponsorOf = await sponsorsFor(users);
  return orders.map((o) => toRow(o, users, sponsorOf, offices));
}

const referencesOf = (doc) =>
  [...vouchersOf(doc).map((v) => v.number), ...extrasOf(doc).map((p) => p.reference)].filter(Boolean);

/** Otros pedidos vigentes que declaran el mismo número de operación. */
async function duplicateReferences(doc) {
  const numbers = referencesOf(doc);
  if (!numbers.length) return [];
  const q = {
    id: { $ne: doc.id },
    status: { $nin: ["rejected", "cancelled"] },
    $or: [{ voucher_number: { $in: numbers } }, { voucher_number2: { $in: numbers } }, { "extra_payments.reference": { $in: numbers } }],
  };
  const [affs, acts] = await Promise.all([Affiliation.find(q), Activation.find(q)]);
  return [
    ...affs.map((d) => ({ kind: "affiliation", d })),
    ...acts.map((d) => ({ kind: kindOfActivation(d), d })),
  ].map(({ kind, d }) => ({
    id: d.id,
    kind,
    order_code: d.order_code || null,
    date: d.date,
    status: orderStatus(d),
    number: referencesOf(d).find((n) => numbers.includes(n)),
  }));
}

async function loadOrder(id, kind) {
  if (!text(id) || !KINDS.includes(kind)) return null;
  const doc = await modelOf(kind).findOne({ id: text(id) });
  if (!doc) return null;
  // El tipo sale del registro, no de lo que envía la pantalla: decide qué
  // reglas de aprobación se aplican.
  return { doc, kind: kind === "affiliation" ? kind : kindOfActivation(doc) };
}

async function orderDetail({ doc, kind }) {
  const offices = await officeNames();
  const payment = paymentBreakdown(kind, doc);
  const order = { kind, doc, payment, channel: paymentChannel(doc, payment, await PaymentMethod.find({})), status: orderStatus(doc) };
  const [row] = await toRows([order], offices);

  const logs = await AuditLog.find({
    collection: kind === "affiliation" ? "affiliations" : "activations",
    target_id: doc.id,
  });
  const adminIds = logs.map((l) => l.admin_id);
  const admins = await usersById(adminIds);
  (await AdminAccount.find({ id: { $in: adminIds } })).forEach((a) => admins.set(String(a.id), a));

  return {
    ...row,
    approved_at: doc.approved_at || null,
    voucher_date: doc.voucher_date || null,
    transaction_id: doc.transaction_id || null,
    authorization_code: doc.authorization_code || null,
    delivery_info: doc.delivery_info || null,
    shipment: doc.shipment ? { operator: doc.shipment.operator, tracking: doc.shipment.tracking, date: doc.shipment.date } : null,
    dispatch_rev: revOf(doc),
    payment_rev: paymentRev(doc),
    received_payment: doc.received_payment ? { amount: doc.received_payment.amount, reason: doc.received_payment.reason } : null,
    proof: storedProof(doc),
    reject_reason: doc.reject_reason || null,
    reject_detail: doc.reject_detail || null,
    cancel_request: doc.cancel_request
      ? { reason: doc.cancel_request.reason, date: doc.cancel_request.date }
      : null,
    duplicates: await duplicateReferences(doc),
    timeline: buildTimeline(doc, logs, {
      ownerName: row.customer.name,
      adminName: (id) => (id ? fullName(admins.get(String(id))) || "Administrador" : ""),
      officeName: (id) => (id ? offices.get(String(id)) || String(id) : "Sin sede"),
    }),
  };
}

/** Ejecuta un endpoint existente y devuelve su respuesta sin enviarla. */
async function delegate(api, req, body) {
  let payload;
  const headers = {};
  const fakeRes = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(data) { payload = data; return this; },
    send(data) { payload = data; return this; },
    end() { return this; },
    setHeader(k, v) { headers[String(k).toLowerCase()] = v; return this; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
  };
  const original = req.body;
  req.body = body;
  req[INTERNAL] = true;
  try {
    await api(req, fakeRes);
  } finally {
    req.body = original;
    delete req[INTERNAL];
  }
  return payload;
}

async function review(req, auth, { doc, kind }, action) {
  const Model = modelOf(kind);
  const { id } = doc;

  let reason = "";
  let detail = "";
  if (action === "reject") {
    reason = text(req.body.reason);
    detail = text(req.body.detail).slice(0, 500);
    if (!REJECT_REASONS.includes(reason)) return error("Selecciona el motivo del rechazo.");
    if (reason === "Otro" && !detail) return error("Describe el motivo del rechazo.");
  } else if (req.body.confirmed !== true) {
    return error("Confirma que verificaste el pago antes de aprobar.");
  }

  // Bloqueo atómico: dos personas (o un doble clic) no procesan el mismo pago
  const locked = await Model.findOneAndUpdate(
    {
      id,
      status: { $in: ["pending", "verified", null] },
      $or: [
        { review_lock: { $exists: false } },
        { review_lock: { $lt: new Date(Date.now() - LOCK_MS) } },
      ],
    },
    { $set: { review_lock: new Date() } }
  );
  if (!locked) return error("Este pago ya fue resuelto o se está procesando. Actualiza la página.");

  try {
    if (action === "approve") {
      const { missing } = reconcile(locked, paymentBreakdown(kind, locked));
      if (missing > 0) return error(`Faltan S/ ${missing.toFixed(2)} por recibir. Registra el pago complementario antes de aprobar.`);
    }
    const api = kind === "affiliation" ? affiliationsApi : kind === "savings" ? savingsApi : activationsApi;
    const result = await delegate(api, req, { id, action });
    if (result && result.error) return error(result.msg || "No se pudo completar la operación.");

    const expected = action === "approve" ? "approved" : "rejected";
    const after = await Model.findOne({ id });
    if (!after || after.status !== expected) return error("No se pudo completar la operación.");

    if (action === "reject") {
      await Model.update({ id }, {
        reject_reason: reason,
        reject_detail: detail,
        rejected_at: new Date(),
        rejected_by: auth.user.id,
      });
    }
    return success();
  } finally {
    await Model.findOneAndUpdate({ id }, { $unset: { review_lock: "" } });
  }
}

async function correctPayment(req, auth, { doc, kind }) {
  const index = Number(req.body.index) === 2 ? 2 : 1;
  const number = text(req.body.number).slice(0, 60);
  const channel = text(req.body.channel);
  const reason = text(req.body.reason).slice(0, 500);
  if (!reason) return error("Indica el motivo de la corrección.");

  const breakdown = paymentBreakdown(kind, doc);
  if (breakdown.mode !== "unknown" && !(breakdown.external > 0)) {
    return error("Este pedido no tiene un pago externo que corregir.");
  }

  const methods = await PaymentMethod.find({});
  const field = index === 2 ? "voucher_number2" : "voucher_number";
  const before = { channel: paymentChannel(doc, breakdown, methods), number: text(doc[field]) };
  const set = {};
  if (number !== before.number) {
    if (!number) return error("Indica el número de operación.");
    set[field] = number;
  }
  if (channel && channel !== before.channel) {
    if (!channelNames(methods).includes(channel)) return error("El canal no es válido.");
    set.bank = channel;
    set.pay_method = channel === "Efectivo" ? "cash" : channel === "Tarjeta" ? "credit-card" : "bank";
    // La cuenta de destino guardada era la del canal anterior
    if (doc.bank_info) set.bank_info = { name: channel };
  }
  if (!Object.keys(set).length) return error("No hay cambios que guardar.");

  const previous = await modelOf(kind).findOneAndUpdate(
    { id: doc.id, status: { $in: ["pending", "verified", null] }, review_lock: { $exists: false } },
    { $set: set }
  );
  if (!previous) return error("Solo se puede corregir un pago pendiente.");

  await lib.createAuditLog(AuditLog, {
    collection: kind === "affiliation" ? "affiliations" : "activations",
    action: "correct_payment",
    target_id: doc.id,
    user_id: doc.userId,
    admin_id: auth.user.id,
    reason,
    state_before: { ...before, bank_info: previous.bank_info || null, pay_method: previous.pay_method || null },
    state_after: { channel: set.bank || before.channel, number: field in set ? number : before.number },
  });
  return success();
}

/** Importe real recibido y pagos complementarios de un pago pendiente. */
async function paymentException(req, auth, { doc, kind }) {
  const { action, rev, amount } = req.body;
  const Model = modelOf(kind);
  const breakdown = paymentBreakdown(kind, doc);
  const reason = text(req.body.reason).slice(0, 500);
  const adminId = auth.user.id;
  let result;

  if (action === "register_received") {
    result = await registerReceived(Model, doc, breakdown, { amount, reason, rev, adminId });
  } else if (action === "remove_extra_payment") {
    result = await removeExtraPayment(Model, doc, breakdown, { extraId: text(req.body.extraId), reason, rev });
  } else {
    const blocked = blockReason(doc, breakdown, rev);
    if (blocked) return error(blocked);
    const value = parseAmount(amount);
    if (value === null) return error("Indica un importe válido, con dos decimales como máximo.");
    const channel = text(req.body.channel);
    if (!channelNames(await PaymentMethod.find({})).includes(channel)) return error("El medio de pago no es válido.");
    const isCash = channel === "Efectivo";
    const reference = text(req.body.reference).slice(0, 60);
    if (!isCash && !reference) return error("Indica el número de operación o referencia.");
    const office = text(req.body.office);
    if (isCash && !office) return error("Indica la sede que recibió el efectivo.");
    if (office && !(await Office.findOne({ id: office }))) return error("La sede elegida no está disponible.");
    if (!isCash) {
      if (referencesOf(doc).includes(reference)) return error("Ese número de operación ya figura en este pedido.");
      const used = (await duplicateReferences({ id: doc.id, voucher_number: reference })).find((d) => d.status === "approved");
      if (used) return error(`El número de operación "${reference}" ya se usó en ${used.order_code || "otro pedido aprobado"}.`);
    }
    if (!(reconcile(doc, breakdown).missing > 0)) {
      return error("No falta importe. Registra primero el importe real recibido si fue menor.");
    }
    const support = await readSupport(req.body.support);
    if (support.error) return error(support.error);
    const payment = { id: rand(), channel, amount: value, reference, office: office || null, support: support.url };
    result = await addExtraPayment(Model, doc, breakdown, { payment, reason, rev, adminId });
  }
  if (result.error) return error(result.error);

  await lib.createAuditLog(AuditLog, {
    collection: kind === "affiliation" ? "affiliations" : "activations",
    target_id: doc.id,
    user_id: doc.userId,
    admin_id: adminId,
    ...result.log,
  });
  return success();
}

/**
 * Boleta o factura que pide el cliente. No emite nada: deja anotado lo solicitado
 * y con quién se registró. Cambiar uno ya pedido exige motivo.
 */
async function setProof(req, auth, { doc, kind }) {
  const { proof, error: invalid } = checkProof(req.body);
  if (invalid) return error(invalid);
  const before = storedProof(doc);
  const reason = text(req.body.reason).slice(0, 500);
  if (proofText(before) === proofText(proof)) return error("No hay cambios que guardar.");
  if (before && before.type !== "none" && !reason) return error("Indica el motivo del cambio.");

  const previous = await modelOf(kind).findOneAndUpdate(
    { id: doc.id, status: { $in: ["pending", "verified", "approved", null] } },
    { $set: { proof } }
  );
  if (!previous) return error("El pedido está rechazado o anulado.");

  await lib.createAuditLog(AuditLog, {
    collection: kind === "affiliation" ? "affiliations" : "activations",
    action: "set_proof",
    target_id: doc.id,
    user_id: doc.userId,
    admin_id: auth.user.id,
    reason,
    state_before: storedProof(previous),
    state_after: proof,
  });
  return success();
}

async function listOptions(offices) {
  const closed = new Set((await Office.find({ active: false })).map((o) => String(o.id)));
  const periods = await Period.find({});
  return {
    offices: [...offices.entries()].map(([id, name]) => ({ id, name, active: !closed.has(id) })),
    periods: periods
      .map((p) => ({ key: p.key, label: p.label || p.key }))
      .sort((a, b) => String(b.key).localeCompare(String(a.key))),
  };
}

const saleRow = ({ kind, doc, quantity, amount }, users, offices) => {
  const user = users.get(String(doc.userId));
  // En la tienda externa compra el cliente, no el socio que vende
  const buyer = kind === "store" && doc.buyer ? doc.buyer : null;
  return {
    id: doc.id, kind, order_code: doc.order_code || null, date: doc.date, quantity, amount,
    customer: (buyer ? buyer.name : fullName(user)) || "Sin nombre",
    dni: (buyer ? buyer.document : user && user.dni) || "",
    office_name: doc.office ? offices.get(String(doc.office)) || String(doc.office) : "",
  };
};

/** Compras individuales con promociones: una fila por promoción de cada pedido aprobado. */
async function promotionSalesList(query, access) {
  const { year, period, office, search } = query;
  const offices = await officeNames();
  const base = { kind: "all", status: "approved", year, period, office };
  const groups = promotionSales(await findOrders({ ...base, search }, offices, access));
  const wanted = text(query.promotion);
  const sales = groups
    .filter((g) => !wanted || g.key === wanted)
    .flatMap((g) => g.sales.map((s) => ({ ...s, promotion: g.name })))
    .sort((a, b) => new Date(b.doc.date || 0) - new Date(a.doc.date || 0));

  const isExport = query.export === "1";
  const limit = 20;
  const totalPages = Math.max(1, Math.ceil(sales.length / limit));
  const page = Math.min(Math.max(parseInt(query.page, 10) || 1, 1), totalPages);
  const shown = isExport ? sales : sales.slice((page - 1) * limit, page * limit);
  const users = await usersById(shown.map((s) => s.doc.userId));
  // El desplegable no debe perder opciones al escribir en el buscador
  const all = text(search) ? promotionSales(await findOrders(base, offices, access)) : groups;
  return {
    sales: shown.map((s) => ({ ...saleRow(s, users, offices), promotion: s.promotion })),
    total: sales.length,
    quantity: sales.reduce((sum, s) => sum + s.quantity, 0),
    amount: round(sales.reduce((sum, s) => sum + s.amount, 0)),
    page,
    totalPages,
    options: { ...(await listOptions(offices)), promotions: all.map(({ key, name, price }) => ({ key, name, price })) },
  };
}

/** Reporte: promociones dentro de pedidos aprobados. No son pedidos aparte. */
async function promotionsReport({ year, period, office, promotion }, access) {
  const offices = await officeNames();
  const orders = await findOrders({ kind: "all", status: "approved", year, period, office }, offices, access);
  // Costo y margen: solo Gerencia autorizada
  const costs = access.management
    ? new Map((await OrderCost.find({ order_id: { $in: orders.map((o) => o.doc.id) } })).map((c) => [String(c.order_id), c.lines]))
    : null;
  const all = promotionSales(orders, costs);

  // Con `promotion` se piden los socios y pedidos de una sola promoción
  if (text(promotion)) {
    const found = all.find((p) => p.key === text(promotion));
    const sales = found ? found.sales : [];
    const users = await usersById(sales.map((s) => s.doc.userId));
    return {
      sales: sales.map((s) => saleRow(s, users, offices)),
    };
  }
  // El número de versión no debe depender de los filtros
  const filtered = [year, period, office].some((v) => text(v));
  const versions = promotionVersions(
    filtered ? promotionSales(await findOrders({ kind: "all", status: "approved" }, offices, access)) : all
  );
  return {
    promotions: all.map(({ sales, cost, costed, ...p }) => ({
      ...p,
      version: versions.get(p.key),
      orders: new Set(sales.map((s) => s.kind + s.doc.id)).size,
      // Sin el costo de todos los packs vendidos, el margen no sería correcto
      ...(access.management ? { cost: costed === p.quantity ? cost : null, costed } : {}),
    })),
    management: access.management,
    options: await listOptions(offices),
  };
}

/** Solo deja constancia: quién autoriza y cómo se revierte está por definir. */
async function requestCancel(req, auth, { doc, kind }) {
  const reason = text(req.body.reason).slice(0, 500);
  if (!reason) return error("Indica el motivo de la solicitud.");

  const previous = await modelOf(kind).findOneAndUpdate(
    { id: doc.id, status: "approved", cancel_request: { $exists: false } },
    { $set: { cancel_request: { reason, date: new Date(), admin_id: auth.user.id, status: "pending" } } }
  );
  if (!previous) return error("El pedido no está aprobado o ya tiene una solicitud de anulación.");

  await lib.createAuditLog(AuditLog, {
    collection: kind === "affiliation" ? "affiliations" : "activations",
    action: "request_cancel",
    target_id: doc.id,
    user_id: doc.userId,
    admin_id: auth.user.id,
    reason,
  });
  return success();
}

async function dispatch(req, auth, { doc, kind }) {
  const Model = modelOf(kind);
  const { action, rev, items, office } = req.body;
  const adminId = auth.user.id;
  let result;
  if (action === "register_delivery") result = await registerDelivery(Model, doc, { items, rev, reason: text(req.body.reason).slice(0, 500), adminId });
  else if (action === "register_shipment") {
    result = await registerShipment(Model, doc, {
      operator: text(req.body.operator).slice(0, 80),
      tracking: text(req.body.tracking).slice(0, 80),
      rev,
      adminId,
    });
  } else {
    result = await changePickupOffice(Model, Office, doc, { officeId: text(office), reason: text(req.body.reason).slice(0, 500), rev });
  }
  if (result.error) return error(result.error);

  await lib.createAuditLog(AuditLog, {
    collection: kind === "affiliation" ? "affiliations" : "activations",
    target_id: doc.id,
    user_id: doc.userId,
    admin_id: adminId,
    ...result.log,
  });
  return success();
}

/** Pedidos de la vista, incluida la pestaña Promociones, para Analytics y Logs. */
async function viewOrders(query, offices, access) {
  if (query.kind !== "promotions") {
    const orders = await findOrders(query, offices, access);
    return orders.map((o) => ({ ...o, amount: o.payment.total, lines: productLines(o.doc) }));
  }
  const { year, period, office, promotion, search } = query;
  const orders = await findOrders({ kind: "all", status: "approved", year, period, office, search }, offices, access);
  const byOrder = new Map();
  promotionSales(orders)
    .filter((g) => !text(promotion) || g.key === text(promotion))
    .forEach((g) => g.sales.forEach(({ kind, doc, quantity, amount }) => {
      const key = kind + doc.id;
      if (!byOrder.has(key)) byOrder.set(key, { ...orders.find((o) => o.doc === doc), amount: 0, lines: [] });
      const o = byOrder.get(key);
      o.amount += amount;
      o.lines.push({ name: g.name, quantity, subtotal: amount });
    }));
  return [...byOrder.values()];
}

const round = (n) => Math.round(n * 100) / 100;

/** Analytics de los pedidos de una vista. Los importes cuentan solo pedidos aprobados. */
function analytics(orders, offices) {
  const group = (keyOf) => {
    const map = new Map();
    orders.forEach((o) => {
      const key = keyOf(o);
      const g = map.get(key) || { key, orders: 0, amount: 0 };
      g.orders += 1;
      if (o.status === "approved") g.amount = round(g.amount + o.amount);
      map.set(key, g);
    });
    return [...map.values()].sort((a, b) => b.orders - a.orders);
  };
  const month = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Lima", year: "numeric", month: "2-digit" });
  const products = new Map();
  orders.filter((o) => o.status === "approved").forEach((o) => o.lines.forEach((l) => {
    const name = String(l.name).trim();
    const p = products.get(name) || { key: name, quantity: 0 };
    p.quantity += l.quantity;
    products.set(name, p);
  }));
  const approved = orders.filter((o) => o.status === "approved");
  return {
    total: orders.length,
    approved: approved.length,
    amount: round(approved.reduce((s, o) => s + o.amount, 0)),
    external: round(approved.reduce((s, o) => s + o.payment.external, 0)),
    months: group((o) => (o.doc.date ? month.format(new Date(o.doc.date)).slice(0, 7) : "Sin fecha")).sort((a, b) => a.key.localeCompare(b.key)),
    kinds: group((o) => o.kind),
    statuses: group((o) => o.status),
    channels: group((o) => o.channel),
    offices: group((o) => (o.doc.office ? offices.get(String(o.doc.office)) || String(o.doc.office) : "Sin sede")),
    deliveries: group((o) => deliveryState(o.doc).state),
    products: [...products.values()].sort((a, b) => b.quantity - a.quantity).slice(0, 15),
  };
}

/** Reparaciones del Auto-Sanador hechas en los pedidos de una vista. */
async function healerLogs(orders) {
  const byId = new Map(orders.map((o) => [String(o.doc.id), o]));
  const logs = await AuditLog.find(
    { admin_id: { $in: ["system_auto_healer", "system_fix"] }, target_id: { $in: orders.map((o) => o.doc.id) } },
    { sort: { date: -1 } }
  );
  const users = await usersById(logs.map((l) => l.user_id));
  return logs.map((l) => {
    const order = byId.get(String(l.target_id));
    return {
      id: l.id, date: l.date, collection: l.collection, target_id: l.target_id, user_id: l.user_id,
      user_name: fullName(users.get(String(l.user_id))),
      order_code: order ? order.doc.order_code || null : null,
      state_before: l.state_before || null,
      state_after: l.state_after || null,
    };
  });
}

/** Una cuenta de equipo consulta desde un área suya; Despachos, además, sus sedes. */
function canSee(access, area, doc) {
  if (access.full) return true;
  if (!canUseArea(access, area)) return false;
  return area !== "despachos" || !doc || (orderStatus(doc) === "approved" && canDispatchOffice(access, doc.office));
}

export default async (req, res) => {
  await midd(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  const auth = await requireAdmin(req, res, { staff: true });
  if (!auth) return;
  const access = accessOf(auth.user);

  try {
    if (req.method === "GET") {
      const { area, report } = req.query;
      if (!canSee(access, area)) return res.json(error(NO_PERMISSION));

      if (req.query.id) {
        const found = await loadOrder(req.query.id, req.query.kind);
        if (!found || !canSee(access, area, found.doc)) return res.json(error("Pedido no encontrado."));
        return res.json(success({ order: await orderDetail(found) }));
      }

      // Las promociones son un reporte de Comercial
      if ((report === "promotions" || report === "promotion_sales" || req.query.kind === "promotions") && !canUseArea(access, "comercial")) {
        return res.json(error(NO_PERMISSION));
      }
      if (report === "promotions") return res.json(success(await promotionsReport(req.query, access)));
      if (report === "promotion_sales") return res.json(success(await promotionSalesList(req.query, access)));

      const offices = await officeNames();
      if (report === "analytics") return res.json(success({ analytics: analytics(await viewOrders(req.query, offices, access), offices) }));
      if (report === "healer") return res.json(success({ logs: await healerLogs(await viewOrders(req.query, offices, access)) }));

      const orders = await findOrders(req.query, offices, access);
      if (req.query.export === "1") {
        return res.json(success({ orders: await toRows(orders, offices) }));
      }

      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);
      const totalPages = Math.max(1, Math.ceil(orders.length / limit));
      const page = Math.min(Math.max(parseInt(req.query.page, 10) || 1, 1), totalPages);

      const channels = channelNames(await PaymentMethod.find({}));
      return res.json(success({
        orders: await toRows(orders.slice((page - 1) * limit, page * limit), offices),
        stats: computeStats(orders),
        total: orders.length,
        page,
        totalPages,
        access,
        options: {
          ...(await listOptions(offices)),
          channels: [...channels, "Saldo", "Bono Ahorro", "Banco (sin especificar)", "Sin especificar"],
          correction_channels: channels,
          reject_reasons: REJECT_REASONS,
        },
      }));
    }

    if (req.method === "POST") {
      const { action, id, kind } = req.body || {};
      const area = Object.prototype.hasOwnProperty.call(ACTION_AREA, action) ? ACTION_AREA[action] : null;
      if (!area) return res.json(error("Acción no válida."));
      if (!canSee(access, area)) return res.json(error(NO_PERMISSION));
      const found = await loadOrder(id, kind);
      if (!found || !canSee(access, area, found.doc)) return res.json(error("Pedido no encontrado."));

      if (action === "approve" || action === "reject") return res.json(await review(req, auth, found, action));
      if (action === "correct_payment") return res.json(await correctPayment(req, auth, found));
      if (["register_received", "add_extra_payment", "remove_extra_payment"].includes(action)) {
        return res.json(await paymentException(req, auth, found));
      }
      if (action === "set_proof") return res.json(await setProof(req, auth, found));
      if (action === "request_cancel") return res.json(await requestCancel(req, auth, found));
      return res.json(await dispatch(req, auth, found));
    }

    return res.status(405).json(error("method not allowed"));
  } catch (e) {
    console.error("[admin/orders]", e);
    return res.status(500).json(error("No se pudo procesar la solicitud."));
  }
};
