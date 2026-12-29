/**
 * Política de sesiones de socios (la app), aplicada en el servidor.
 *
 * Antes la inactividad solo se controlaba en el navegador y la sesión nunca
 * expiraba en el servidor: un socio eliminado por el cierre (que no borra
 * sesiones) o una pestaña olvidada seguían navegando con normalidad.
 *
 * Una sesión de socio deja de ser válida cuando:
 *  - fue cerrada o revocada,
 *  - el usuario ya no existe, o está eliminado o bloqueado,
 *  - pasaron más de 15 minutos sin actividad (last_seen_at; si falta, created_at).
 *
 * Las sesiones del panel de administración (kind "admin" o usuario type "admin")
 * no cambian de comportamiento.
 */

const SESSION_IDLE_TIMEOUT_MS = 15 * 60 * 1000;
// Para no escribir en cada petición: la marca de actividad se refresca como máximo cada minuto.
const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;

const BLOCKED_STATUSES = new Set(["eliminated", "blocked"]);

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function isClosed(session) {
  return !!(session.closedAt || session.closed_at || session.revokedAt || session.revoked_at);
}

function isAdminSession(session) {
  return session && (session.kind === "admin" || session.kind === "staff");
}

/** Última actividad conocida de la sesión. */
function lastActivityOf(session) {
  return toDate(session.last_seen_at) || toDate(session.created_at) || toDate(session.createdAt);
}

/**
 * Decide si una sesión de socio sigue siendo válida.
 * Devuelve { valid, reason, touch }: touch indica que conviene actualizar last_seen_at.
 */
function evaluateSession(session, user, now = new Date()) {
  if (!session) return { valid: false, reason: "missing", touch: false };
  if (isClosed(session)) return { valid: false, reason: "closed", touch: false };

  // Panel de administración: sin cambios
  if (isAdminSession(session)) return { valid: true, reason: "admin", touch: false };

  if (!user) return { valid: false, reason: "user_missing", touch: false };
  if (user.type === "admin") return { valid: true, reason: "admin_user", touch: false };
  if (BLOCKED_STATUSES.has(user.status)) return { valid: false, reason: `user_${user.status}`, touch: false };

  const last = lastActivityOf(session);
  // Sesiones antiguas sin ninguna marca de tiempo: no se puede saber su inactividad
  if (!last) return { valid: false, reason: "no_activity_record", touch: false };

  const idle = now.getTime() - last.getTime();
  if (idle > SESSION_IDLE_TIMEOUT_MS) return { valid: false, reason: "idle", touch: false };

  return { valid: true, reason: "ok", touch: idle > SESSION_TOUCH_INTERVAL_MS };
}

module.exports = {
  SESSION_IDLE_TIMEOUT_MS,
  SESSION_TOUCH_INTERVAL_MS,
  evaluateSession,
  lastActivityOf,
  isAdminSession,
};
