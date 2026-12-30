// Permisos del panel. Un administrador (users.type = "admin") tiene acceso
// completo. Las cuentas de equipo viven aparte, en `admin_accounts`, para no
// mezclarlas con los socios; solo pueden usar Gestión de pedidos y dentro de
// las áreas y sedes que se les asignen:
//   access: { areas: [...], offices: ["all" | "none" | id de sede], management }
// En `offices`, "none" son los pedidos sin sede (delivery).

const AREAS = ["comercial", "finanzas", "despachos"];

const ACTION_AREA = {
  approve: "finanzas",
  reject: "finanzas",
  correct_payment: "finanzas",
  register_received: "finanzas",
  add_extra_payment: "finanzas",
  remove_extra_payment: "finanzas",
  request_cancel: "finanzas",
  set_proof: "finanzas",
  register_delivery: "despachos",
  register_shipment: "despachos",
  change_office: "despachos",
};

const FULL_ACCESS = { full: true, areas: AREAS, offices: ["all"], management: true };

/** Acceso efectivo. Lo que falta o no se reconoce no otorga permiso. */
function accessOf(user) {
  if (!user || !user.is_staff) return FULL_ACCESS;
  const a = user.access || {};
  return {
    full: false,
    areas: AREAS.filter((area) => (a.areas || []).includes(area)),
    offices: (a.offices || []).map(String),
    management: a.management === true,
  };
}

const canUseArea = (access, area) => access.areas.includes(area);

function canDispatchOffice(access, office) {
  if (access.offices.includes("all")) return true;
  return access.offices.includes(office == null || office === "" ? "none" : String(office));
}

/** Datos de la cuenta que recibe el panel; nunca incluye la contraseña. */
function publicAccount(user) {
  return {
    id: user.id,
    dni: user.dni,
    name: user.name,
    lastName: user.lastName,
    email: user.email,
    type: "admin",
    access: accessOf(user),
  };
}

// Gestión de pedidos ejecuta los endpoints anteriores dentro del servidor. La
// marca es un símbolo en `req`: no se puede enviar en una petición HTTP.
const INTERNAL = Symbol.for("sifrah.gestion-pedidos");
const isInternal = (req) => req[INTERNAL] === true;

module.exports = { AREAS, ACTION_AREA, accessOf, canUseArea, canDispatchOffice, publicAccount, INTERNAL, isInternal };
