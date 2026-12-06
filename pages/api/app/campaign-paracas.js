import db from "../../../components/db"
import lib from "../../../components/lib"
import { computeRankProgress } from "../../../lib/rankProgress"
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
  organizationIds,
  teamVolumeInRange,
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
    if (participant && participant.startDate === campaign.startDate) {
      track = participant.track
    } else {
      const preIdx = maxRankBefore(user, closeds, start)
      track = preIdx >= PLATA_IDX ? "team" : "first_silver"
      if (status !== "upcoming") {
        const doc = { campaign: CAMPAIGN_ID, userId: user.id, startDate: campaign.startDate, track, maxRankBefore: preIdx, createdAt: new Date() }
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
    const promotionAcquired = personal.promotions.current > 0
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
      completed: plataDone && promotionAcquired,
    }

    // ---- 6. Volumen de equipo ----
    let team = { active: track === "team" }
    if (team.active) {
      const cycles = lastCycles(user, closeds, start, 3)
      const average = cycles.length ? Math.round(cycles.reduce((s, c) => s + c.points, 0) / cycles.length) : 0
      const goal = Math.round(average * (1 + campaign.targets.teamGrowthPercent / 100))

      const usersById = new Map(usersList.map((u) => [u.id, u]))
      const orgIds = organizationIds(user.id, treeList, usersById)
      const [orgActivations, orgAffiliations] = await Promise.all([
        Activation.find({ userId: { $in: orgIds }, status: "approved" }),
        Affiliation.find({ userId: { $in: orgIds }, status: "approved" }),
      ])
      const current = teamVolumeInRange(orgActivations, orgAffiliations, start, upTo)

      team = {
        active: true,
        cycles,
        average,
        growthPercent: campaign.targets.teamGrowthPercent,
        goal,
        current,
        missing: Math.max(0, goal - current),
        percent: goal > 0 ? Math.min(100, Math.round((current / goal) * 100)) : 0,
        completed: goal > 0 && current >= goal,
      }
    }

    return res.json(success({ campaign: publicCampaign, qualification: { track, firstSilver, personal, team } }))
  } catch (e) {
    console.error("[campaign-paracas]", e)
    return res.json(error("could not compute qualification"))
  }
}
