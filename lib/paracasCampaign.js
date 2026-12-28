/**
 * Campaña «Viaja a Paracas»: configuración (doc en colección banner) y cálculo de calificación.
 *
 * Reglas de tarjetas según rango máximo histórico ANTES del inicio de la campaña:
 *   - Inferior a Plata o sin rango → «Tu primer Plata» activa, «Volumen de equipo» bloqueada.
 *   - Plata o superior            → «Tu primer Plata» bloqueada, «Volumen de equipo» activa.
 * El carril se congela (colección campaign_participants) para que un socio que alcanza
 * Plata por primera vez durante la campaña siga viendo su avance en «Tu primer Plata».
 */
import { rankIndex } from "./rankBonusConfig"
import { displayLabel } from "./rankProgress"
import { isPromotionProduct } from "./productCatalog"
import { isSameAffiliationPeriod } from "./promotionEligibility"

const CAMPAIGN_ID = "campaign_paracas"
const LIMA_OFFSET = "-05:00"

const DEFAULT_CAMPAIGN = {
  id: CAMPAIGN_ID,
  enabled: true,
  title: "Viaje a Paracas",
  description: "Full day con todo pagado",
  banner: "",
  bannerMobile: "",
  startDate: "2026-12-04",
  endDate: "2027-01-03",
  // promotions: requisito único de promociones del mes para las tres tarjetas
  // (Tu primer Plata, Compras personales y Volumen de equipo).
  targets: { activation: 160, points: 640, promotions: 2, teamGrowthPercent: 20 },
}

function isIsoDate(v) {
  return typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(v + "T00:00:00Z").getTime())
}

function normalizeCampaign(doc) {
  const c = { ...DEFAULT_CAMPAIGN, ...(doc || {}) }
  c.targets = { ...DEFAULT_CAMPAIGN.targets, ...((doc && doc.targets) || {}) }
  delete c._id
  return c
}

/** Rango inclusivo en hora de Lima. */
function campaignRange(c) {
  return {
    start: new Date(`${c.startDate}T00:00:00.000${LIMA_OFFSET}`),
    end: new Date(`${c.endDate}T23:59:59.999${LIMA_OFFSET}`),
  }
}

function campaignStatus(c, now = new Date()) {
  const { start, end } = campaignRange(c)
  if (now < start) return "upcoming"
  if (now > end) return "finished"
  return "active"
}

function toDate(v) {
  if (!v) return null
  const d = new Date(v)
  return isNaN(d.getTime()) ? null : d
}

/** Rango máximo alcanzado antes de `start` (índice en RANK_ORDER, -1 = sin rango). */
function maxRankBefore(user, closeds, start) {
  let max = -1
  const duringCampaign = new Set()
  const consider = (rank, date) => {
    const idx = rankIndex(rank)
    if (idx < 0) return
    const d = toDate(date)
    if (d && d >= start) {
      duringCampaign.add(idx)
      return
    }
    if (idx > max) max = idx
  }

  for (const h of user.rank_history || []) if (h) consider(h.rank, h.date)
  for (const doc of closeds || []) {
    for (const u of doc.users || []) {
      if ((u.user_id || u.userId || u.id) !== user.id) continue
      consider(u.rank, doc.date)
    }
  }
  // user.rank es el máximo histórico; se ignora si se obtuvo durante la campaña.
  const cur = rankIndex(user.rank)
  if (cur > max && !duringCampaign.has(cur)) max = cur
  return max
}

function closedEntryFor(doc, userId) {
  for (const u of doc.users || []) {
    if ((u.user_id || u.userId || u.id) === userId) return u
  }
  return null
}

/** Volumen de equipo de los últimos 3 cierres anteriores al inicio de la campaña. */
function lastCycles(user, closeds, start, count = 3) {
  // Especificación: tomar el puntaje global de los TRES ÚLTIMOS cierres anteriores a la
  // campaña y mostrar/promediar solo los que tengan puntaje positivo.
  return (closeds || [])
    .filter((d) => {
      const dd = toDate(d.date)
      return dd && dd < start
    })
    .sort((a, b) => new Date(b.date) - new Date(a.date))
    .slice(0, count)
    .reverse()
    .map((d) => {
      const entry = closedEntryFor(d, user.id)
      return {
        period: d.period_key || (d.period && d.period.key) || null,
        points: entry ? Math.round(Number(entry.total_points ?? entry.points ?? 0) || 0) : 0,
      }
    })
    .filter((c) => c.points > 0)
    .map((c, i) => ({ label: `Ciclo ${i + 1}`, ...c }))
}

