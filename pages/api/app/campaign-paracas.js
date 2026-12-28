import db from "../../../components/db"
import lib from "../../../components/lib"
import { computeRankProgress, computeTeamVolume } from "../../../lib/rankProgress"
import {
  CAMPAIGN_ID,
  normalizeCampaign,
  campaignStatus,
  pickOpenPeriod,
  RULES_VERSION,
  resolveTrack,
  evaluateQualification,
} from "../../../lib/paracasCampaign"

const {
  User, Session, Tree, Banner, Closed, Activation, Affiliation, Product, Period, CampaignParticipant,
} = db
const { error, success, midd } = lib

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
    const participant = await CampaignParticipant.findOne({ campaign: CAMPAIGN_ID, userId: user.id })
    const { track, frozen, preIdx } = resolveTrack({ user, campaign, closeds, participant })
    if (!frozen && status !== "upcoming") {
      const doc = { campaign: CAMPAIGN_ID, userId: user.id, startDate: campaign.startDate, track, rules: RULES_VERSION, maxRankBefore: preIdx, createdAt: (participant && participant.createdAt) || new Date() }
      if (participant) await CampaignParticipant.update({ _id: participant._id }, doc)
      else await CampaignParticipant.insert(doc)
    }

    const { qualification } = evaluateQualification({
      user,
      campaign,
      track,
      closeds,
      activations,
      affiliations,
      catalogById,
      period,
      currentRank: computeRankProgress(user, usersList, treeList).currentRank,
      getTeamVolume: () => computeTeamVolume(user, usersList, treeList),
    })

    return res.json(success({ campaign: publicCampaign, qualification }))
  } catch (e) {
    console.error("[campaign-paracas]", e)
    return res.json(error("could not compute qualification"))
  }
}
