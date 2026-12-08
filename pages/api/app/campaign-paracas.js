import db from "../../../components/db"
import lib from "../../../components/lib"
import { computeRankProgress, computeTeamVolume } from "../../../lib/rankProgress"
import { rankIndex } from "../../../lib/rankBonusConfig"
import { isSameAffiliationPeriod } from "../../../lib/promotionEligibility"
import {
  CAMPAIGN_ID,
  normalizeCampaign,
  campaignRange,
  campaignStatus,
  maxRankBefore,
  lastCycles,
  pickOpenPeriod,
  computePersonalPurchases,
} from "../../../lib/paracasCampaign"

const {
  User, Session, Tree, Banner, Closed, Activation, Affiliation, Product, Period, CampaignParticipant,
} = db
const { error, success, midd } = lib

const BRONCE_IDX = rankIndex("BRONCE")
const PLATA_IDX = rankIndex("PLATA")

export default async (req, res) => {
  await midd(req, res)
  if (req.method !== "GET") return res.json(error("invalid method"))

  const session = await Session.findOne({ value: req.query.session })
  if (!session) return res.json(error("invalid session"))

  const user = await User.findOne({ id: session.id })
  if (!user) return res.json(error("user not found"))

  const campaign = normalizeCampaign(await Banner.findOne({ id: CAMPAIGN_ID }))
  const status = campaignStatus(campaign)
  const publicCampaign = {
    title: campaign.title,
    description: campaign.description,
    banner: campaign.banner,
    bannerMobile: campaign.bannerMobile,
    startDate: campaign.startDate,
    endDate: campaign.endDate,
    enabled: campaign.enabled,
    status,
  }

  if (!campaign.enabled) return res.json(success({ campaign: publicCampaign, qualification: null }))
  if (!user.tree && !user.affiliated) return res.json(success({ campaign: publicCampaign, qualification: null }))

  try {
    const { start, end } = campaignRange(campaign)
    const now = new Date()
    const upTo = now < end ? now : end

    const [treeList, usersList, closeds, activations, affiliations, products, periods] = await Promise.all([
      Tree.find({}),
      User.find({ tree: true }),
      Closed.find({}),
      Activation.find({ userId: user.id, status: "approved" }),
      Affiliation.find({ userId: user.id, status: "approved" }),
      Product.find({}),
      Period.find({ status: "open" }),
    ])
    const catalogById = new Map((products || []).map((p) => [String(p.id), p]))
    const period = pickOpenPeriod(periods)

    // ---- Carril (congelado para que llegar a Plata durante la campaña no cambie la tarjeta) ----
    let track
    const participant = await CampaignParticipant.findOne({ campaign: CAMPAIGN_ID, userId: user.id })
    if (participant && participant.startDate === campaign.startDate && participant.rules === 2) {
      track = participant.track
    } else {
      const preIdx = maxRankBefore(user, closeds, start)
      // Plata o superior: Volumen de equipo solo si hay puntaje global positivo en los
      // tres últimos cierres; si no, solo queda Compras personales.
      if (preIdx < PLATA_IDX) track = "first_silver"
      else track = lastCycles(user, closeds, start, 3).length ? "team" : "none"
      if (status !== "upcoming") {
        const doc = { campaign: CAMPAIGN_ID, userId: user.id, startDate: campaign.startDate, track, rules: 2, maxRankBefore: preIdx, createdAt: (participant && participant.createdAt) || new Date() }
        if (participant) await CampaignParticipant.update({ _id: participant._id }, doc)
        else await CampaignParticipant.insert(doc)
      }
    }

    // ---- 5. Compras personales ----
    const personal = computePersonalPurchases({
      user,
      affiliations,
      activations,
      catalogById,
      period,
      from: start,
      to: upTo,
      isSameAffiliationPeriod,
      targets: campaign.targets,
    })

    // ---- 4. Tu primer Plata (rango del ciclo según la pestaña Rango) ----
    const progress = computeRankProgress(user, usersList, treeList)
    const cycleIdx = rankIndex(progress.currentRank)
    const bronceDone = cycleIdx >= BRONCE_IDX
    const plataDone = cycleIdx >= PLATA_IDX
    // Mismo requisito de promociones del mes para las tres tarjetas (meta configurable, 2 por defecto)
    const promotionTarget = Math.max(0, Number(campaign.targets.promotions) || 0)
    const promotionsDone = personal.promotions.current >= promotionTarget
    const promotions = {
      current: Math.min(personal.promotions.current, promotionTarget),
      target: promotionTarget,
      completed: promotionsDone,
    }
    const promotionAcquired = promotionsDone
    const promotionCount = promotions.current
    const firstSilver = {
      active: track === "first_silver",
      currentRankLabel: progress.currentRankLabel,
      milestones: [
        { key: "BRONCE", label: "Bronce", done: bronceDone },
        { key: "PLATA", label: "Plata", done: plataDone },
      ],
      nextLabel: !bronceDone ? "Bronce" : !plataDone ? "Plata" : null,
      reachedSilver: plataDone,
      promotionAcquired,
      promotionCount,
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
      const current = computeTeamVolume(user, usersList, treeList)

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

    return res.json(success({ campaign: publicCampaign, qualification: { track, firstSilver, personal, team } }))
  } catch (e) {
    console.error("[campaign-paracas]", e)
    return res.json(error("could not compute qualification"))
  }
}
