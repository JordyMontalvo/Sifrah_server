import db from "../../../components/db";
import lib from "../../../components/lib";
import {
  savingsCatalogMongoFilter,
  isPromotionProduct,
} from "../../../lib/productCatalog";
import {
  countPromotionPurchasedByUser,
  enrichPromotionForStore,
  validatePromotionOrder,
} from "../../../lib/promotionStock";
import { getPromotionEligibility } from "../../../lib/promotionEligibility";
import { resolveStoreCategories } from "../../../lib/savingsCategoryDefaults";
import { sortProducts } from "../../../lib/productSort";
import { nextOrderCode } from "../../../lib/orderTracking";
import { snapshotOrder } from "../../../lib/orderCatalog";

const { User, Session, Product, Activation, Office, Transaction, Period, SavingsCategory, Affiliation, Counter } = db
const { success, error, midd, rand } = lib

const SAVINGS_ORDER_TYPE = "savings_bonus"

async function getOrCreateOpenPeriod(now = new Date()) {
  const openPeriods = await Period.find({ status: "open" })
  if (openPeriods?.length) {
    openPeriods.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    return openPeriods[0]
  }
  const year = now.getFullYear()
  const month = now.getMonth() + 1
  const key = `${year}-${String(month).padStart(2, "0")}`
  const existing = await Period.findOne({ key })
  if (existing && existing.status !== "closed") return existing
  const period = {
    id: rand(),
    key,
    year,
    month,
    label: `${month}/${year}`,
    status: "open",
    createdAt: now,
    closedAt: null,
  }
  await Period.insert(period)
  return period
}

