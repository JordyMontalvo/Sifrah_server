import db from "../../../components/db";
import lib from "../../../components/lib";

const { User, Session, Activation } = db;
const { error, success, midd } = lib;

function normalizePaymentBreakdown(item) {
  const price = Number(item.price) || 0;
  const pb = item.payment_breakdown;

  let paid_savings = price;
  let due = 0;

  if (pb && !pb.legacy_missing_amounts) {
    paid_savings = Number(pb.paid_savings ?? pb.paid_balance ?? price);
    due = Number(pb.due || 0);
  } else if (Array.isArray(item.amounts) && item.amounts.length >= 3) {
    const paidVirtual = Number(item.amounts[0] || 0);
    const paidBalance = Number(item.amounts[1] || 0);
    const amountDue = Number(item.amounts[2] || 0);
    if (paidVirtual > 0 || paidBalance > 0 || amountDue > 0) {
      paid_savings = paidVirtual + paidBalance;
      due = amountDue;
    }
  }

  const mode = due > 0.0001 ? "mixed" : "savings_bonus_only";

  return {
    paid_savings,
    due,
    mode,
    modeLabel: mode === "mixed" ? "Mixto" : "Bono Ahorro",
  };
}

export default async (req, res) => {
  await midd(req, res);

  if (req.method !== "GET") {
    return res.json(error("method not allowed"));
  }

  const { session } = req.query;

  const sessionDoc = await Session.findOne({ value: session });
  if (!sessionDoc) return res.json(error("invalid session"));

  const user = await User.findOne({ id: sessionDoc.id });
  if (!user) return res.json(error("user not found"));

  try {
    const raw = await Activation.find({
      userId: user.id,
      order_type: "savings_bonus",
    });

    const redemptions = (Array.isArray(raw) ? raw : [])
      .map((item) => ({
        id: item.id,
        order_code: item.order_code || null,
        date: item.date,
        approved_at: item.approved_at || null,
        period_key: item.period_key || null,
        period_label: item.period_label || null,
        products: Array.isArray(item.products) ? item.products : [],
        price: Number(item.price) || 0,
        points: 0,
        status: item.status || "pending",
        delivered: item.delivered === true,
        pay_method: item.pay_method || "savings_bonus",
        voucher: item.voucher || item.voucher2 || null,
        voucher_number: item.voucher_number || null,
        order_type: "savings_bonus",
        payment_breakdown: normalizePaymentBreakdown(item),
      }))
      .sort(
        (a, b) =>
          new Date(b.approved_at || b.date || 0) -
          new Date(a.approved_at || a.date || 0)
      );

    return res.json(
      success({
        name: user.name,
        lastName: user.lastName,
        affiliated: user.affiliated,
        activated: user.activated,
        _activated: user._activated,
        plan: user.plan,
        country: user.country,
        photo: user.photo,
        tree: user.tree,
        redemptions,
      })
    );
  } catch (err) {
    console.error("[savings-redemptions] GET error:", err);
    return res.json(error("server error"));
  }
};
