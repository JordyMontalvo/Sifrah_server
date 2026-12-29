/**
 * Pasa los pedidos al código único anual (SF-26-000029). Hace lo mismo que la
 * pantalla «Códigos de pedido» del panel; sirve para correrlo desde un servidor.
 *
 *   node scripts/backfill_order_codes.js            -> simulación, no escribe
 *   node scripts/backfill_order_codes.js --apply    -> escribe
 *
 * Se puede repetir sin riesgo: no cambia los que ya tienen el formato nuevo.
 * Fuera de una base local exige además --allow-remote. Haz una copia antes.
 */
require("dotenv").config();
const { MongoClient } = require("mongodb");
const { review, assign } = require("../lib/orderCodeAssignment");

const APPLY = process.argv.includes("--apply");
const URL = process.env.DB_URL || process.env.MONGODB_URI;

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
    const cols = {
      affiliations: db.collection("affiliations"),
      activations: db.collection("activations"),
      counters: db.collection("counters"),
    };
    console.log(`Base: ${db.databaseName} (${isLocal ? "local" : "REMOTA"})`);
    const r = await review(cols);
    console.log(`Pedidos únicos: ${r.total}`, r.kinds);
    for (const y of r.years) {
      console.log(`${y.year}: ${y.coded} ya tienen código, ${y.pending} por asignar (${y.first ? `${y.first} a ${y.last}` : "nada"})`);
    }
    if (r.undated.length) console.log("Sin fecha válida:", r.undated.join(", "));
    if (!APPLY) return console.log("Simulación: no se escribió nada. Usa --apply para escribir.");

    const done = await assign(cols);
    console.log(`Asignados: ${done.assigned}. Pedidos antes: ${done.before}. Después: ${done.total}`);
    console.log(`Sin código nuevo: ${done.pending}. Repetidos: ${done.repeated}. Con otros datos cambiados: ${done.altered}`);
    if (done.altered) console.log("Revisa si alguien los estaba usando:", done.altered_orders.join(", "));
    if (done.pending || done.repeated || done.altered) process.exitCode = 1;
  } finally {
    await client.close();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
