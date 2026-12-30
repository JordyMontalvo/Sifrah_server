const test = require("node:test");
const assert = require("node:assert");
const { reconcile, externalParts, parseAmount, registerReceived, addExtraPayment, removeExtraPayment } = require("../lib/paymentExceptions");
const { paymentBreakdown, paymentChannel, channelNames, buildTimeline } = require("../lib/adminOrders");
const { registerDelivery } = require("../lib/dispatch");

/** Modelo en memoria con lo que usan estas operaciones; respeta `rev`. */
function fakeModel(doc, revField) {
  return {
    async findOneAndUpdate(filter, { $set = {}, $push, $pull, $inc = {} }) {
      const wanted = filter[revField];
      if ((doc[revField] || 0) !== (typeof wanted === "number" ? wanted : 0)) return null;
      const previous = JSON.parse(JSON.stringify(doc));
      for (const [path, value] of Object.entries($set)) {
        const keys = path.split(".");
        const last = keys.pop();
        keys.reduce((o, k) => o[k], doc)[last] = value;
      }
      if ($push) doc.extra_payments = [...(doc.extra_payments || []), $push.extra_payments];
      if ($pull) doc.extra_payments = doc.extra_payments.filter((p) => p.id !== $pull.extra_payments.id);
      for (const [k, n] of Object.entries($inc)) doc[k] = (doc[k] || 0) + n;
      return previous;
    },
  };
}
const order = () => ({ id: "a", status: "pending", price: 100, points: 40, pay_method: "bank", bank: "YAPE" });
const breakdownOf = (doc) => paymentBreakdown("activation", doc);

test("voucher de S/ 90 + tarjeta de S/ 10 = S/ 100 conciliados", async () => {
  const doc = order();
  const Model = fakeModel(doc, "payment_rev");
  const b = breakdownOf(doc);
  assert.deepEqual(reconcile(doc, b), { received: 100, missing: 0, excess: 0, exceptional: false });

  const first = await registerReceived(Model, doc, b, { amount: "90", reason: "Voucher menor", rev: 0, adminId: "x" });
  assert.equal(first.log.state_after.missing, 10);
  const payment = { id: "p", channel: "Tarjeta", amount: 10, reference: "77", office: null, support: "" };
  assert.match((await addExtraPayment(Model, doc, b, { payment, reason: "", rev: 0 })).error, /cambió/);
  await addExtraPayment(Model, doc, b, { payment, reason: "", rev: 1, adminId: "x" });

  assert.deepEqual(reconcile(doc, b), { received: 100, missing: 0, excess: 0, exceptional: true });
  assert.deepEqual(externalParts(doc, b, "Yape").map((p) => [p.channel, p.amount]), [["Yape", 90], ["Tarjeta", 10]]);

  await removeExtraPayment(Model, doc, b, { extraId: "p", reason: "Error", rev: 2 });
  assert.equal(reconcile(doc, b).missing, 10);
});

test("ingreso de S/ 110: S/ 10 por regularizar, sin tocar venta ni puntos", async () => {
  const doc = order();
  await registerReceived(fakeModel(doc, "payment_rev"), doc, breakdownOf(doc), { amount: 110, reason: "Pagó de más", rev: 0 });
  assert.equal(reconcile(doc, breakdownOf(doc)).excess, 10);
  assert.deepEqual([breakdownOf(doc).total, breakdownOf(doc).external, doc.price, doc.points], [100, 100, 100, 40]);
});

test("no aplica a pagos resueltos ni cubiertos con saldo, y exige motivo", async () => {
  const Model = fakeModel(order(), "payment_rev");
  const run = (doc, reason = "x") => registerReceived(Model, doc, breakdownOf(doc), { amount: 90, reason, rev: 0 });
  assert.match((await run({ ...order(), status: "approved" })).error, /pendiente/);
  assert.match((await run({ ...order(), amounts: [0, 100, 0] })).error, /no tiene un pago externo/);
  assert.match((await run(order(), "")).error, /motivo/);
  for (const bad of ["", "0", "-5", "1.234", "abc", NaN, 1e9]) assert.equal(parseAmount(bad), null);
  assert.equal(parseAmount("0.29"), 0.29);
});

test("el medio sale del pago elegido y de la configuración", () => {
  const methods = [{ id: "176", banco: "EFECTIVO" }, { id: "9", banco: "Caja Huancayo" }];
  const channel = (bank) => paymentChannel({ pay_method: "bank", bank }, { mode: "external" }, methods);
  assert.equal(channel("176"), "Efectivo");
  assert.equal(channel("Banco Pichincha"), "Pichincha");
  assert.equal(channel("CAJA HUANCAYO"), "Caja Huancayo");
  assert.equal(channel("boleta"), "Banco (sin especificar)");
});

test("la entrega parcial exige motivo y lo guarda en el historial; la total no", async () => {
  const doc = {
    id: "a", status: "approved", office: "1",
    products: [{ id: "1", name: "La Tradición", total: 1 }, { id: "2", name: "Detox", total: 2 }],
  };
  const Model = fakeModel(doc, "dispatch_rev");
  const some = [{ index: 0, part: null, id: "1", quantity: 1 }];
  assert.match((await registerDelivery(Model, doc, { items: some, rev: 0, reason: "" })).error, /motivo/);
  const { log } = await registerDelivery(Model, doc, { items: some, rev: 0, reason: "Sin stock" });
  assert.deepEqual(log.state_after.pending, [{ name: "Detox", quantity: 2 }]);
  const [event] = buildTimeline(doc, [{ ...log, date: new Date() }], { adminName: () => "Operador", officeName: String });
  assert.equal(event.detail, "Entregado: 1 × La Tradición. Pendiente: 2 × Detox. 1 de 3 unidades entregadas. Motivo: Sin stock");

  const rest = await registerDelivery(Model, doc, { items: [{ index: 1, part: null, id: "2", quantity: 2 }], rev: 1, reason: "" });
  assert.equal(rest.error, undefined);
  assert.equal(doc.delivered, true);
});

test("solo se ofrecen los medios activos en Medios de pago y la tarjeta", () => {
  const methods = [
    { id: "1", banco: "EFECTIVO", active: true },
    { id: "2", banco: "BCP", active: true },
    { id: "3", banco: "INTERBANK", active: true },
    { id: "4", banco: "YAPE", active: true },
    { id: "5", banco: "PLIN", active: false },
  ];
  assert.deepStrictEqual(channelNames(methods), ["Efectivo", "BCP", "Interbank", "Yape", "Tarjeta"]);
});

test("el pago complementario se registra en un paso, indicando lo que llegó primero", async () => {
  const payment = { id: "p", channel: "Efectivo", amount: 10, reference: "", office: "1", support: "" };
  const add = async (received) => {
    const doc = order();
    const b = breakdownOf(doc);
    const result = await addExtraPayment(fakeModel(doc, "payment_rev"), doc, b, { payment, received, reason: "", rev: 0, adminId: "x" });
    return { doc, result, state: reconcile(doc, b) };
  };

  const less = await add("90");
  assert.deepEqual(less.state, { received: 100, missing: 0, excess: 0, exceptional: true });
  assert.equal(less.result.log.state_after.first, 90);
  assert.equal(less.doc.payment_rev, 1);

  assert.equal((await add("80")).state.missing, 10);
  assert.equal((await add("100")).state.excess, 10);

  const unknown = await add("");
  assert.match(unknown.result.error, /primer pago/);
  assert.equal(unknown.doc.extra_payments, undefined);
});
