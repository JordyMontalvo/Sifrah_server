// Boleta o factura que el socio pide en la compra. Se guarda con la misma forma
// que usa la tienda externa. No rechaza la compra: cuando llega aquí el pago
// ya pudo haberse hecho, y Finanzas ve los datos tal como se declararon.

const clean = (v, max) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "");

function readProof(body) {
  const type = clean(body && body.proofType, 10).toLowerCase();
  if (type !== "boleta" && type !== "factura") return null;
  const invoice = type === "factura";
  return {
    type,
    document: invoice ? "" : clean(body.proofDocument, 20),
    ruc: invoice ? clean(body.proofRUC, 11) : "",
    razon_social: invoice ? clean(body.proofRazonSocial, 120) : "",
    direccion_fiscal: invoice ? clean(body.proofDireccionFiscal, 160) : "",
  };
}

/** Lo que el pedido tiene guardado. Los canjes lo llevan en `delivery_info`. */
function storedProof(doc) {
  if (doc.proof && doc.proof.type) return doc.proof;
  const d = doc.delivery_info || {};
  if (!d.receipt_type) return null;
  return {
    type: d.receipt_type,
    document: d.proof_document || "",
    ruc: d.proof_ruc || "",
    razon_social: d.proof_razon_social || "",
    direccion_fiscal: d.proof_direccion_fiscal || "",
  };
}

/** Registro desde Finanzas. A diferencia de la compra, aquí sí se exige que esté completo. */
function checkProof(body) {
  if (body && body.proofType === "none") {
    return { proof: { type: "none", document: "", ruc: "", razon_social: "", direccion_fiscal: "" } };
  }
  // Se valida lo escrito, no lo recortado: un RUC de 12 dígitos no debe pasar como uno de 11
  const proof = readProof(body);
  if (!proof) return { error: "Elige boleta, factura o no solicitado." };
  if (proof.type === "boleta" && !/^[0-9A-Za-z]{8,12}$/.test(clean(body.proofDocument, 60))) {
    return { error: "El documento debe tener entre 8 y 12 letras o números." };
  }
  if (proof.type === "factura") {
    if (!/^\d{11}$/.test(clean(body.proofRUC, 60))) return { error: "El RUC debe tener 11 dígitos." };
    if (!proof.razon_social) return { error: "Indica la razón social." };
  }
  return { proof };
}

/** "Factura / 20123456789 / Demo SAC", para el historial. */
function proofText(p) {
  if (!p || !p.type) return "No registrado";
  if (p.type === "none") return "No solicitado";
  return p.type === "factura"
    ? ["Factura", p.ruc, p.razon_social, p.direccion_fiscal].filter(Boolean).join(" / ")
    : ["Boleta", p.document].filter(Boolean).join(" / ");
}

module.exports = { readProof, storedProof, checkProof, proofText };
