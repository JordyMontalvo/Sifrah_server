import db  from "../../../components/db"
import lib from "../../../components/lib"
import {
  ensureOrderCode,
  orderedUnits,
  pickedUnits,
  isPickupOrder,
  pickupProgress,
  officeChangeBlockReason,
} from "../../../lib/orderTracking"

const { User, Session, Activation, Product, Affiliation, Office, Counter } = db
const { error, success, midd } = lib

function buildOperationHistory(activations, affiliations) {
  const acts = (activations || []).map((a) => ({
    ...a,
    type: a.type || "activation",
  }));

  const affs = (affiliations || []).map((a) => ({
    id: a.id,
    order_code: a.order_code,
    date: a.date,
    approved_at: a.approved_at,
    period_key: a.period_key,
    period_label: a.period_label,
    products: a.products || [],
    plan: a.plan,
    price: Number(a.plan?.amount ?? a.price ?? 0),
    points: Number(a.plan?.affiliation_points ?? 0),
    voucher: a.voucher || a.voucher2 || null,
    status: a.status,
    office: a.office,
    office_changed: a.office_changed === true,
    delivered: a.delivered === true,
    delivery_info: a.delivery_info,
    type: "affiliation",
  }));

  return [...acts, ...affs].sort((a, b) => {
    const da = new Date(a.approved_at || a.date || 0).getTime();
    const db = new Date(b.approved_at || b.date || 0).getTime();
    return db - da;
  });
}

// Datos de Mis compras: código, avance del recojo, productos con sus
// unidades y si el socio todavía puede cambiar la sede.
function withOrderTracking(order, catalogById, officesById) {
  const office = order.office ? officesById.get(String(order.office)) : null;
  const products = (order.products || [])
    .filter((p) => orderedUnits(p) > 0)
    .map((p) => {
      const catalog = catalogById.get(String(p.id));
      return {
        id: p.id,
        name: p.name || (catalog && catalog.name) || "Producto",
        img: p.img || (catalog && catalog.img) || null,
        ordered: orderedUnits(p),
        picked: pickedUnits(p, order),
      };
    });

  return {
    ...order,
    products,
    pickup: { ...pickupProgress(order), method: isPickupOrder(order) ? "pickup" : "delivery" },
    office_info: office ? { id: office.id, name: office.name, address: office.address || "" } : null,
    can_change_office: officeChangeBlockReason(order) === "",
    boleta_available: order.status === "approved",
  };
}

// Mueve el stock reservado del pedido de una sede a otra. Mismo criterio que la
// aprobación (descuenta por posición del producto en el pedido).
async function moveOfficeStock(products, fromId, toId) {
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

async function changeOffice(user, body) {
  const { id, type, office_id: officeId } = body || {};
  if (!id || !officeId) return error("Faltan datos para cambiar la sede.");

  const Model = type === "affiliation" ? Affiliation : Activation;
  const order = await Model.findOne({ id, userId: user.id });
  const reason = officeChangeBlockReason(order);
  if (reason) return error(reason);
  if (String(order.office) === String(officeId)) return error("Elige una sede distinta a la actual.");

  const office = await Office.findOne({ id: officeId, active: { $ne: false } });
  if (!office) return error("La sede elegida no está disponible.");

  // Se vuelve a validar al guardar: si entre la lectura y la escritura se
  // recogió una unidad o se usó el cambio, el filtro no encuentra el pedido.
  const previous = await Model.findOneAndUpdate(
    {
      id,
      userId: user.id,
      status: "approved",
      office: order.office,
      office_changed: { $ne: true },
      delivered: { $ne: true },
      "products.picked": { $not: { $gt: 0 } },
    },
    {
      $set: {
        office: office.id,
        office_changed: true,
        office_changed_at: new Date(),
        previous_office: order.office || null,
      },
    }
  );
  if (!previous) return error("El pedido ya no permite cambiar de sede.");

  await moveOfficeStock(order.products, order.office, office.id);

  return success({ office: { id: office.id, name: office.name, address: office.address || "" } });
}

export default async (req, res) => {
  await midd(req, res)

  let { session } = req.query

  // valid session
  session = await Session.findOne({ value: session })
  if(!session) return res.json(error('invalid session'))

  // check verified
  const user = await User.findOne({ id: session.id })
  // if(!user.verified) return res.json(error('unverified user'))

  if (req.method == 'POST') {
    if (req.body && req.body.action === "change_office") {
      return res.json(await changeOffice(user, req.body))
    }
    return res.json(error("Acción no válida."))
  }

  if(req.method == 'GET') {
    // obtener catálogo de productos con subdescription
    const products = await Product.find({})

    const activations = await Activation.find({
      userId: user.id,
      order_type: { $ne: "savings_bonus" },
    })
    const affiliations = await Affiliation.find({ userId: user.id })

    // Código único por pedido: los que aún no tienen lo reciben ahora
    for (const a of activations) a.order_code = await ensureOrderCode(Activation, a, Counter)
    for (const a of affiliations) a.order_code = await ensureOrderCode(Affiliation, a, Counter)

    const offices = await Office.find({})
    const officesById = new Map(offices.map((o) => [String(o.id), o]))
    const catalogById = new Map(products.map((p) => [String(p.id), p]))

    const history = buildOperationHistory(activations, affiliations)
      .map((order) => withOrderTracking(order, catalogById, officesById))

    // response
    return res.json(success({
      name:       user.name,
      lastName: user.lastName,
      affiliated: user.affiliated,
      activated:  user.activated,
      plan:       user.plan,
      country:    user.country,
      photo:      user.photo,
      tree:       user.tree,

      activations: history,
      products,
    }))
  }
}
