import db from "../../../components/db";
import lib from "../../../components/lib";
const nodemailer = require('nodemailer');
require('dotenv').config();
import { requireAdmin } from "../../../components/adminAuth";
import { setDelivered } from "../../../lib/dispatch";
const { escapeHtml: esc } = require("../../../components/html-escape");

// Función inline para enviar el email de bienvenida SIFRAH
async function sendSifrahWelcomeEmail({ email, name, lastName, dni }) {
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    host: 'smtp.gmail.com',
    port: 587,
    secure: false,
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS
    },
    // Antes se desactivaba la comprobacion del certificado, lo que permitiria
    // a alguien situado en medio leer el trafico con el servidor de correo.
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' }
  });

  const dashboardUrl = (process.env.FRONTEND_URL || 'https://sifrah.vercel.app') + '/dashboard';
  const tutorialUrl = 'https://www.youtube.com/playlist?list=PLWYJViqkAe6G0cmbXbTXfDORD0DomWWzY';
  const whatsappUrl = 'https://wa.me/51947254429';

  const html = `
    <!DOCTYPE html>
    <html lang="es">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>Bienvenido a SIFRAH</title>
      <style>
        body { margin:0; padding:0; background:#0f0f1a; font-family:Arial,sans-serif; }
        .wrap { background:#0f0f1a; padding:30px 15px; }
        .box { max-width:580px; margin:0 auto; background:#1a1a2e; border-radius:14px; overflow:hidden; }
        .hdr { background:linear-gradient(135deg,#7c3aed,#a855f7,#c084fc); padding:35px 25px; text-align:center; }
        .hdr h1 { color:#fff; margin:8px 0 0; font-size:22px; font-weight:800; }
        .hdr p { color:rgba(255,255,255,.85); margin:8px 0 0; font-size:14px; }
        .body { padding:28px 25px; color:#e2e8f0; }
        .intro { font-size:14px; line-height:1.7; color:#cbd5e1; margin-bottom:20px; }
        .creds { background:linear-gradient(135deg,#1e1b4b,#2d1b69); border:1px solid #7c3aed; border-radius:10px; padding:20px; margin:18px 0; }
        .creds h3 { color:#c084fc; margin:0 0 12px; font-size:13px; text-transform:uppercase; letter-spacing:1px; }
        .row { margin:8px 0; font-size:14px; }
        .lbl { color:#94a3b8; font-weight:600; display:inline-block; min-width:100px; }
        .val { color:#f1f5f9; font-weight:700; background:rgba(124,58,237,.2); padding:3px 10px; border-radius:5px; font-family:monospace; }
        .btn { display:block; background:linear-gradient(135deg,#7c3aed,#a855f7); color:#fff!important; text-decoration:none; text-align:center; padding:14px 25px; border-radius:9px; font-weight:700; font-size:15px; margin:20px 0; }
        .note { background:rgba(168,85,247,.1); border-left:4px solid #a855f7; padding:12px 16px; border-radius:0 7px 7px 0; margin:15px 0; }
        .note p { margin:0; color:#c084fc; font-size:13px; font-weight:600; }
        .sec { color:#a855f7; font-size:14px; font-weight:700; margin:20px 0 10px; }
        .tut { display:block; background:rgba(255,255,255,.05); border:1px solid rgba(255,255,255,.08); border-radius:9px; padding:13px 15px; text-decoration:none; color:#e2e8f0; margin-bottom:10px; font-size:14px; }
        .wa { display:block; background:#25D366; color:#fff!important; text-decoration:none; text-align:center; padding:13px 20px; border-radius:9px; font-weight:700; font-size:14px; margin:12px 0; }
        .ftr { background:#0f0f1a; padding:20px; text-align:center; }
        .ftr p { color:#475569; font-size:12px; margin:4px 0; }
        .ftr .brand { color:#7c3aed; font-weight:700; font-size:15px; }
        .hr { height:1px; background:rgba(255,255,255,.07); margin:18px 0; }
      </style>
    </head>
    <body>
      <div class="wrap">
        <div class="box">
          <div class="hdr">
            <div style="font-size:36px">🌟</div>
            <h1>¡Bienvenido(a) oficialmente a la familia SIFRAH!</h1>
            <p>Hola <strong>${esc(name)} ${esc(lastName)}</strong> — ¡ya eres parte del sistema! 💜</p>
          </div>
          <div class="body">
            <p class="intro">Nos alegra que hayas tomado la decisión de construir tu libertad y formar parte de una comunidad que transforma vidas desde la <strong style="color:#c084fc">salud</strong>, la <strong style="color:#c084fc">educación</strong> y las <strong style="color:#c084fc">finanzas</strong>. 💜</p>

            <p class="sec">🚀 Tu acceso a la plataforma virtual</p>
            <div class="creds">
              <h3>📌 Credenciales de acceso</h3>
              <div class="row"><span class="lbl">🔗 Plataforma:</span> <span class="val">${dashboardUrl}</span></div>
              <div class="row" style="margin-top:8px"><span class="lbl">👤 Usuario:</span> <span class="val">${esc(dni) || 'Tu DNI'}</span></div>
              <div class="row" style="margin-top:6px"><span class="lbl">🔒 Contraseña:</span> <span class="val">123456</span></div>
            </div>

            <a href="${dashboardUrl}" class="btn">🚀 Ingresar a mi plataforma</a>

            <div class="note"><p>📌 Una vez dentro, ve a la sección <strong>"Perfil"</strong> para personalizar tu contraseña.</p></div>

            <div class="hr"></div>
            <p class="sec">🎓 Tutoriales de tu oficina virtual</p>
            <p style="color:#94a3b8;font-size:13px;margin-bottom:12px">Aquí aprenderás paso a paso cómo usar tu plataforma:</p>
            <a href="${tutorialUrl}" class="tut">📺 &nbsp;Ver tutoriales en YouTube — Lista oficial SIFRAH</a>

            <div class="hr"></div>
            <p class="sec">💬 ¿Necesitas ayuda?</p>
            <a href="${whatsappUrl}" class="wa">📱 WhatsApp de Soporte: +51 947 254 429</a>
          </div>
          <div class="ftr">
            <p class="brand">SIFRAH</p>
            <p>Salud · Educación · Finanzas</p>
            <p style="margin-top:8px">© ${new Date().getFullYear()} SIFRAH Network. Todos los derechos reservados.</p>
          </div>
        </div>
      </div>
    </body>
    </html>
  `;

  const info = await transporter.sendMail({
    from: `"SIFRAH" <${process.env.EMAIL_USER}>`,
    to: email,
    subject: '🌟 ¡Bienvenido(a) oficialmente a la familia SIFRAH! 🌟',
    html
  });

  // El messageId basta para seguir el envio en el panel de Resend; la direccion
  // del socio no tiene por que quedar escrita en los registros del servidor.
  console.log('[SIFRAH Email] Bienvenida enviada | messageId:', info.messageId);
  return info;
}

