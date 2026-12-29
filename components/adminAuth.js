import db from "./db";
import lib from "./lib";
const { getClientIp } = require("./client-ip");
const { isInternal } = require("../lib/adminAccess");

const { Session, User, AdminAccount } = db;
const { error } = lib;

export function getSessionValue(req) {
  const auth = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (auth && typeof auth === "string") {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }

  const headerSession = req.headers && (req.headers["x-session"] || req.headers["X-Session"]);
  if (headerSession && typeof headerSession === "string") return headerSession.trim();

  const q = req.query && (req.query.session || req.query._session);
  if (q && typeof q === "string") return q.trim();

  const b = req.body && (req.body.session || req.body._session);
  if (b && typeof b === "string") return b.trim();

  return null;
}

/**
 * Exige una sesión del panel. Las cuentas de equipo se rechazan salvo que el
 * endpoint las admita con { staff: true } y controle él mismo sus permisos.
 */
export async function requireAdmin(req, res, { staff = false } = {}) {
  const value = getSessionValue(req);
  if (!value) {
    res.statusCode = 401;
    res.json(error("missing session"));
    return null;
  }

  const session = await Session.findOne({ value });
  if (!session) {
    res.statusCode = 401;
    res.json(error("invalid session"));
    return null;
  }
  if (session.closedAt || session.closed_at || session.revokedAt || session.revoked_at) {
    res.statusCode = 401;
    res.json(error("invalid session"));
    return null;
  }

  if (session.kind === "staff") {
    const account = await AdminAccount.findOne({ id: session.id });
    if (!account || account.active === false) {
      res.statusCode = 401;
      res.json(error("invalid session"));
      return null;
    }
    if (!staff && !isInternal(req)) {
      res.statusCode = 403;
      res.json({ error: true, code: "NO_PERMISSION", msg: "Tu cuenta no tiene permiso para esta sección." });
      return null;
    }
    return { user: { ...account, is_staff: true }, session, value };
  }

  const user = await User.findOne({ id: session.id });
  if (!user || user.type !== "admin") {
    res.statusCode = 403;
    res.json(error("forbidden"));
    return null;
  }

  return { user, session, value };
}

/**
 * Exige una sesion valida (de usuario, no necesariamente admin).
 * Acepta la sesion en Authorization: Bearer, x-session, query o body,
 * porque la app todavia la envia por query string en varios endpoints.
 */
export async function requireSession(req, res) {
  const value = getSessionValue(req);
  if (!value) {
    res.statusCode = 401;
    res.json(error("missing session"));
    return null;
  }

  const session = await Session.findOne({ value });
  if (!session) {
    res.statusCode = 401;
    res.json(error("invalid session"));
    return null;
  }
  if (session.closedAt || session.closed_at || session.revokedAt || session.revoked_at) {
    res.statusCode = 401;
    res.json(error("invalid session"));
    return null;
  }

  return { session, value };
}

export function getClientInfo(req) {
  const userAgent = (req.headers && (req.headers["user-agent"] || req.headers["User-Agent"])) || null;

  return { userAgent, ip: getClientIp(req) };
}