export default async (req, res) => {
  await midd(req, res)

  let { session } = req.query

  const sessionDoc = await Session.findOne({ value: session })
  if (!sessionDoc) return res.json(error("invalid session"))

  const user = await User.findOne({ id: sessionDoc.id })
  if (!user) return res.json(error("user not found"))

  if (req.method === "GET") {
    try {
      const period = await getOrCreateOpenPeriod();
      let promotionEligibility = {
        eligible: false,
        affiliated_current_period: false,
        total_blocks: 0,
        accumulated_points: Math.max(0, Number(user.points) || 0),
      };
      try {
        promotionEligibility = await getPromotionEligibility(
          user,
          period,
          Affiliation
        );
      } catch (e) {
        console.error("[Savings Bonus] promotion eligibility error:", e);
      }

      let products = await Product.find(savingsCatalogMongoFilter())
      products = products.filter((p) => {
        if (!isPromotionProduct(p)) return true
        return p.promotion_active !== false
      })

      products = sortProducts(products)

      const formattedProducts = []
      for (const p of products) {
        const fromSifrah =
          !isPromotionProduct(p) &&
          p.catalog_type !== "savings" &&
          (Number(p.points) > 0 ||
            (p.plans && Object.values(p.plans).some(Boolean)) ||
            (p.code && Number(p.price) > 0));

        let base = {
          id: p.id,
          name: p.name,
          sub: p.savings_description || p.subdescription || p.type,
          price: p.savings_price || p.price,
          img: fromSifrah ? p.img || p.savings_img : p.savings_img || p.img,
          description: p.savings_description || p.description,
          type: p.type,
          savings_category_id: p.savings_category_id || null,
          catalog_type: p.catalog_type || (p.points ? "both" : "savings"),
          is_promotion: !!p.is_promotion,
          available_quantity: Number(p.available_quantity) || 0,
          points: 0,
        };

        if (isPromotionProduct(p)) {
          const purchased = await countPromotionPurchasedByUser(
            p.id,
            user.id,
            Activation,
            period && period.key
          );
          base = enrichPromotionForStore(
            { ...base, available_quantity: p.available_quantity, promotion_required_points: p.promotion_required_points },
            purchased,
            promotionEligibility
          );
        }

        formattedProducts.push(base);
      }

      const transactions = await Transaction.find({
        user_id: user.id,
        virtual: { $in: [null, false] },
      })
      const savingsBalance = lib.calcSavingsBonusBalance(transactions)

      const allCategories = await SavingsCategory.find({})
      const categories = resolveStoreCategories(formattedProducts, allCategories)

      return res.json(
        success({
          products: formattedProducts,
          savingsBalance,
          categories,
          promotion_eligibility: promotionEligibility,
        })
      )
    } catch (e) {
      console.error("[Savings Bonus API Error]", e)
      return res.json(error("server error"))
    }
  }

  if (req.method === "POST") {
    try {
      let {
        products,
        office,
        deliveryMethod,
        deliveryInfo,
        pay_method,
        bank,
        bank_info,
        voucher,
        voucher_number,
        transaction_id,
        authorization_code,
      } = req.body

      if (!Array.isArray(products) || !products.length) {
        return res.json(error("No hay productos en la orden."))
      }

      const officeId =
        office ||
        (deliveryInfo && deliveryInfo.officeId
          ? String(deliveryInfo.officeId).trim()
          : "")

      const isDelivery = String(deliveryMethod || "") === "delivery"

      if (!isDelivery && !officeId) {
        return res.json(error("Selecciona una Oficina de Recojo (PDE)."))
      }

      if (isDelivery) {
        const d = deliveryInfo || {}
        if (
          !d.recipientName ||
          !d.document ||
          !d.recipientPhone ||
          !d.department ||
          !d.province ||
          !d.district
        ) {
          return res.json(
            error("Completa los datos de dirección para el delivery.")
          )
        }
        const needsAgency =
          (d.department && d.department !== "lima") ||
          (d.province && d.province !== "lima")
        if (needsAgency && !d.agency) {
          return res.json(error("Selecciona la agencia de transporte."))
        }
      }

      let officeDoc = null
      if (officeId) {
        officeDoc = await Office.findOne({
          id: officeId,
          active: { $ne: false },
        })
        if (!officeDoc) {
          return res.json(error("La Oficina de Recojo seleccionada no es válida."))
        }
      }

      const productIds = products.map((p) => String(p.id))
      const catalogDocs = await Product.find({ id: { $in: productIds } })
      const catalogMap = new Map(catalogDocs.map((p) => [String(p.id), p]))

      // Toda la orden debe ser elegible para Bono Ahorro
      for (const id of productIds) {
        const dbProduct = catalogMap.get(id)
        if (!dbProduct || !dbProduct.is_savings_bonus) {
          return res.json(
            error("Uno o más productos no están disponibles en Tienda Bono Ahorro.")
          )
        }
      }

      const period = await getOrCreateOpenPeriod();
      const promotionEligibility = await getPromotionEligibility(
        user,
        period,
        Affiliation
      );

      const stockError = await validatePromotionOrder(
        products,
        catalogMap,
        Activation,
        user.id,
        period && period.key,
        promotionEligibility
      )
      if (stockError) {
        return res.json(error(stockError.error))
      }

      products = products.map((item) => {
        const dbProduct = catalogMap.get(String(item.id))
        const qty = Math.max(
          1,
          Number(item.total != null ? item.total : item.qty) || 1
        )
        const unitPrice = Number(dbProduct.savings_price ?? dbProduct.price) || 0
        return {
          id: dbProduct.id,
          name: dbProduct.name,
          type: dbProduct.type,
          img: dbProduct.savings_img || dbProduct.img,
          price: unitPrice,
          total: qty,
          points: 0,
          is_promotion: !!dbProduct.is_promotion,
        }
      })

      const price = products.reduce(
        (sum, p) => sum + Number(p.price) * Number(p.total),
        0
      )
      const total = products.reduce((sum, p) => sum + Number(p.total), 0)

      const userTx = await Transaction.find({
        user_id: user.id,
        virtual: { $in: [null, false] },
      })
      const savingsBalance = lib.calcSavingsBonusBalance(userTx)
      if (price <= 0) return res.json(error("Monto de canje inválido."))
      if ((Number(savingsBalance) || 0) < 1) {
        return res.json(
          error("Necesitas al menos 1 coin de Bono Ahorro para realizar un canje.")
        )
      }

      const usedBonus = Math.min(Number(savingsBalance) || 0, price)
      const deliveryPrice =
        isDelivery && deliveryInfo
          ? Math.max(0, Number(deliveryInfo.deliveryPrice) || 0)
          : 0
      const cashDue = Math.max(0, price - usedBonus) + deliveryPrice
      const isMixed = cashDue > 0.0001

      if (isMixed) {
        const method = String(pay_method || "")
        if (method === "bank") {
          if (!bank) {
            return res.json(error("Selecciona el banco de la transferencia."))
          }
          if (!voucher_number || !String(voucher_number).trim()) {
            return res.json(error("Ingresa el número de operación/voucher."))
          }
          if (!voucher || !String(voucher).trim()) {
            return res.json(error("Sube el comprobante de pago."))
          }
        } else if (method === "credit-card") {
          if (!transaction_id || !String(transaction_id).trim()) {
            return res.json(error("El pago con tarjeta no se completó correctamente."))
          }
        } else {
          return res.json(
            error("Para completar el saldo pendiente usa transferencia o tarjeta.")
          )
        }
      }

      const redemptionId = rand()
      // Antes de reservar el bono: si falla, no queda un descuento sin pedido
      const createdAt = new Date()
      const orderCode = await nextOrderCode(Counter, createdAt)
      const holdTxIds = []

      // Reservar solo el monto cubierto con Bono Ahorro
      if (usedBonus > 0.0001) {
        const holdTxId = rand()
        holdTxIds.push(holdTxId)
        await Transaction.insert({
          id: holdTxId,
          date: new Date(),
          user_id: user.id,
          type: "out",
          value: usedBonus,
          name: "savings_bonus_redemption",
          desc: `Reserva canje Bono Ahorro #${redemptionId} (pendiente)`,
          virtual: false,
          wallet_tipo: "BONO_AHORRO",
          activation_id: redemptionId,
          period_key: period.key,
          period_label: period.label,
        })
      }

      const activationDoc = {
        id: redemptionId,
        order_code: orderCode,
        date: createdAt,
        userId: user.id,
        products,
        price,
        points: 0,
        total,
        period_key: period.key,
        period_label: period.label,
        check: false,
        pay_method: isMixed ? String(pay_method) : "savings_bonus",
        order_type: SAVINGS_ORDER_TYPE,
        office: officeId || null,
        status: "pending",
        delivered: false,
        transactions: holdTxIds,
        amounts: [0, usedBonus, cashDue],
        payment_breakdown: {
          paid_savings: usedBonus,
          due: cashDue,
          delivery_price: deliveryPrice,
          mode: isMixed ? "mixed" : "savings_bonus_only",
          modeLabel: isMixed ? "Mixto" : "Bono Ahorro",
        },
        delivery_info: {
          method: deliveryMethod || "pickup",
          has_delivery: isDelivery,
          receipt_type: deliveryInfo?.receiptType || "none",
          ...(deliveryInfo?.receiptType === "boleta" && {
            proof_document: deliveryInfo.proofDocument || null,
          }),
          ...(deliveryInfo?.receiptType === "factura" && {
            proof_ruc: deliveryInfo.proofRUC || null,
            proof_razon_social: deliveryInfo.proofRazonSocial || null,
            proof_direccion_fiscal: deliveryInfo.proofDireccionFiscal || null,
          }),
          ...(isDelivery &&
            deliveryInfo && {
              recipient_name: deliveryInfo.recipientName,
              recipient_document: deliveryInfo.document,
              recipient_phone: deliveryInfo.recipientPhone,
              department: deliveryInfo.department,
              province: deliveryInfo.province,
              district: deliveryInfo.district,
              agency: deliveryInfo.agency || null,
              delivery_price: deliveryPrice,
              delivery_type: deliveryInfo.deliveryType || null,
              delivery_zone: deliveryInfo.deliveryZone || null,
            }),
          ...(!isDelivery &&
            officeId && {
              office_id: officeId,
              office_name: officeDoc ? officeDoc.name : null,
            }),
        },
      }

      if (isMixed && String(pay_method) === "bank") {
        activationDoc.bank = bank
        activationDoc.bank_info = bank_info || null
        activationDoc.voucher = String(voucher).trim()
        activationDoc.voucher_number = String(voucher_number).trim()
      }

      if (isMixed && String(pay_method) === "credit-card") {
        activationDoc.transaction_id = String(transaction_id).trim()
        activationDoc.authorization_code = authorization_code
          ? String(authorization_code).trim()
          : null
      }

      await Activation.insert(activationDoc)
      await snapshotOrder(db, Activation, redemptionId)

      return res.json(success({ orderNumber: orderCode, id: redemptionId }))
    } catch (e) {
      console.error("[Savings Bonus POST]", e)
      if (e.message?.includes("Producto no válido")) {
        return res.json(error(e.message))
      }
      return res.json(error("server error"))
    }
  }

  return res.json(error("method not allowed"))
}
