import db from "../../../components/db";
import lib from "../../../components/lib";
import { requireAdmin } from "../../../components/adminAuth";
import { isPromotionProduct } from "../../../lib/productCatalog";
import { unitCost, validItems } from "../../../lib/orderCatalog";

// Contenido de los packs y costo de los productos. Vale para las compras que
// se registren después: las anteriores conservan lo que tenían guardado.

const { Product, ProductCost, AuditLog } = db;
const { error, success, midd } = lib;

const MAX_COST = 100000;

async function list() {
  const [products, costs] = await Promise.all([Product.find({}), ProductCost.find({})]);
  const byId = new Map(costs.map((c) => [String(c.id), c]));
  return products
    .map((p) => {
      const own = byId.get(String(p.id));
      return {
        id: String(p.id),
        code: p.code || "",
        name: p.name || "Sin nombre",
        price: Number(p.price) || 0,
        is_promotion: isPromotionProduct(p),
        items: validItems(p.pack_items).map((c) => ({ id: String(c.id), quantity: c.quantity })),
        cost: own && typeof own.cost === "number" ? own.cost : null,
        total_cost: unitCost(p, byId),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function save(body, auth) {
  const products = await Product.find({});
  const product = products.find((p) => String(p.id) === String(body.id));
  if (!product) return error("Producto no encontrado.");
  const previous = await ProductCost.findOne({ id: product.id });
  const before = { cost: previous && previous.cost != null ? previous.cost : null, items: product.pack_items || [] };
  const after = { ...before };

  if ("cost" in body) {
    const cost = body.cost === "" || body.cost === null ? null : Number(body.cost);
    if (cost !== null && (!Number.isFinite(cost) || cost < 0 || cost > MAX_COST)) return error("El costo no es válido.");
    after.cost = cost === null ? null : Math.round(cost * 100) / 100;
  }

  if ("items" in body) {
    if (!isPromotionProduct(product)) return error("Solo una promoción puede contener otros productos.");
    const items = [];
    for (const item of Array.isArray(body.items) ? body.items : []) {
      const component = products.find((p) => String(p.id) === String(item && item.id));
      if (!component || isPromotionProduct(component)) return error("Elige productos del catálogo que no sean promociones.");
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 999) return error("Las cantidades deben ser números enteros desde 1.");
      if (items.some((c) => String(c.id) === String(component.id))) return error(`${component.name} está repetido.`);
      items.push({ id: component.id, name: component.name, quantity: item.quantity });
    }
    after.items = items;
  }

  if ("cost" in body) {
    await ProductCost.findOneAndUpdate(
      { id: product.id },
      { $set: { cost: after.cost, updated_at: new Date(), updated_by: auth.user.id } },
      { upsert: true }
    );
  }
  if ("items" in body) await Product.update({ id: product.id }, { pack_items: after.items });

  await lib.createAuditLog(AuditLog, {
    collection: "products",
    action: "update_pack_cost",
    target_id: product.id,
    admin_id: auth.user.id,
    state_before: before,
    state_after: after,
  });
  return success();
}

export default async (req, res) => {
  await midd(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  const auth = await requireAdmin(req, res);
  if (!auth) return;
  if (req.method === "GET") return res.json(success({ products: await list() }));
  if (req.method === "POST") return res.json(await save(req.body || {}, auth));
  return res.status(405).json(error("method not allowed"));
};
