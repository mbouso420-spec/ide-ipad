import { bytesToBase64, base64ToBytes, hasNullBytes } from "../utils/encoding.js";

/**
 * Decide si un archivo elegido para importar es texto editable o un recurso binario soportado.
 * Los binarios no soportados (ZIP, ejecutables, audio masivo…) se rechazan para evitar corrupciones.
 */

function extractBaseAndExtension(filePathOrName) {
  const base = String(filePathOrName || "").split(/[/\\]/).pop() || "";
  const ext = base.includes(".") ? base.split(".").pop().toLowerCase() : "";
  return { base, ext };
}

/**
 * Rechaza cargas con extensión de imagen/PDF cuyo encabezado sea claramente marcado activo (HTML/SVG/script)
 * para mitigar spoofing de MIME/extensión sin bloquear binarios sintéticos de prueba.
 * @param {Uint8Array} view
 * @returns {boolean}
 */
function stripLeadingPrologue(text) {
  let cursor = String(text || "").replace(/^\uFEFF|^\xEF\xBB\xBF/, "");
  let idx = 0;
  const len = cursor.length;
  while (idx < len) {
    const ch = cursor.charCodeAt(idx);
    if (ch === 0 || ch <= 32 || ch === 0xfeff) {
      idx += 1;
      continue;
    }
    if (cursor.startsWith("<!--", idx)) {
      const endComment = cursor.indexOf("-->", idx + 4);
      if (endComment === -1) break;
      idx = endComment + 3;
      continue;
    }
    break;
  }
  return cursor.slice(idx);
}

function hasDisguisedActiveMarkup(view) {
  const probeLen = Math.min(view.length, 1024);
  if (probeLen === 0) return false;
  const activeMarkupRe =
    /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<script\b|<svg\b|<iframe\b)|^<\?xml\b[\s\S]{0,512}<(?:svg|script|html|xhtml)\b/i;

  // Comprobar UTF-16 LE / BE (con o sin BOM, incluso con espacios iniciales)
  const looksUtf16Le =
    (probeLen >= 2 && view[0] === 0xff && view[1] === 0xfe) ||
    (probeLen >= 4 && view[1] === 0x00 && view[3] === 0x00 && view[0] !== 0x00);
  const looksUtf16Be =
    (probeLen >= 2 && view[0] === 0xfe && view[1] === 0xff) ||
    (probeLen >= 4 && view[0] === 0x00 && view[2] === 0x00 && view[1] !== 0x00);
  if (looksUtf16Le || looksUtf16Be) {
    try {
      const dec = new TextDecoder(looksUtf16Le ? "utf-16le" : "utf-16be");
      const text16 = stripLeadingPrologue(dec.decode(view.subarray(0, probeLen - (probeLen % 2))));
      if (activeMarkupRe.test(text16)) return true;
    } catch {
      /* ignorar fallo de decodificación UTF-16 */
    }
  }

  let head = "";
  for (let i = 0; i < probeLen; i += 1) {
    head += String.fromCharCode(view[i]);
  }
  const normalized = stripLeadingPrologue(head);
  if (activeMarkupRe.test(normalized)) return true;

  if (hasNullBytes(view, probeLen)) return false;
  return /<(?:script|svg|iframe)\b[^>]*>/i.test(head) && /<!doctype\s+html|<html\b/i.test(head);
}
export const BINARY_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "jfif", "pjpeg", "pjp", "gif", "webp", "avif", "apng", "ico", "cur", "bmp", "tif", "tiff", "heic", "heif", "psd",
  "pdf", "zip", "tar", "gz", "tgz", "7z", "rar", "bz2", "xz",
  "woff", "woff2", "ttf", "otf", "eot",
  "mp3", "wav", "ogg", "m4a", "flac", "mp4", "webm", "mov", "avi", "mkv",
  "exe", "dll", "so", "dylib", "o", "a", "obj", "bin", "wasm", "class", "jar", "pyc",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "sqlite", "db"
]);

export const IMAGE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "jfif", "pjpeg", "pjp", "gif", "webp", "avif", "apng", "ico", "cur", "bmp", "heic", "heif", "tif", "tiff", "svg"
]);

// SVG es texto XML editable (htmlBundler/CodeMirror lo requieren como texto), mientras avif/bmp sí son binarios soportados.
export const SUPPORTED_BINARY_ASSET_EXTENSIONS = new Set([
  ...[...IMAGE_EXTENSIONS].filter((ext) => ext !== "svg"),
  "pdf"
]);

