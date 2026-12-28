import db from "../../../components/db"
import lib from "../../../components/lib"
import { requireAdmin } from "../../../components/adminAuth"
import { calculateRankForUser, calculateTotalPoints, computeTeamVolume } from "../../../lib/rankProgress"
import {
  CAMPAIGN_ID,
  normalizeCampaign,
  campaignStatus,
  pickOpenPeriod,
  resolveTrack,
  evaluateQualification,
} from "../../../lib/paracasCampaign"

const {
  User, Tree, Banner, Closed, Activation, Affiliation, Product, Period, CampaignParticipant,
} = db
const { error, success, midd } = lib

function groupBy(list, key) {
  const map = new Map()
  for (const item of list || []) {
    if (!map.has(item[key])) map.set(item[key], [])
    map.get(item[key]).push(item)
  }
  return map
}

/** Socios que ya califican al viaje. Solo lectura: no congela el carril de nadie. */
export default async (req, res) => {
  await midd(req, res)
  const auth = await requireAdmin(req, res)
  if (!auth) return
  if (req.method !== "GET") return res.json(error("invalid method"))

  try {
    const campaign = normalizeCampaign(await Banner.findOne({ id: CAMPAIGN_ID }))
    const [treeList, users, closeds, activations, affiliations, products, periods, participants] = await Promise.all([
      Tree.find({}),
      User.find({}),
      Closed.find({}),
      Activation.find({ status: "approved" }),
      Affiliation.find({ status: "approved" }),
      Product.find({}),
      Period.find({ status: "open" }),
      CampaignParticipant.find({ campaign: CAMPAIGN_ID }),
    ])

    const now = new Date()
    const period = pickOpenPeriod(periods)
    const catalogById = new Map(products.map((p) => [String(p.id), p]))
    const activationsByUser = groupBy(activations, "userId")
    const affiliationsByUser = groupBy(affiliations, "userId")
    const participantByUser = new Map(participants.map((p) => [p.userId, p]))
    // Entradas de cada cierre indexadas por socio, para no recorrer todos los cierres por cada uno.
    const closedIndex = closeds.map((doc) => ({
      doc,
      byUser: groupBy((doc.users || []).map((u) => ({ id: u.user_id || u.userId || u.id, entry: u })), "id"),
    }))

    const networkUsers = users.filter((u) => u.tree === true)
    const usersById = new Map(networkUsers.map((u) => [u.id, u]))
    const treeById = new Map(treeList.map((n) => [n.id, n]))
    const memo = new Map()

    const members = users.filter((u) => (u.tree || u.affiliated) && u.status !== "eliminated")
    const qualified = []
    for (const user of members) {
      const userCloseds = closedIndex.map(({ doc, byUser }) => ({
        date: doc.date,
        period_key: doc.period_key,
        period: doc.period,
        users: (byUser.get(user.id) || []).map((x) => x.entry),
      }))
      const { track } = resolveTrack({ user, campaign, closeds: userCloseds, participant: participantByUser.get(user.id) })
      const { qualification, qualifiedBy } = evaluateQualification({
        user,
        campaign,
        track,
        closeds: userCloseds,
        activations: activationsByUser.get(user.id) || [],
        affiliations: affiliationsByUser.get(user.id) || [],
        catalogById,
        period,
        currentRank: calculateRankForUser(user, usersById, treeById, memo),
        getTeamVolume: () =>
          usersById.has(user.id)
            ? Math.round(calculateTotalPoints(user.id, usersById, treeById, memo))
            : computeTeamVolume(user, networkUsers, treeList),
        now,
      })
      if (!qualifiedBy.length) continue
      const { firstSilver, personal, team } = qualification
      qualified.push({
        id: user.id,
        name: [user.name, user.lastName].filter(Boolean).join(" ").trim(),
        dni: user.dni || "",
        phone: user.phone || "",
        qualifiedBy,
        rank: firstSilver.currentRankLabel,
        points: personal.products.current,
        promotions: personal.promotions.current,
        team: team.active ? { current: team.current, goal: team.goal } : null,
      })
    }
    qualified.sort((a, b) => a.name.localeCompare(b.name, "es"))

    return res.json(success({ status: campaignStatus(campaign, now), evaluated: members.length, qualified }))
  } catch (e) {
    console.error("[campaign-paracas-qualified]", e)
    return res.json(error("No se pudo calcular la lista de calificados"))
  }
}
