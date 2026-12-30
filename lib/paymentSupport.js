import crypto from "crypto";
import { uploadToBunny } from "./bunnyUpload";

const MAX_BYTES = 4 * 1024 * 1024;

/** El formato sale del contenido del archivo, no de su nombre. */
function imageType(buffer) {
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return "jpg";
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buffer.toString("latin1", 0, 4) === "RIFF" && buffer.toString("latin1", 8, 12) === "WEBP") return "webp";
  return "";
}

/** Sube el soporte (imagen en base64) de un pago complementario. Es opcional. */
export async function readSupport(base64) {
  if (!base64) return { url: "" };
  if (typeof base64 !== "string") return { error: "El soporte no es válido." };
  const buffer = Buffer.from(base64, "base64");
  if (buffer.length > MAX_BYTES) return { error: "El soporte supera los 4 MB." };
  const type = imageType(buffer);
  if (!type) return { error: "El soporte debe ser una imagen JPG, PNG o WEBP." };
  try {
    const fileName = `${crypto.randomBytes(16).toString("hex")}.${type}`;
    return await uploadToBunny({ fileName, dir: "payment-supports", fileData: base64 });
  } catch (e) {
    console.error("[payment-support]", e.message);
    return { error: "No se pudo subir el soporte. Inténtalo de nuevo o registra el pago sin él." };
  }
}