/**
 * Determina si un archivo o ruta corresponde a un recurso binario.
 * @param {{ path?: string, name?: string, id?: string, isBinary?: boolean, base64?: string, encoding?: string } | string} file
 * @returns {boolean}
 */
export function isBinaryFile(file) {
  if (!file) return false;
  if (typeof file === "object") {
    if (file.isBinary) return true;
    if (file.base64 && typeof file.base64 === "string") return true;
    if (file.encoding === "base64") return true;
  }
  const path = typeof file === "string" ? file : (file.path || file.name || file.id || "");
  const { ext } = extractBaseAndExtension(path);
  return BINARY_EXTENSIONS.has(ext);
}

/**
 * Determina si un archivo o ruta corresponde a una imagen visualizable.
 * @param {{ path?: string, name?: string, id?: string } | string} file
 * @returns {boolean}
 */
export function isImageFile(file) {
  const path = typeof file === "string" ? file : (file?.path || file?.name || file?.id || "");
  const { ext } = extractBaseAndExtension(path);
  return IMAGE_EXTENSIONS.has(ext);
}

/**
 * Devuelve el tipo MIME adecuado para un archivo de imagen.
 * @param {string} fileNameOrPath
 * @returns {string}
 */
export function getImageMimeType(fileNameOrPath) {
  const { ext } = extractBaseAndExtension(fileNameOrPath);
  switch (ext) {
    case "png": return "image/png";
    case "jpg":
    case "jpeg":
    case "jfif":
    case "pjpeg":
    case "pjp": return "image/jpeg";
    case "gif": return "image/gif";
    case "webp": return "image/webp";
    case "apng": return "image/apng";
    case "svg": return "image/svg+xml";
    case "ico":
    case "cur": return "image/x-icon";
    case "bmp": return "image/bmp";
    case "avif": return "image/avif";
    case "heic":
    case "heif": return "image/heic";
    case "tif":
    case "tiff": return "image/tiff";
    default: return "image/png";
  }
}

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_GITHUB_IMAGE_BYTES = 25 * 1024 * 1024; // 25 MB para fotos de alta resolución en repositorios GitHub
const SNIFF_BYTES = 8000;

export function uint8ArrayToBase64(bytes) {
  return bytesToBase64(bytes);
}

/**
 * Convierte una cadena codificada en Base64 a su representación cruda en Uint8Array.
 * Mantiene modo tolerante (`strict: false`) por compatibilidad con utilidades tolerantes de importación.
 * @param {string} base64
 * @returns {Uint8Array}
 */
export function base64ToUint8Array(base64) {
  return base64ToBytes(base64, { strict: false });
}

/**
 * @param {Uint8Array} bytes
 * @param {string} fileName
 * @param {{ allowBinaryAssets?: boolean }} [options]
 * @returns {{ ok: true, text?: string, isBinary?: boolean, base64?: string } | { ok: false, reason: string }}
 */
export function decodeImportedFile(bytes, fileName, options = {}) {
  let view;
  if (bytes instanceof Uint8Array) {
    view = bytes;
  } else if (bytes instanceof ArrayBuffer) {
    view = new Uint8Array(bytes);
  } else if (ArrayBuffer.isView(bytes)) {
    view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  } else if (Array.isArray(bytes)) {
    if (bytes.length > MAX_IMPORT_FILE_BYTES) {
      return { ok: false, reason: "supera el límite de 5 MB por archivo" };
    }
    view = new Uint8Array(bytes);
  } else {
    return { ok: false, reason: "contenido de archivo inválido" };
  }

  if (view.length > MAX_IMPORT_FILE_BYTES) {
    return { ok: false, reason: "supera el límite de 5 MB por archivo" };
  }
  const { base, ext } = extractBaseAndExtension(fileName);

  if (options.allowBinaryAssets && SUPPORTED_BINARY_ASSET_EXTENSIONS.has(ext)) {
    if (hasDisguisedActiveMarkup(view)) {
      return { ok: false, reason: "el contenido activo HTML/SVG no coincide con la extensión binaria" };
    }
    return {
      ok: true,
      isBinary: true,
      base64: uint8ArrayToBase64(view),
      fileName: base
    };
  }

  if (BINARY_EXTENSIONS.has(ext)) {
    return { ok: false, reason: "es un archivo binario: imagen, documento o comprimido" };
  }

  if (hasNullBytes(view, SNIFF_BYTES)) {
    return { ok: false, reason: "parece un archivo binario" };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(view);
    return { ok: true, text };
  } catch {
    return { ok: false, reason: "no es texto UTF-8" };
  }
}