const {
  Affiliation,
  User,
  Tree,
  Token,
  Transaction,
  Office,
  Closed,
  Period,
  Activation,
  AuditLog,
} = db;
const { error, success, midd, ids, parent_ids, map, model, rand } = lib;
const { syncOrderEgressPeriod } = require("../../../lib/transactionPeriod");

/**
 * Determina el periodo correcto al momento de la aprobación.
 * Reglas:
 *   - Si hay periodo ABIERTO en approvedAt  -> ese periodo
 *   - Si todos están cerrados y approvedAt <= closedAt de alguno -> el más reciente con closedAt >= approvedAt
 *   - Si no cumple ningún criterio -> el periodo abierto más reciente o null
 */
async function resolvePeriodAtApproval(approvedAt) {
  const allPeriods = await Period.find({});
  if (!allPeriods || !allPeriods.length) return null;

  // Buscar periodos abiertos al momento de la aprobación:
  // Un periodo estaba abierto si: createdAt <= approvedAt Y (closedAt == null O approvedAt <= closedAt)
  const openAtApproval = allPeriods.filter((p) => {
    const createdAt = p.createdAt ? new Date(p.createdAt) : null;
    if (!createdAt || isNaN(createdAt)) return false;
    if (createdAt > approvedAt) return false; // el periodo aún no había empezado
    if (p.status === 'open') return true;     // sigue abierto
    // cerrado: verificar si approvedAt es antes de o igual al cierre
    if (p.closedAt) {
      const closedAt = new Date(p.closedAt);
      return approvedAt <= closedAt; // aprobado dentro del periodo (incluyendo el instante exacto de cierre)
    }
    return false;
  });

  if (openAtApproval.length > 0) {
    // Usar el más reciente por createdAt
    openAtApproval.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return openAtApproval[0];
  }

  // Si ya todos cerraron antes de approvedAt → usar el periodo ABIERTO actual o el más reciente
  const openPeriods = allPeriods.filter((p) => p.status === 'open');
  if (openPeriods.length > 0) {
    openPeriods.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return openPeriods[0];
  }

  // Último recurso: periodo cerrado más reciente
  allPeriods.sort((a, b) => new Date(b.closedAt || 0) - new Date(a.closedAt || 0));
  return allPeriods[0] || null;
}

