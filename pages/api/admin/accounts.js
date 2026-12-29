import bcrypt from "bcrypt";
import db from "../../../components/db";
import lib from "../../../components/lib";
import { requireAdmin } from "../../../components/adminAuth";
import { AREAS } from "../../../lib/adminAccess";

// Cuentas del equipo para Gestión de pedidos. Solo las administra una cuenta
// con acceso completo (requireAdmin rechaza a las de equipo).

const { AdminAccount, User, Office, Session, AuditLog } = db;
const { error, success, midd, rand } = lib;

const text = (v, max = 120) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "");

const toPublic = (a) => ({
  id: a.id,
  name: a.name,
  login: a.login,
  active: a.active !== false,
  areas: (a.access && a.access.areas) || [],
  offices: (a.access && a.access.offices) || [],
  management: !!(a.access && a.access.management),
  created_at: a.created_at || null,
});

async function readAccess(body) {
  const areas = AREAS.filter((area) => Array.isArray(body.areas) && body.areas.includes(area));
  if (!areas.length) return { error: "Elige al menos un área." };

  let offices = [];
  if (areas.includes("despachos")) {
    const known = new Set((await Office.find({})).map((o) => String(o.id)));
    offices = [...new Set((Array.isArray(body.offices) ? body.offices : []).map(String))].filter(
      (id) => id === "all" || id === "none" || known.has(id)
    );
    if (offices.includes("all")) offices = ["all"];
    if (!offices.length) return { error: "Elige al menos una sede para Despachos." };
  }
  return { access: { areas, offices, management: body.management === true && areas.includes("comercial") } };
}

async function save(body, auth) {
  const current = body.id ? await AdminAccount.findOne({ id: text(body.id) }) : null;
  if (body.id && !current) return error("Cuenta no encontrada.");

  const name = text(body.name);
  if (!name) return error("Indica el nombre de la persona.");

  const login = current ? current.login : text(body.login).toLowerCase();
  if (!/^[a-z0-9._@+-]{4,80}$/.test(login)) {
    return error("El usuario debe tener al menos 4 caracteres, sin espacios. Puede ser un correo o un DNI.");
  }
  if (!current) {
    const taken =
      login === "admin" ||
      (await AdminAccount.findOne({ login })) ||
      (await User.findOne({
        type: "admin",
        $or: [{ email: login }, { dni: login.toUpperCase() }, { id: login }],
      }));
    if (taken) return error("Ese usuario ya está en uso.");
  }

  const password = typeof body.password === "string" ? body.password : "";
  if (!current && !password) return error("Define una contraseña para la cuenta.");
  if (password && (password.length < 8 || Buffer.byteLength(password) > 72)) {
    return error("La contraseña debe tener entre 8 y 72 caracteres.");
  }

  const parsed = await readAccess(body);
  if (parsed.error) return error(parsed.error);

  const values = { name, access: parsed.access, active: body.active !== false, updated_at: new Date() };
  if (password) values.password = await bcrypt.hash(password, 12);

  const id = current ? current.id : rand() + rand();
  if (current) {
    await AdminAccount.update({ id }, values);
    // Los cambios rigen desde el siguiente ingreso y no queda una sesión anterior abierta
    await Session.deleteMany({ id, kind: "staff" });
  } else {
    await AdminAccount.insert({ id, login, created_at: new Date(), created_by: auth.user.id, ...values });
  }

  await lib.createAuditLog(AuditLog, {
    collection: "admin_accounts",
    action: current ? "update_account" : "create_account",
    target_id: id,
    admin_id: auth.user.id,
    state_before: current ? { access: current.access, active: current.active !== false } : null,
    state_after: { access: parsed.access, active: values.active, password_changed: !!password },
  });
  return success({ id });
}

export default async (req, res) => {
  await midd(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();
  const auth = await requireAdmin(req, res);
  if (!auth) return;

  if (req.method === "GET") {
    const [accounts, offices] = await Promise.all([AdminAccount.find({}), Office.find({})]);
    return res.json(success({
      accounts: accounts.map(toPublic).sort((a, b) => a.name.localeCompare(b.name)),
      offices: offices.map((o) => ({ id: String(o.id), name: o.name })),
    }));
  }
  if (req.method === "POST") return res.json(await save(req.body || {}, auth));
  return res.status(405).json(error("method not allowed"));
};