/** Cuenta unidades de productos regulares y promociones en compras aprobadas del rango. */
function countPurchases(activations, catalogById, from, to) {
  let products = 0
  let promotions = 0
  for (const a of activations || []) {
    if (a.status !== "approved") continue
    const d = toDate(a.date)
    if (!d || d < from || d > to) continue
    for (const p of a.products || []) {
      const qty = Math.max(0, Number(p.total != null ? p.total : p.qty) || 0)
      const prod = catalogById.get(String(p.id)) || p
      if (isPromotionProduct(prod)) promotions += qty
      else products += qty
    }
  }
  return { products, promotions }
}

function limaMonthRange(now = new Date()) {
  const lima = new Date(now.getTime() - 5 * 3600 * 1000)
  const y = lima.getUTCFullYear()
  const m = lima.getUTCMonth()
  const pad = (n) => String(n).padStart(2, "0")
  const nextY = m === 11 ? y + 1 : y
  const nextM = m === 11 ? 0 : m + 1
  return {
    from: new Date(`${y}-${pad(m + 1)}-01T00:00:00.000${LIMA_OFFSET}`),
    to: new Date(new Date(`${nextY}-${pad(nextM + 1)}-01T00:00:00.000${LIMA_OFFSET}`).getTime() - 1),
  }
}

export {
  CAMPAIGN_ID,
  DEFAULT_CAMPAIGN,
  isIsoDate,
  normalizeCampaign,
  campaignRange,
  campaignStatus,
  maxRankBefore,
  lastCycles,
  countPurchases,
  limaMonthRange,
  displayLabel,
}

// ---------------------------------------------------------------------------
// Cálculos detallados (puntos 4, 5 y 6 de la especificación)
// ---------------------------------------------------------------------------

const ACTIVATION_THRESHOLD = 160

function approvalDate(doc) {
  return toDate(doc && (doc.approved_at || doc.date))
}

function inRange(d, from, to) {
  return !!d && d >= from && d <= to
}

/** Periodo abierto más reciente (ciclo en curso). */
function pickOpenPeriod(periods) {
  const open = (periods || []).filter((p) => p.status === "open")
  open.sort((a, b) => new Date(b.createdAt || b.date || 0) - new Date(a.createdAt || a.date || 0))
  return open[0] || null
}

function belongsToPeriod(doc, period) {
  if (!period) return false
  if (doc.period_key && period.key) return doc.period_key === period.key
  const d = approvalDate(doc)
  const start = toDate(period.createdAt || period.date)
  return !!(d && start && d >= start)
}

/** Expande las líneas de una compra a unidades {promo, points}. */
function unitsOf(activation, catalogById) {
  const out = []
  for (const p of activation.products || []) {
    const qty = Math.max(0, Number(p.total != null ? p.total : p.qty) || 0)
    const prod = catalogById.get(String(p.id)) || p
    const promo = isPromotionProduct(prod)
    const pts = promo ? 0 : Number(p.points != null ? p.points : prod.points) || 0
    for (let i = 0; i < qty; i++) out.push({ promo, points: pts })
  }
  return out
}

/**
 * Compras personales.
 * «Puntos adicionales»: puntos válidos SIN los usados para activar; la meta es targets.points (640).
 * - Inicio por afiliación (afiliación aprobada en el ciclo): primer indicador = puntaje del
 *   paquete; cuenta lo que el paquete exceda de 160 y todo lo comprado después.
 * - Inicio por activación: primer indicador = avance hacia 160 pts; cuenta lo comprado por
 *   encima de esos 160 (una compra de 452 aporta 292).
 * Solo cuentan compras aprobadas dentro del periodo de calificación. Las promociones no suman puntos.
 */
