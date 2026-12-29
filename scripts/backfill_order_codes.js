/**
 * Asigna código (SF-00000) a los pedidos antiguos que no lo tienen.
 *
 *   node scripts/backfill_order_codes.js            -> simulación, no escribe
 *   node scripts/backfill_order_codes.js --apply    -> escribe
 *
 * Recorre affiliations y activations juntas, de la más antigua a la más nueva.
 * Usa el mismo correlativo que los pedidos nuevos, no cambia los códigos ya
 * asignados y se puede repetir sin riesgo. Solo escribe el campo `order_code`.
 * Fuera de una base local exige además --allow-remote. Haz una copia antes.
 */
require("dotenv").config();
const { MongoClient } = require("mongodb");
const { nextOrderCode } = require("../lib/orderTracking");

const APPLY = process.argv.includes("--apply");
const URL = process.env.DB_URL || process.env.MONGODB_URI;
const COLLECTIONS = ["affiliations", "activations"];
const WITHOUT_CODE = { order_code: { $in: [null, ""] } }; // null también cubre "no existe"

async function main() {
  if (!URL) throw new Error("Falta DB_URL o MONGODB_URI");
  const isLocal = /^mongodb:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(URL);
  if (APPLY && !isLocal && !process.argv.includes("--allow-remote")) {
    throw new Error("La base no es local. Añade --allow-remote si es lo que quieres.");
  }

  const client = new MongoClient(URL, { useUnifiedTopology: true });
  await client.connect();
  try {
    const db = client.db();
    // nextOrderCode espera el documento anterior, como lo devuelve MongoWrapper
    const Counter = {
      findOneAndUpdate: async (q, u, o) => (await db.collection("counters").findOneAndUpdate(q, u, o)).value,
    };

    const pending = [];
    for (const name of COLLECTIONS) {
      const docs = await db.collection(name).find(WITHOUT_CODE).project({ date: 1 }).toArray();
      docs.forEach((d) => pending.push({ name, _id: d._id, date: d.date ? new Date(d.date).getTime() || 0 : 0 }));
      console.log(`${name}: ${docs.length} sin código`);
    }
    pending.sort((a, b) => a.date - b.date);

    const counter = await db.collection("counters").findOne({ _id: "orders" });
    console.log(`Base: ${db.databaseName} (${isLocal ? "local" : "REMOTA"}). Último correlativo: ${counter ? counter.seq : 0}`);
    if (!APPLY) return console.log(`Simulación: se asignarían ${pending.length} códigos. Usa --apply para escribir.`);

    let done = 0;
    for (const p of pending) {
      const order_code = await nextOrderCode(Counter);
      const r = await db.collection(p.name).updateOne({ _id: p._id, ...WITHOUT_CODE }, { $set: { order_code } });
      done += r.modifiedCount;
    }
    console.log(`Códigos asignados: ${done} de ${pending.length}`);
  } finally {
    await client.close();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
