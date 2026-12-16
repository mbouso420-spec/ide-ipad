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

function matchesBinaryMagicBytes(view, ext) {
  const len = view.length;
  switch (ext) {
    case "png":
    case "apng":
      return (
        len >= 8 &&
        view[0] === 0x89 &&
        view[1] === 0x50 &&
        view[2] === 0x4e &&
        view[3] === 0x47 &&
        view[4] === 0x0d &&
        view[5] === 0x0a &&
        view[6] === 0x1a &&
        view[7] === 0x0a
      );
    case "jpg":
    case "jpeg":
    case "jfif":
    case "pjpeg":
    case "pjp":
      return len >= 3 && view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff;
    case "gif":
      return (
        len >= 6 &&
        view[0] === 0x47 &&
        view[1] === 0x49 &&
        view[2] === 0x46 &&
        view[3] === 0x38 &&
        (view[4] === 0x37 || view[4] === 0x39) &&
        view[5] === 0x61
      );
    case "webp":
      return (
        len >= 12 &&
        view[0] === 0x52 &&
        view[1] === 0x49 &&
        view[2] === 0x46 &&
        view[3] === 0x46 &&
        view[8] === 0x57 &&
        view[9] === 0x45 &&
        view[10] === 0x42 &&
        view[11] === 0x50
      );
    case "bmp":
      return len >= 2 && view[0] === 0x42 && view[1] === 0x4d;
    case "ico":
      return len >= 4 && view[0] === 0x00 && view[1] === 0x00 && view[2] === 0x01 && view[3] === 0x00;
    case "cur":
      return len >= 4 && view[0] === 0x00 && view[1] === 0x00 && view[2] === 0x02 && view[3] === 0x00;
    case "tif":
    case "tiff":
      return (
        len >= 4 &&
        ((view[0] === 0x49 && view[1] === 0x49 && view[2] === 0x2a && view[3] === 0x00) ||
          (view[0] === 0x4d && view[1] === 0x4d && view[2] === 0x00 && view[3] === 0x2a))
      );
    case "avif":
    case "heic":
    case "heif":
      return len >= 12 && view[4] === 0x66 && view[5] === 0x74 && view[6] === 0x79 && view[7] === 0x70;
    case "pdf":
      return (
        len >= 5 &&
        view[0] === 0x25 &&
        view[1] === 0x50 &&
        view[2] === 0x44 &&
        view[3] === 0x46 &&
        view[4] === 0x2d
      );
    default:
      return true;
  }
}

/**
 * Rechaza cargas con extensión de imagen/PDF cuyo encabezado o contenido sea marcado activo (HTML/SVG/script)
 * o políglota (ej. `GIF89a<script>...` o relleno de espacios >1024 bytes).
 * @param {Uint8Array} view
 * @returns {boolean}
 */
function hasDisguisedActiveMarkup(view) {
  const maxScan = Math.min(view.length, 65536);
  if (maxScan === 0) return false;
  const activeMarkupRe =
    /^(?:<!doctype\s+html\b|<html\b|<head\b|<body\b|<script\b|<svg\b|<iframe\b)|^<\?xml\b[\s\S]{0,512}<(?:svg|script|html|xhtml)\b/i;

  // Comprobar UTF-16 LE / BE (con o sin BOM, incluso con espacios iniciales)
  const utf16ProbeLen = Math.min(maxScan, 4096);
  const looksUtf16Le =
    (utf16ProbeLen >= 2 && view[0] === 0xff && view[1] === 0xfe) ||
    (utf16ProbeLen >= 4 && view[1] === 0x00 && view[3] === 0x00 && view[0] !== 0x00);
  const looksUtf16Be =
    (utf16ProbeLen >= 2 && view[0] === 0xfe && view[1] === 0xff) ||
    (utf16ProbeLen >= 4 && view[0] === 0x00 && view[2] === 0x00 && view[1] !== 0x00);
  if (looksUtf16Le || looksUtf16Be) {
    try {
      const dec = new TextDecoder(looksUtf16Le ? "utf-16le" : "utf-16be");
      const text16 = stripLeadingPrologue(dec.decode(view.subarray(0, utf16ProbeLen - (utf16ProbeLen % 2))));
      if (activeMarkupRe.test(text16)) return true;
    } catch {
      /* ignorar fallo de decodificación UTF-16 */
    }
  }

  // Saltar espacios/BOM/NUL iniciales más allá de 1024 bytes antes de sondear encabezado
  let firstNonWs = 0;
  while (firstNonWs < maxScan) {
    const b = view[firstNonWs];
    if (b === 0 || b <= 32) {
      firstNonWs += 1;
      continue;
    }
    if (
      firstNonWs + 2 < maxScan &&
      view[firstNonWs] === 0xef &&
      view[firstNonWs + 1] === 0xbb &&
      view[firstNonWs + 2] === 0xbf
    ) {
      firstNonWs += 3;
      continue;
    }
    break;
  }

  const headEnd = Math.min(view.length, firstNonWs + 2048);
  let head = "";
  for (let i = firstNonWs; i < headEnd; i += 1) {
    head += String.fromCharCode(view[i]);
  }
  const normalized = stripLeadingPrologue(head);
  if (activeMarkupRe.test(normalized)) return true;

  // Detectar políglotas como `GIF89a<script>...</script>` o HTML/SVG/iframe sin requerir `<!doctype>`
  let polyProbe = head;
  if (maxScan > headEnd) {
    const extraEnd = Math.min(maxScan, 16384);
    for (let i = headEnd; i < extraEnd; i += 1) {
      polyProbe += String.fromCharCode(view[i]);
    }
  }
  if (/<(?:script|iframe)\b[^>]*>/i.test(polyProbe)) return true;
  if (/<svg\b[^>]*>/i.test(polyProbe)) return true;
  return false;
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

export function uint8ArrayToBase64(bytes) {
  return bytesToBase64(bytes);
}

/**
 * Convierte una cadena codificada en Base64 a su representación cruda en Uint8Array.
 * Mantiene modo tolerante (`strict: false`) por compatibilidad con utilidades tolerantes de importación.
 * @param {string} base64
 * @returns {Uint8Array}
 */
export function base64ToUint8Array(base64, { strict = false } = {}) {
  return base64ToBytes(base64, { strict });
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
    if (!matchesBinaryMagicBytes(view, ext)) {
      return { ok: false, reason: `la firma binaria del archivo no corresponde al formato .${ext}` };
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

  if (hasNullBytes(view, view.length)) {
    return { ok: false, reason: "parece un archivo binario" };
  }

  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(view);
    return { ok: true, text };
  } catch {
    return { ok: false, reason: "no es texto UTF-8" };
  }
}