function computePersonalPurchases({ user, affiliations, activations, catalogById, period, from, to, isSameAffiliationPeriod, targets }) {
  const cycleAffs = (affiliations || []).filter(
    (a) => a.status === "approved" && isSameAffiliationPeriod(a, period && period.key, new Date())
  )
  const mode = cycleAffs.length ? "affiliation" : "activation"

  const approved = (activations || [])
    .filter((a) => a.status === "approved")
    .map((a) => ({ a, d: approvalDate(a) }))
    .filter((x) => x.d)
    .sort((x, y) => x.d - y.d)

  let productPoints = 0
  let promotions = 0
  for (const { a, d } of approved) {
    if (!inRange(d, from, to)) continue
    for (const u of unitsOf(a, catalogById)) if (u.promo) promotions++
  }

  // Los primeros 160 pts del ciclo activan; solo el excedente suma como adicional.
  let usedToActivate = 0
  const addBeyondActivation = (pts, counts) => {
    const used = Math.min(pts, ACTIVATION_THRESHOLD - usedToActivate)
    usedToActivate += used
    if (counts) productPoints += pts - used
  }

  let first
  if (mode === "affiliation") {
    const affPoints = cycleAffs.reduce((s, a) => s + (Number(a.plan && a.plan.affiliation_points) || 0), 0)
    const affDate = cycleAffs.map(approvalDate).filter(Boolean).sort((a, b) => a - b)[0] || null
    // Del paquete solo suma lo que exceda de 160.
    for (const a of [...cycleAffs].sort((x, y) => approvalDate(x) - approvalDate(y))) {
      addBeyondActivation(Number(a.plan && a.plan.affiliation_points) || 0, inRange(approvalDate(a), from, to))
    }
    for (const { a, d } of approved) {
      if (!inRange(d, from, to) || (affDate && d < affDate)) continue
      for (const u of unitsOf(a, catalogById)) productPoints += u.points
    }
    first = { mode, label: "Activación", active: true, current: Math.round(affPoints), target: null }
  } else {
    let running = 0
    for (const { a, d } of approved) {
      if (!belongsToPeriod(a, period)) continue
      for (const u of unitsOf(a, catalogById)) {
        addBeyondActivation(u.points, inRange(d, from, to))
        running += u.points
      }
    }
    const pts = Math.max(0, Math.round(Number(user.points) || running))
    first = { mode, label: "Activación", active: pts >= ACTIVATION_THRESHOLD, current: Math.min(pts, ACTIVATION_THRESHOLD), target: ACTIVATION_THRESHOLD }
  }

  const points = Math.floor(productPoints + 1e-6)

  return {
    first,
    // La clave sigue siendo `products` para no romper versiones de la app ya cargadas.
    products: { current: points, target: targets.points },
    promotions: { current: promotions, target: targets.promotions },
    completed: first.active && points >= targets.points && promotions >= targets.promotions,
  }
}

/** Ids de la organización (el socio y toda su red, sin eliminados). */
function organizationIds(rootId, treeList, usersById) {
  const treeById = new Map((treeList || []).map((n) => [n.id, n]))
  const ids = []
  const stack = [rootId]
  const seen = new Set()
  while (stack.length) {
    const id = stack.pop()
    if (seen.has(id)) continue
    seen.add(id)
    const u = usersById.get(id)
    if (id !== rootId && (!u || u.status === "eliminated")) continue
    ids.push(id)
    for (const c of (treeById.get(id) || {}).childs || []) stack.push(c)
  }
  return ids
}

/** Volumen de equipo acumulado en el periodo: puntos de compras y afiliaciones aprobadas de la organización. */
function teamVolumeInRange(orgActivations, orgAffiliations, from, to) {
  let total = 0
  for (const a of orgActivations || []) {
    if (a.status === "approved" && inRange(approvalDate(a), from, to)) total += Number(a.points) || 0
  }
  for (const a of orgAffiliations || []) {
    if (a.status === "approved" && inRange(approvalDate(a), from, to)) total += Number(a.plan && a.plan.affiliation_points) || 0
  }
  return Math.round(total)
}

export {
  ACTIVATION_THRESHOLD,
  pickOpenPeriod,
  computePersonalPurchases,
  organizationIds,
  teamVolumeInRange,
  approvalDate,
  inRange,
}