const A = [
  "id",
  "date",
  "plan",
  "voucher",
  "voucher2",
  "status",
  "office",
  "delivered",
  "pay_method",
  "bank",
  "voucher_date",
  "voucher_number",
  "amounts",
  "use_balance",
  "products",
  "transactions",
  "type",
  "period_key",    // Periodo al momento de aprobación
  "period_label",  // Label del periodo al momento de aprobación
  "approved_at",   // Fecha y hora exacta de aprobación
  "voucher_number2",
  "transaction_id",
  "authorization_code",
];
const U = ["name", "lastName", "dni", "phone"];

function expandIdsForIn(ids) {
  const out = new Set();
  for (const id of ids) {
    if (id == null || id === "") continue;
    out.add(id);
    const n = Number(id);
    if (!Number.isNaN(n)) out.add(n);
    out.add(String(id));
  }
  return [...out];
}

let users = null;
let tree = null;

// Definición de pagos fijos por plan y nivel. Cada array tiene 9 valores (uno por cada nivel de profundidad).

const pay = {
  basic: [90, 15, 10, 5, 5, 1, 1, 1, 1],      // Ejecutivo
  standard: [300, 60, 20, 10, 10, 5, 5, 5, 5], // Distribuidor
  master: [500, 100, 100, 50, 50, 10, 10, 10, 10], // Empresario
};

// Define cuántos niveles puede absorber cada plan
const absorb_levels = {
  basic: 3, // Solo recibe pagos de los primeros 3 niveles
  standard: 6, // Solo recibe pagos de los primeros 6 niveles
  master: 9, // Recibe pagos de los 9 niveles
};

let pays = [];

// Función para repartir bonos de afiliación hasta 9 niveles hacia arriba,
async function pay_bonus(
  id,
  i,
  aff_id,
  amount,
  migration,
  plan_afiliado,
  _id,
  periodKey,
  periodLabel
) {
  const user = users.find((e) => e.id == id);
  const node = tree.find((e) => e.id == id);

  // Si el usuario no existe, termina la recursión
  if (!user) return;

  const virtual = user._activated || user.activated ? false : true;
  const name = migration ? "migration bonus" : "affiliation bonus";

  const fixed_payment = pay[plan_afiliado][i];

  // Solo paga si el usuario puede absorber este nivel y hay pago definido
  if (i < absorb_levels[user.plan] && fixed_payment && fixed_payment > 0) {
    const transactionId = rand();
    await Transaction.insert({
      id: transactionId,
      date: new Date(),
      user_id: user.id,
      type: "in",
      value: fixed_payment,
      name,
      affiliation_id: aff_id,
      virtual,
      _user_id: _id,
      period_key: periodKey,
      period_label: periodLabel,
    });
    pays.push(transactionId);
  }

  // Siempre reparte hasta 9 niveles hacia arriba (i = 0 a 8)
  if (i == 8 || !node.parent) return;
  await pay_bonus(
    node.parent,
    i + 1,
    aff_id,
    amount,
    migration,
    plan_afiliado,
    _id,
    periodKey,
    periodLabel
  );
}

const processingAffiliations = new Set();

