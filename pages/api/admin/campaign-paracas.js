import db from "../../../components/db"
import lib from "../../../components/lib"
import { requireAdmin } from "../../../components/adminAuth"
import {
  CAMPAIGN_ID,
  isIsoDate,
  normalizeCampaign,
  campaignStatus,
} from "../../../lib/paracasCampaign"

const { Banner } = db
const { error, success, midd } = lib

export default async (req, res) => {
  await midd(req, res)
  const auth = await requireAdmin(req, res)
  if (!auth) return

  if (req.method === "GET") {
    const doc = await Banner.findOne({ id: CAMPAIGN_ID })
    const campaign = normalizeCampaign(doc)
    return res.json(success({ campaign, status: campaignStatus(campaign) }))
  }

  if (req.method === "POST") {
    const body = req.body || {}
    const update = {}

    if (typeof body.title === "string") {
      const t = body.title.trim()
      if (!t) return res.json(error("El título es obligatorio"))
      update.title = t.slice(0, 120)
    }
    if (typeof body.description === "string") update.description = body.description.trim().slice(0, 300)
    if (typeof body.banner === "string") update.banner = body.banner.trim()
    if (typeof body.bannerMobile === "string") update.bannerMobile = body.bannerMobile.trim()
    if (typeof body.enabled === "boolean") update.enabled = body.enabled

    const current = normalizeCampaign(await Banner.findOne({ id: CAMPAIGN_ID }))
    const startDate = body.startDate !== undefined ? body.startDate : current.startDate
    const endDate = body.endDate !== undefined ? body.endDate : current.endDate
    if (!isIsoDate(startDate) || !isIsoDate(endDate)) return res.json(error("Fechas inválidas (use AAAA-MM-DD)"))
    if (startDate > endDate) return res.json(error("La fecha de inicio debe ser anterior o igual a la fecha de fin"))
    update.startDate = startDate
    update.endDate = endDate

    if (body.targets && typeof body.targets === "object") {
      const targets = { ...current.targets }
      for (const k of ["activation", "products", "promotions", "teamGrowthPercent"]) {
        if (body.targets[k] === undefined) continue
        const n = Number(body.targets[k])
        if (!Number.isFinite(n) || n < 0) return res.json(error(`Meta inválida: ${k}`))
        targets[k] = Math.round(n)
      }
      update.targets = targets
    }

    update.updatedAt = new Date()
    const exists = await Banner.findOne({ id: CAMPAIGN_ID })
    if (exists) await Banner.update({ id: CAMPAIGN_ID }, update)
    else await Banner.insert({ ...normalizeCampaign(null), ...update })

    // Cambiar la fecha de inicio cambia quién califica en cada carril.
    if (update.startDate !== current.startDate) {
      await db.CampaignParticipant.deleteMany({ campaign: CAMPAIGN_ID }).catch(() => {})
    }

    const campaign = normalizeCampaign(await Banner.findOne({ id: CAMPAIGN_ID }))
    return res.json(success({ campaign, status: campaignStatus(campaign) }))
  }

  return res.json(error("invalid method"))
}