const RULES_VERSION = 2

/** Carril del socio: el congelado si sigue vigente; si no, el que le toca según su historial. */
function resolveTrack({ user, campaign, closeds, participant }) {
  if (participant && participant.startDate === campaign.startDate && participant.rules === RULES_VERSION) {
    return { track: participant.track, frozen: true }
  }
  const { start } = campaignRange(campaign)
  const preIdx = maxRankBefore(user, closeds, start)
  // Plata o superior: Volumen de equipo solo si hay puntaje global positivo en los
  // tres últimos cierres; si no, solo queda Compras personales.
  let track = "first_silver"
  if (preIdx >= rankIndex("PLATA")) track = lastCycles(user, closeds, start, 3).length ? "team" : "none"
  return { track, frozen: false, preIdx }
}

/**
 * Calificación completa de un socio. Única fuente de la regla: la usan la pestaña del socio
 * y el listado de calificados del admin.
 * `currentRank` es el rango del ciclo y `getTeamVolume` devuelve el puntaje global del equipo.
 * `qualifiedBy` lista las tarjetas activas completadas; con una basta para calificar.
 */
function evaluateQualification({
  user, campaign, track, closeds, activations, affiliations, catalogById, period, currentRank, getTeamVolume, now = new Date(),
}) {
  const { start, end } = campaignRange(campaign)

  // ---- 5. Compras personales ----
  const personal = computePersonalPurchases({
    user,
    affiliations,
    activations,
    catalogById,
    period,
    from: start,
    to: now < end ? now : end,
    isSameAffiliationPeriod,
    targets: campaign.targets,
  })

  // Mismo requisito de promociones del mes para las tres tarjetas (meta configurable, 2 por defecto)
  const promotionTarget = Math.max(0, Number(campaign.targets.promotions) || 0)
  const promotionsDone = personal.promotions.current >= promotionTarget
  const promotions = {
    current: Math.min(personal.promotions.current, promotionTarget),
    target: promotionTarget,
    completed: promotionsDone,
  }

  // ---- 4. Tu primer Plata (rango del ciclo según la pestaña Rango) ----
  const cycleIdx = rankIndex(currentRank)
  const bronceDone = cycleIdx >= rankIndex("BRONCE")
  const plataDone = cycleIdx >= rankIndex("PLATA")
  const firstSilver = {
    active: track === "first_silver",
    currentRankLabel: displayLabel(currentRank),
    milestones: [
      { key: "BRONCE", label: "Bronce", done: bronceDone },
      { key: "PLATA", label: "Plata", done: plataDone },
    ],
    nextLabel: !bronceDone ? "Bronce" : !plataDone ? "Plata" : null,
    reachedSilver: plataDone,
    promotionAcquired: promotionsDone,
    promotionCount: promotions.current,
    promotions,
    completed: plataDone && promotionsDone,
  }

  // ---- 6. Volumen de equipo ----
  let team = { active: track === "team", noHistory: track === "none" }
  if (team.active) {
    const cycles = lastCycles(user, closeds, start, 3)
    const average = cycles.length ? Math.round(cycles.reduce((s, c) => s + c.points, 0) / cycles.length) : 0
    const goal = Math.round(average * (1 + campaign.targets.teamGrowthPercent / 100))
    // Avance: puntaje global del equipo en tiempo real desde la red del socio.
    const current = getTeamVolume()
    team = {
      active: true,
      cycles,
      average,
      growthPercent: campaign.targets.teamGrowthPercent,
      goal,
      current,
      missing: Math.max(0, goal - current),
      percent: goal > 0 ? Math.min(100, Math.round((current / goal) * 100)) : 0,
      promotions,
      completed: goal > 0 && current >= goal && promotionsDone,
    }
  }

  const qualifiedBy = []
  if (firstSilver.active && firstSilver.completed) qualifiedBy.push("first_silver")
  if (personal.completed) qualifiedBy.push("personal")
  if (team.active && team.completed) qualifiedBy.push("team")

  return { qualification: { track, firstSilver, personal, team }, qualifiedBy }
}

export { RULES_VERSION, resolveTrack, evaluateQualification }
