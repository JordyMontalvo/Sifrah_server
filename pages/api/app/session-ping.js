import db from "../../../components/db";
import lib from "../../../components/lib";
import { getSessionValue } from "../../../components/adminAuth";

const { Session } = db;
const { error, success, midd } = lib;

/**
 * Comprueba la sesión del socio y, si es válida, registra actividad.
 *
 * La app lo llama al volver a la pestaña (para cerrar la sesión de un socio
 * eliminado o bloqueado mientras tenía la app abierta) y mientras el socio está
 * activo (para que el servidor no la venza por inactividad).
 * La política (15 min, estado del usuario) vive en lib/sessionPolicy.js y se
 * aplica en Session.findOne.
 */
export default async (req, res) => {
  await midd(req, res);
  if (req.method === "OPTIONS") return res.status(200).end();

  const value = getSessionValue(req);
  if (!value) return res.json(error("invalid session"));

  const session = await Session.findOne({ value });
  if (!session) return res.json(error("invalid session"));

  res.setHeader("Cache-Control", "no-store");
  return res.json(success({ active: true }));
};
