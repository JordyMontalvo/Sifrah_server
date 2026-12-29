import db from "../../../components/db";
import lib from "../../../components/lib";
import { requireAdmin } from "../../../components/adminAuth";
import { review, assign } from "../../../lib/orderCodeAssignment";

// GET: qué códigos recibirían los pedidos antiguos, sin escribir.
// POST { action: "assign", backup: true }: los asigna.

const { Affiliation, Activation, Counter, AuditLog } = db;
const { error, success, midd, rand } = lib;

async function collections() {
  const [affiliations, activations, counters] = await Promise.all(
    [Affiliation, Activation, Counter].map((model) => model._getCollection())
  );
  return { affiliations, activations, counters };
}

export default async (req, res) => {
  await midd(req, res);
  const auth = await requireAdmin(req, res);
  if (!auth) return;

  try {
    const cols = await collections();
    if (req.method === "GET") return res.json(success({ review: await review(cols) }));
    if (req.method !== "POST") return res.json(error("method not allowed"));

    const body = req.body || {};
    if (body.action !== "assign") return res.json(error("Acción no válida."));
    if (body.backup !== true) return res.json(error("Confirma primero que hay una copia de seguridad de hoy."));

    const result = await assign(cols);
    await AuditLog.insert({
      id: rand(),
      date: new Date(),
      admin_id: auth.user.id,
      action: "assign_order_codes",
      collection: "counters",
      target_id: "orders-annual",
      state_after: { assigned: result.assigned, total: result.total, pending: result.pending, repeated: result.repeated, altered: result.altered },
    });
    return res.json(success({ review: result }));
  } catch (e) {
    console.error("[order-codes]", e);
    return res.json(error(e.message || "No se pudo completar."));
  }
};
