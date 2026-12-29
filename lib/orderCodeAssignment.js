// Paso de los pedidos al código único anual (SF-26-000029). Lo usan la pantalla
// «Códigos de pedido» y scripts/backfill_order_codes.js.
//
// Recibe las colecciones { affiliations, activations, counters }. Los canjes son
// activaciones con order_type "savings_bonus": un solo registro por pedido.
// En los pedidos solo escribe `order_code` y `order_code_previous`.

const crypto = require("crypto");
const { ORDER_CODE, ANNUAL_CODES_ID, orderYear, formatOrderCode, orderCounterId } = require("./orderTracking");

const ORDER_COLLECTIONS = ["affiliations", "activations"];
const LOCK_ID = "orders-assignment-lock";
const LOCK_MS = 10 * 60 * 1000;

/** Fecha de registro; si falta o no es válida, la de creación en la base. */
function registeredAt(doc) {
  const time = doc.date ? new Date(doc.date).getTime() : NaN;
  if (!Number.isNaN(time)) return time;
  return doc._id && typeof doc._id.getTimestamp === "function" ? doc._id.getTimestamp().getTime() : NaN;
}

function kindOf(name, doc) {
  if (name === "affiliations") return "affiliations";
  if (doc.order_type === "savings_bonus") return "savings";
  return doc.channel === "shared_store" ? "store" : "activations";
}

/** Pedidos por año, del más antiguo al más reciente, y qué falta asignar. */
async function plan(cols) {
  const kinds = { affiliations: 0, activations: 0, savings: 0, store: 0 };
  const years = new Map();
  const undated = [];
  const seen = new Set();
  let total = 0;
  let repeated = 0;

  for (const name of ORDER_COLLECTIONS) {
    const docs = await cols[name]
      .find({})
      .project({ id: 1, date: 1, order_code: 1, order_type: 1, channel: 1 })
      .toArray();
    for (const doc of docs) {
      const ref = `${name}:${doc.id || doc._id}`;
      const time = registeredAt(doc);
      total++;
      kinds[kindOf(name, doc)]++;
      if (doc.order_code) {
        if (seen.has(doc.order_code)) repeated++;
        seen.add(doc.order_code);
      }
      if (Number.isNaN(time)) {
        undated.push(ref);
        continue;
      }
      const year = orderYear(time);
      if (!years.has(year)) years.set(year, { year, coded: 0, pending: [] });
      if (ORDER_CODE.test(doc.order_code || "")) years.get(year).coded++;
      else years.get(year).pending.push({ name, _id: doc._id, ref, time, code: doc.order_code });
    }
  }

  const list = [...years.values()].sort((a, b) => a.year - b.year);
  for (const y of list) {
    y.pending.sort((a, b) => a.time - b.time || (a.ref < b.ref ? -1 : 1));
    const counter = await cols.counters.findOne({ _id: orderCounterId(y.year) });
    y.seq = (counter && Number(counter.seq)) || 0;
  }
  return { total, kinds, years: list, undated, repeated };
}

async function review(cols) {
  const p = await plan(cols);
  return {
    total: p.total,
    kinds: p.kinds,
    pending: p.years.reduce((n, y) => n + y.pending.length, 0),
    repeated: p.repeated,
    undated: p.undated.slice(0, 20),
    active: !!(await cols.counters.findOne({ _id: ANNUAL_CODES_ID })),
    years: p.years.map((y) => ({
      year: y.year,
      coded: y.coded,
      pending: y.pending.length,
      first: y.pending.length ? formatOrderCode(y.year, y.seq + 1) : null,
      last: y.pending.length ? formatOrderCode(y.year, y.seq + y.pending.length) : null,
    })),
  };
}

/** Huella de cada pedido sin sus códigos, para comprobar que nada más cambió. */
async function fingerprints(cols) {
  const prints = new Map();
  for (const name of ORDER_COLLECTIONS) {
    const cursor = cols[name].find({});
    while (await cursor.hasNext()) {
      const { order_code, order_code_previous, ...rest } = await cursor.next();
      prints.set(`${name}:${rest._id}`, {
        ref: `${name}:${rest.id || rest._id}`,
        hash: crypto.createHash("sha1").update(JSON.stringify(rest)).digest("hex"),
      });
    }
  }
  return prints;
}

/** Una sola pasada. Devuelve cuántos pedidos recibieron código. */
async function assignOnce(cols) {
  const p = await plan(cols);
  if (p.undated.length) {
    throw new Error(`Hay ${p.undated.length} pedidos sin fecha válida: ${p.undated.slice(0, 10).join(", ")}`);
  }

  // Reserva primero todos los bloques y activa después el formato anual: una
  // compra que entre ahora toma el número siguiente al bloque de su año
  for (const y of p.years) {
    if (!y.pending.length) continue;
    const previous = await cols.counters.findOneAndUpdate(
      { _id: orderCounterId(y.year) },
      { $inc: { seq: y.pending.length } },
      { upsert: true }
    );
    y.first = ((previous.value && Number(previous.value.seq)) || 0) + 1;
  }
  await cols.counters.updateOne({ _id: ANNUAL_CODES_ID }, { $setOnInsert: { since: new Date() } }, { upsert: true });

  let assigned = 0;
  for (const name of ORDER_COLLECTIONS) {
    const writes = [];
    for (const y of p.years) {
      y.pending.forEach((o, i) => {
        if (o.name !== name) return;
        const set = { order_code: formatOrderCode(y.year, y.first + i) };
        if (o.code) set.order_code_previous = o.code;
        writes.push({
          updateOne: { filter: { _id: o._id, order_code: o.code || { $in: [null, ""] } }, update: { $set: set } },
        });
      });
    }
    if (writes.length) assigned += (await cols[name].bulkWrite(writes, { ordered: false })).modifiedCount;
  }
  return assigned;
}

async function lock(cols) {
  try {
    await cols.counters.findOneAndUpdate(
      { _id: LOCK_ID, until: { $lt: new Date() } },
      { $set: { until: new Date(Date.now() + LOCK_MS) } },
      { upsert: true }
    );
  } catch (e) {
    if (e.code === 11000) throw new Error("Ya hay una asignación en curso. Espera a que termine.");
    throw e;
  }
}

async function assign(cols) {
  await lock(cols);
  try {
    const before = await fingerprints(cols);
    let assigned = 0;
    // Repite por si una compra se registró con el correlativo anterior mientras tanto
    for (let pass = 0; pass < 3; pass++) {
      const n = await assignOnce(cols);
      assigned += n;
      if (!n) break;
    }

    const after = await fingerprints(cols);
    const altered = [...before].filter(([key, p]) => !after.has(key) || after.get(key).hash !== p.hash);
    const state = await review(cols);
    let indexed = false;
    if (!state.repeated) {
      // La base también rechaza un código repetido dentro de cada colección
      for (const name of ORDER_COLLECTIONS) {
        await cols[name].createIndex(
          { order_code: 1 },
          { name: "order_code_unico", unique: true, partialFilterExpression: { order_code: { $type: "string" } } }
        );
      }
      indexed = true;
    }
    return {
      ...state,
      assigned,
      before: before.size,
      altered: altered.length,
      altered_orders: altered.slice(0, 20).map(([, p]) => p.ref),
      indexed,
    };
  } finally {
    await cols.counters.deleteOne({ _id: LOCK_ID });
  }
}

module.exports = { review, assign };