const handler = async (req, res, auth) => {
  if (req.method == "GET") {
    // Obtener parámetros de paginación
    const { filter, page = 1, limit = 20, search } = req.query;

    // Convertir a números
    const pageNum = parseInt(page, 10);
    const limitNum = parseInt(limit, 10);

    const q = {
      all: {},
      pending: { status: "pending" },
      approved: { status: "approved" },
    };

    if (!(filter in q)) return res.json(error("invalid filter"));

    const { account } = req.query;

    // get AFFILIATIONS
    let qq = { ...q[filter] };

    if (account && account != "admin") qq.office = account;
    try {
      const skip = (pageNum - 1) * limitNum;
      let finalQuery = { ...qq };

      // ── Si hay búsqueda, buscar los userId que coinciden en DB ───────────────
      // Evita cargar User.find({}) completo: solo busca los IDs que coinciden.
      if (search) {
        const searchLower = search.toLowerCase();
        const regex = { $regex: searchLower, $options: "i" };
        const matchingUsers = await User.find({
          $or: [
            { name: regex },
            { lastName: regex },
            { dni: regex },
            { phone: regex },
          ],
        }, { projection: { id: 1 } });

        const matchingUserIds = matchingUsers.map((u) => u.id);

        // Sin coincidencias → respuesta vacía directa (evita query inútil)
        if (matchingUserIds.length === 0) {
          return res.json(success({ affiliations: [], total: 0, totalPages: 0, currentPage: pageNum }));
        }
        finalQuery.userId = { $in: expandIdsForIn(matchingUserIds) };
      }

      // ── Paginación y conteo 100% en MongoDB ─────────────────────────────────
      const [affiliations, totalAffiliations] = await Promise.all([
        Affiliation.find(finalQuery, { sort: { date: -1 }, skip, limit: limitNum }),
        Affiliation.count(finalQuery),
      ]);

      // ── Usuarios de la página + sus patrocinadores ───────────────────────────
      // Solo se cargan los usuarios de la página actual, no toda la colección.
      const pageUserIds = affiliations.map((a) => a.userId).filter((id) => id != null);
      const expandedPageUserIds = expandIdsForIn(pageUserIds);
      const pageUsersList = expandedPageUserIds.length > 0 ? await User.find({ id: { $in: expandedPageUserIds } }) : [];
      const usersMap = new Map();
      for (const u of pageUsersList) {
        if (u && u.id != null) {
          usersMap.set(u.id, u);
          usersMap.set(String(u.id), u);
        }
      }

      const parentIdList = [
        ...new Set(
          [...usersMap.values()]
            .map((u) => u.parentId)
            .filter((id) => id != null && id !== "")
        ),
      ];

      let parentsMap = new Map();
      if (parentIdList.length) {
        const expandedParentIds = expandIdsForIn(parentIdList);
        const parents = await User.find({ id: { $in: expandedParentIds } });
        for (const p of parents) {
          if (p && p.id != null) {
            parentsMap.set(p.id, p);
            parentsMap.set(String(p.id), p);
          }
        }
      }

      // Sponsors no afiliados: ¿tienen solicitud pendiente?
      const unaffiliatedParentIds = parentIdList.filter((id) => {
        const p = parentsMap.get(id) || parentsMap.get(String(id));
        return p && !p.affiliated;
      });

      const pendingSponsorIds = new Set();
      if (unaffiliatedParentIds.length) {
        const expandedUnaffiliated = expandIdsForIn(unaffiliatedParentIds);
        const pendingRows = await Affiliation.find({
          userId: { $in: expandedUnaffiliated },
          status: "pending",
        });
        for (const row of pendingRows || []) {
          if (row && row.userId != null) {
            pendingSponsorIds.add(row.userId);
            pendingSponsorIds.add(String(row.userId));
          }
        }
      }

      const resolveSponsor = (affUser) => {
        if (!affUser || affUser.parentId == null || affUser.parentId === "") {
          return null;
        }
        const parent = parentsMap.get(affUser.parentId) || parentsMap.get(String(affUser.parentId));
        if (!parent) {
          return {
            id: affUser.parentId,
            name: "—",
            lastName: "",
            dni: null,
            status: "unknown",
            statusLabel: "Patrocinador no encontrado",
          };
        }
        let status;
        let statusLabel;
        if (parent.affiliated === true) {
          status = "affiliated";
          statusLabel = "Patrocinador afiliado";
        } else if (pendingSponsorIds.has(parent.id) || pendingSponsorIds.has(String(parent.id))) {
          status = "pending";
          statusLabel = "Patrocinador con solicitud pendiente de aprobación";
        } else {
          status = "none";
          statusLabel = "Patrocinador aún no ha enviado su solicitud de afiliación";
        }
        return {
          id: parent.id,
          name: parent.name || "",
          lastName: parent.lastName || "",
          dni: parent.dni || null,
          status,
          statusLabel,
        };
      };

      // enrich affiliations
      const enrichedAffiliations = affiliations.map((raw) => {
        const affUser = usersMap.get(raw.userId) || usersMap.get(String(raw.userId));
        let a = model(raw, A);
        let u = model(affUser, U);
        // amounts: [paid_virtual, paid_balance, due_or_external]
        const amounts = Array.isArray(a.amounts) && a.amounts.length >= 3 ? a.amounts : null;
        const planAmt = a.plan && a.plan.amount != null ? Number(a.plan.amount) : 0;
        let paid_virtual = 0;
        let paid_balance = 0;
        let due = 0;
        let legacy_missing_amounts = false;

        if (amounts) {
          paid_virtual = Number(amounts[0] || 0);
          paid_balance = Number(amounts[1] || 0);
          due = Number(amounts[2] || 0);
        } else {
          // Registros viejos sin `amounts` o incompletos
          if (a.use_balance === true) {
            legacy_missing_amounts = true;
            paid_virtual = 0;
            paid_balance = 0;
            due = 0;
          } else {
            // Sin casilla de saldo o sin dato: se asume pago 100% por método externo (voucher/banco/etc.)
            paid_virtual = 0;
            paid_balance = 0;
            due = planAmt;
          }
        }

        const total =
          planAmt || paid_virtual + paid_balance + due;

        let mode = "external_only";
        if (a.use_balance === true) {
          if (due <= 0.0001) mode = "balance_only";
          else mode = "mixed";
        } else if (amounts && (paid_virtual > 0 || paid_balance > 0)) {
          // Registros antiguos sin use_balance guardado pero con amounts (p. ej. solo saldo o mixto)
          if (due <= 0.0001) mode = "balance_only";
          else mode = "mixed";
        }

        return {
          ...a,
          ...u,
          patrocinador: resolveSponsor(affUser),
          payment_breakdown: {
            total,
            paid_virtual,
            paid_balance,
            due,
            legacy_missing_amounts,
            mode,
            use_balance: !!a.use_balance,
          },
        };
      });

      // Devolver los resultados con información de paginación
      return res.json(
        success({
          affiliations: enrichedAffiliations,
          total: totalAffiliations,
          totalPages: Math.ceil(totalAffiliations / limitNum),
          currentPage: pageNum,
        })
      );
    } catch (err) {
      console.error("Database error:", err);
      return res.status(500).json(error("Database error"));
    }
  }

  if (req.method == "POST") {
    const { action } = req.body;
    const id = req.body.id || (req.body.item && req.body.item.id);

    if (id && ["approve", "reject", "cancel", "revert"].includes(action)) {
      if (processingAffiliations.has(id)) {
        console.warn(`[Affiliations] Bloqueado intento duplicado para id: ${id}, action: ${action}`);
        return res.json(error("Esta acción ya está en curso. Por favor, evite hacer doble clic."));
      }
      processingAffiliations.add(id);
    }

    try {
      // get affiliation
    let affiliation = await Affiliation.findOne({ id });

    // validate affiliation
    if (!affiliation) return res.json(error("affiliation not exist"));

    if (action == "approve" || action == "reject") {
      if (affiliation.status == "approved")
        return res.json(error("already approved"));
      if (affiliation.status == "rejected")
        return res.json(error("already rejected"));
    }

    if (action == "approve") {
      // Validar duplicado de voucher antes de proceder
      if (affiliation.pay_method === "bank" && affiliation.voucher_number) {
        const vn = String(affiliation.voucher_number).trim();
        const dupAct = await Activation.findOne({
          voucher_number: vn,
          status: "approved",
        });
        const dupAff = await Affiliation.findOne({
          voucher_number: vn,
          status: "approved",
          id: { $ne: id },
        });

        if (dupAct || dupAff) {
          return res.json(
            error(
              `El número de operación "${vn}" ya ha sido utilizado en otro pago aprobado.`
            )
          );
        }
      }

      // approve AFFILIATION - Sin lógica de upgrade
      const approvedAt = new Date();
      const resolvedPeriod = await resolvePeriodAtApproval(approvedAt);
      const approvedPeriodKey   = resolvedPeriod ? resolvedPeriod.key   : (affiliation.period_key   || null);
      const approvedPeriodLabel = resolvedPeriod ? resolvedPeriod.label : (affiliation.period_label || null);

      console.log('[Approve Affiliation] approved_at:', approvedAt, '| periodo resuelto:', approvedPeriodKey);

      // Marcar como aprobada
      await Affiliation.update({ id }, {
        status: "approved",
        delivered: false,
        approved_at: approvedAt,
        period_key: approvedPeriodKey,
        period_label: approvedPeriodLabel,
      });

      const orderTransactionIds = Array.isArray(affiliation.transactions)
        ? [...affiliation.transactions]
        : [];

      // Heredar período de la afiliación en egresos por saldo
      if (approvedPeriodKey && orderTransactionIds.length) {
        await syncOrderEgressPeriod(
          Transaction,
          orderTransactionIds,
          approvedPeriodKey,
          approvedPeriodLabel,
          ["affiliation"]
        );
      }

      // update USER — acumular puntos de afiliación del mismo periodo (migraciones en el mes)
      const user = await User.findOne({ id: affiliation.userId });

      const affiliation_points = await lib.sumApprovedAffiliationPointsInPeriod(
        Affiliation,
        user.id,
        approvedPeriodKey,
        approvedAt
      );

      await User.update(
        { id: user.id },
        {
          affiliated: true,
          _activated: true,
          activated: true,
          affiliation_date: approvedAt,
          plan: affiliation.plan.id,
          n: affiliation.plan.n,
          affiliation_points,
          welcomePopupPending: true,
          welcomePopupSeen: false,
        }
      );

      // CRÍTICO: Actualizar total_points
      await lib.updateTotalPointsCascade(User, Tree, user.id);

      // PAGO DE BONOS (siempre al 100%)
      tree = await Tree.find({});
      users = await User.find({});
      pays = [];
      const plan = affiliation.plan.id;
      const amount = affiliation.plan.amount - 50;

      await pay_bonus(
        user.parentId,
        0,
        affiliation.id,
        amount,
        false,
        plan,
        user.id,
        approvedPeriodKey,
        approvedPeriodLabel
      );

      // Guardar transacciones de bonos (conservar egresos por saldo de la orden)
      await Affiliation.update({ id }, { transactions: [...orderTransactionIds, ...pays] });

      // UPDATE STOCK
      const office_id = affiliation.office;
      const products = affiliation.products;
      const office = await Office.findOne({ id: office_id });

      products.forEach((p, i) => {
        if (office.products[i]) office.products[i].total -= products[i].total;
      });

      await Office.update({ id: office_id }, { products: office.products });

      // Migrar transacciones virtuales
      const lastClosed = await Closed.findOne({}, { sort: { date: -1 } });
      let virtualTransactionsQuery = {
        user_id: user.id,
        virtual: true,
        name: { $ne: "closed reset" }
      };
      
      if (lastClosed) {
        virtualTransactionsQuery.date = { $gte: lastClosed.date };
      }
      
      const virtualTxs = await Transaction.find(virtualTransactionsQuery);
      for (let tx of virtualTxs) {
        await Transaction.update({ id: tx.id }, { virtual: false });
      }

      // Enviar email de bienvenida de forma asíncrona (fire and forget)
      // para evitar que el request se quede colgado si el servidor bloquea el puerto SMTP (ej. DigitalOcean)
      console.log('[Affiliations] Notificacion de bienvenida para usuario:', user.id, user.email ? '(con correo)' : '(sin correo)');
      if (user.email) {
        sendSifrahWelcomeEmail({
          email: user.email,
          name: user.name,
          lastName: user.lastName || '',
          dni: user.dni || ''
        }).catch(emailError => {
          console.error('[Affiliations] Error asíncrono enviando email SIFRAH:', emailError.message);
        });
      }

      await lib.createAuditLog(AuditLog, {
        collection: "affiliations",
        action: "approve",
        target_id: id,
        user_id: user.id,
        admin_id: auth ? auth.user.id : null,
        state_after: { points: user.points, affiliation_points: affiliation_points, plan: affiliation.plan.id }
      });

      return res.json(success());
    }

    if (action == "reject") {
      await Affiliation.update({ id }, { status: "rejected" });

      // revert transactions
      if (affiliation.transactions) {
        for (let transactionId of affiliation.transactions) {
          await Transaction.delete({ id: transactionId });
        }
      }

      await lib.createAuditLog(AuditLog, {
        collection: "affiliations",
        action: "reject",
        target_id: id,
        user_id: affiliation.userId,
        admin_id: auth ? auth.user.id : null
      });
    }

    if (action === "edit_payment") {
      const item = req.body.item || {};
      const pay_method = item.pay_method != null ? item.pay_method : req.body.pay_method;
      const voucher_number = item.voucher_number != null ? item.voucher_number : req.body.voucher_number;
      const voucher_number2 = item.voucher_number2 != null ? item.voucher_number2 : req.body.voucher_number2;
      console.log(`Editando pago para afiliación ${id}:`, { pay_method, voucher_number, voucher_number2 });
      await Affiliation.update({ id }, { pay_method, voucher_number, voucher_number2 });
      return res.status(200).json({ success: true, message: "Pago actualizado correctamente" });
    }

    if (action == "cancel") {
      // Marcar como anulada. Si estaba aprobada, revertir efectos (usuario/stock/bonos).
      if (affiliation.status == "cancelled") {
        return res.json(error("already cancelled"));
      }

      const wasApproved = affiliation.status === "approved";
      await Affiliation.update(
        { id },
        {
          status: "cancelled",
          cancelled_at: new Date(),
        }
      );

      if (wasApproved) {
        const user = await User.findOne({ id: affiliation.userId });

        // Revertir BONOS: en approve() se guarda `transactions: pays` (ids de bonos)
        if (affiliation.transactions && affiliation.transactions.length) {
          for (let transactionId of affiliation.transactions) {
            await Transaction.delete({ id: transactionId });
          }
        }

        // Revertir STOCK: al aprobar se descontó, al anular se devuelve
        const office_id = affiliation.office;
        const products = affiliation.products || [];
        const office = await Office.findOne({ id: office_id });
        if (office && office.products && products.length) {
          products.forEach((p, i) => {
            if (office.products[i]) office.products[i].total += products[i].total;
          });
          await Office.update({ id: office_id }, { products: office.products });
        }

        // Revertir estado del USUARIO: recalcular suma del periodo (no solo el último paquete)
        const userState = await lib.resolveUserAffiliationState(
          Affiliation,
          user.id,
          affiliation.period_key,
          affiliation.approved_at || affiliation.date
        );

        if (userState) {
          await User.update({ id: user.id }, userState);
        } else {
          await User.update(
            { id: user.id },
            {
              affiliated: false,
              _activated: false,
              activated: false,
              plan: "default",
              n: 0,
              affiliation_points: 0,
              affiliation_date: null,
            }
          );
        }

        // Recalcular total_points
        await lib.updateTotalPointsCascade(User, Tree, user.id);
      }

      await lib.createAuditLog(AuditLog, {
        collection: "affiliations",
        action: "cancel",
        target_id: id,
        user_id: affiliation.userId,
        admin_id: auth ? auth.user.id : null
      });
    }

    if (action == "check") {
      await setDelivered(Affiliation, AuditLog, lib, affiliation, true, { collection: "affiliations", adminId: auth ? auth.user.id : null });
    }

    if (action == "uncheck") {
      await setDelivered(Affiliation, AuditLog, lib, affiliation, false, { collection: "affiliations", adminId: auth ? auth.user.id : null });
    }

    if (action == "revert") {
      console.log("revert");

      const user = await User.findOne({ id: affiliation.userId });

      await Affiliation.delete({ id });

      const transactions = affiliation.transactions;
      console.log(transactions);

      for (let id of transactions) {
        await Transaction.delete({ id });
      }

      const userState = await lib.resolveUserAffiliationState(
        Affiliation,
        user.id
      );

      if (userState) {
        await User.update(
          { id: user.id },
          {
            ...userState,
            _activated: false,
            activated: false,
          }
        );
      } else {
        await User.update(
          { id: user.id },
          {
            affiliated: false,
            _activated: false,
            activated: false,
            plan: "default",
            affiliation_date: null,
            affiliation_points: 0,
            n: 0,
          }
        );
      }

      // UPDATE STOCK
      console.log("UPDATE STOCK ...");
      const office_id = affiliation.office;
      const products = affiliation.products;

      const office = await Office.findOne({ id: office_id });

      products.forEach((p, i) => {
        if (office.products[i]) office.products[i].total += products[i].total;
      });

      await Office.update(
        { id: office_id },
        {
          products: office.products,
        }
      );

      await lib.createAuditLog(AuditLog, {
        collection: "affiliations",
        action: "revert",
        target_id: id,
        user_id: user.id,
        admin_id: auth ? auth.user.id : null
      });
    }

    return res.json(success());
    } finally {
      if (id) {
        processingAffiliations.delete(id);
      }
    }
  }
};

export default async (req, res) => {
  await midd(req, res);
  const auth = await requireAdmin(req, res);
  if (!auth) return;
  return handler(req, res, auth);
};