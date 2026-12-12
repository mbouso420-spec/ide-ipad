/**
 * Constantes, utilidades de rutas y escapado HTML compartidas entre los empaquetadores de vista previa.
 */

import { CONTROL_CHARS_GLOBAL_RE } from "../security/credentialGuard.js";
import { normalizePath } from "../storage/workspaceDb.js";
import { getImageMimeType } from "../storage/fileImport.js";
import { escapeHtml } from "../utils/dom.js";
import { base64ToBytes, escapeRegExp, FORBIDDEN_PATH_SEGMENTS } from "../utils/encoding.js";

export { normalizePath, escapeHtml, escapeRegExp };

export const HTML_EXTENSIONS = new Set(["html", "htm"]);
export const JS_EXTENSIONS = new Set(["js", "mjs", "cjs"]);
export const CSS_EXTENSIONS = new Set(["css"]);
export const PYTHON_EXTENSIONS = new Set(["py", "pyw"]);
export const MARKDOWN_EXTENSIONS = new Set(["md", "markdown"]);
export const SQL_EXTENSIONS = new Set(["sql"]);
export const C_EXTENSIONS = new Set(["c", "h"]);
export const CPP_EXTENSIONS = new Set(["cpp", "cxx", "cc", "hpp", "hxx", "hh"]);
export const RUST_EXTENSIONS = new Set(["rs"]);
export const GO_EXTENSIONS = new Set(["go"]);
export const JAVA_EXTENSIONS = new Set(["java"]);
export const CSHARP_EXTENSIONS = new Set(["cs"]);
export const TS_EXTENSIONS = new Set(["ts", "tsx"]);

export const MAX_PREVIEW_ASSET_BYTES = 512 * 1024; // 512 KB por recurso individual
export const MAX_TOTAL_INLINED_CSS = 2 * 1024 * 1024; // 2 MB presupuesto total acumulado de CSS

export const IGNORED_PREVIEW_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".cache",
  "venv",
  ".venv",
  "target",
  "bin",
  "obj",
  ".turbo",
  "out"
]);

/**
 * Indica si alguna carpeta de la ruta pertenece a directorios de artefactos/dependencias ignorados.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isIgnoredPreviewPath(filePath) {
  for (const part of String(filePath || "").split("/")) {
    if (IGNORED_PREVIEW_DIRS.has(part.toLowerCase())) {
      return true;
    }
  }
  return false;
}

export function getFileExtension(path) {
  const base = String(path || "").split(/[/\\]/).pop() || "";
  if (!base.includes(".")) return "";
  return base.split(".").pop().toLowerCase();
}

export function getParentFolder(path) {
  const clean = normalizePath(path);
  return clean.includes("/") ? clean.slice(0, clean.lastIndexOf("/")) : "";
}

export function resolveRelativePath(baseDir, relPath) {
  const safeBase = String(baseDir ?? "").replace(/\\/g, "/");
  const safeRel = String(relPath ?? "").replace(/\\/g, "/");
  if (safeRel.startsWith("/")) {
    return normalizePath(safeRel);
  }
  const stack = safeBase ? safeBase.split("/").filter(Boolean) : [];
  const parts = safeRel.split("/");
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join("/");
}

export function escapeAttr(str) {
  return escapeHtml(str ?? "");
}

export function escapeHtmlText(str) {
  return escapeHtml(str ?? "");
}

export function normalizeNfc(value) {
  const str = String(value ?? "");
  return typeof str.normalize === "function" ? str.normalize("NFC") : str;
}

export const FORBIDDEN_VIRTUAL_SEGMENTS = FORBIDDEN_PATH_SEGMENTS;

/**
 * Normaliza un nombre de archivo para el sistema de archivos virtual de Clang WASI / Wandbox.
 * @param {string} rawPath
 * @param {string} [fallback="main.c"]
 * @returns {string}
 */
export function sanitizeVirtualSourcePath(rawPath, fallback = "main.c") {
  let clean = String(rawPath || "")
    .replace(CONTROL_CHARS_GLOBAL_RE, "")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .trim();
  const segments = clean ? clean.split("/").map((seg) => seg.trim()) : [];
  if (
    !clean ||
    segments.some((seg) => !seg || seg.includes(":") || FORBIDDEN_VIRTUAL_SEGMENTS.has(seg)) ||
    segments.join("/").toLowerCase() === "program.wasm"
  ) {
    clean = fallback;
  } else {
    clean = segments.join("/");
  }
  if (clean && (clean.startsWith("-") || clean.startsWith("@"))) {
    clean = `./${clean}`;
  }
  return clean;
}

/**
 * Decodifica entidades HTML/XML numéricas y básicas (preservando espacios), con límite de pasadas
 * para neutralizar ofuscación multi-codificada en atributos HTML y estilos SVG.
 * @param {string} value
 * @param {number} [maxPasses=3]
 * @returns {string}
 */
export function decodeHtmlEntities(value, maxPasses = 3) {
  let out = String(value || "");
  if (!out.includes("&")) return out;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const next = out
      .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
        const cp = Number.parseInt(hex, 16);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      })
      .replace(/&#(\d+);?/g, (_, dec) => {
        const cp = Number.parseInt(dec, 10);
        return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
      })
      .replace(/&colon;/gi, ":")
      .replace(/&tab;/gi, "\t")
      .replace(/&newline;/gi, "\n")
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&");
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * Normaliza una referencia URL antes de evaluar esquemas peligrosos en previews.
 * Elimina caracteres de control ASCII que podrían evadir regex simples en navegadores.
 */
export function normalizePreviewUrlRef(ref) {
  return String(ref ?? "")
    .replace(/[\u0000-\u001f\u007f]+/g, "")
    .trim()
    .toLowerCase();
}

const preconnectedOrigins = new Set();

/**
 * Inyecta bajo demanda un `<link rel="preconnect">` para un origen HTTPS externo
 * (Wandbox, jsDelivr CDN, etc.) la primera vez que se usa un runtime que lo necesita,
 * sin impactar el arranque en frío ni los lenguajes 100% locales.
 * @param {string} origin
 * @returns {boolean}
 */
export function ensureOriginPreconnect(origin) {
  const clean = String(origin || "").trim();
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(clean)) return false;
  if (preconnectedOrigins.has(clean)) return true;
  if (typeof document === "undefined" || !document.head || typeof document.createElement !== "function") {
    return false;
  }
  try {
    if (document.head.querySelector?.(`link[rel="preconnect"][href="${clean}"]`)) {
      preconnectedOrigins.add(clean);
      return true;
    }
    const link = document.createElement("link");
    link.rel = "preconnect";
    link.href = clean;
    link.crossOrigin = "anonymous";
    document.head.appendChild(link);
    preconnectedOrigins.add(clean);
    return true;
  } catch {
    return false;
  }
}

export function isBlockedPreviewUrlScheme(ref) {
  const normalized = normalizePreviewUrlRef(ref);
  return (
    normalized.startsWith("javascript:") ||
    normalized.startsWith("vbscript:") ||
    normalized.startsWith("data:") ||
    normalized.startsWith("file:") ||
    normalized.startsWith("filesystem:")
  );
}

/**
 * Codifica con encodeURIComponent sustituyendo pares subrogados huérfanos por U+FFFD para evitar URIError.
 * @param {string} value
 * @returns {string}
 */
export function safeEncodeURIComponent(value) {
  const safe = String(value ?? "").replace(
    /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g,
    (match) => (match.length === 2 ? match : "\uFFFD")
  );
  return encodeURIComponent(safe);
}

const SVG_DANGEROUS_TAG_NAMES = new Set([
  "script",
  "foreignobject",
  "iframe",
  "object",
  "embed",
  "applet",
  "meta",
  "base",
  "set",
  "animate",
  "animatecolor",
  "animatetransform",
  "animatemotion",
  "discard",
  "link",
  "handler",
  "listener"
]);

const SVG_URI_ATTR_NAMES = new Set(["href", "xlink:href", "src", "action", "formaction"]);
const SVG_EXTERNAL_URI_BLOCKED_TAGS = new Set(["use", "image", "feimage"]);
const SVG_URL_REF_ATTR_NAMES = new Set([
  "fill",
  "stroke",
  "filter",
  "clip-path",
  "mask",
  "cursor",
  "marker-start",
  "marker-mid",
  "marker-end"
]);

function getSvgLocalName(rawName) {
  const lower = String(rawName || "").toLowerCase();
  const colonIdx = lower.lastIndexOf(":");
  return colonIdx !== -1 ? lower.slice(colonIdx + 1) : lower;
}

function decodeSvgAttrValue(val) {
  return decodeHtmlEntities(val).replace(/[\u0000-\u0020\u007f]+/g, "").toLowerCase();
}

function isDangerousSvgUri(rawVal) {
  const normVal = decodeSvgAttrValue(rawVal);
  if (!normVal) return false;
  if (/^(?:javascript|vbscript|blob|file|filesystem):/i.test(normVal)) return true;
  if (normVal.startsWith("data:")) {
    return !/^data:image\/(?:png|jpeg|jpg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)[;,]/i.test(normVal);
  }
  return false;
}

function isExternalHttpSvgUri(rawVal) {
  const normVal = decodeSvgAttrValue(rawVal);
  if (!normVal) return false;
  return /^(?:https?:)?\/\//i.test(normVal);
}

function unescapeCssText(css) {
  const entitiesDecoded = decodeHtmlEntities(css)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\\(?:\r\n|[\n\r\f])/g, "");
  const cssDecoded = entitiesDecoded.replace(/\\([0-9a-f]{1,6})[\t\n\f\r ]?|\\([^\n\r\f])/gi, (_, hex, ch) => {
    if (ch) return ch;
    const cp = Number.parseInt(hex, 16);
    return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
  });
  return cssDecoded.replace(/[\u0000-\u0020\u007f]+/g, "").toLowerCase();
}

const DANGEROUS_CSS_RESIDUAL_RE =
  /(?:javascript|vbscript|blob|file|filesystem):|data:(?!image\/(?:png|jpeg|jpg|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)[;,])|url\(["']?(?:https?:)?\/\/|expression\(|-moz-binding|behavior:|@import/i;

function stripDangerousSvgCssRules(css) {
  return css
    .replace(/@import\b[^;]*(?:;|$)/gi, "")
    .replace(/expression\s*\([^)]*\)/gi, "")
    .replace(/(?:-moz-binding|behavior)\s*:[^;}]*/gi, "")
    .replace(/url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi, (full, q1, q2, bare) => {
      const raw = q1 ?? q2 ?? bare ?? "";
      const decodedCss = unescapeCssText(raw);
      if (isDangerousSvgUri(decodedCss) || isExternalHttpSvgUri(decodedCss)) {
        return "url(#)";
      }
      return full;
    });
}

function sanitizeSvgStyleBlock(css, { forStyleTag = false } = {}) {
  let safe = stripDangerousSvgCssRules(
    decodeHtmlEntities(css)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\\(?:\r\n|[\n\r\f])/g, "")
  );

  if (DANGEROUS_CSS_RESIDUAL_RE.test(unescapeCssText(safe))) {
    safe = stripDangerousSvgCssRules(
      safe.replace(/\\(?:\r\n|[\n\r\f])|\\([0-9a-f]{1,6}[\t\n\f\r ]?|.)/gi, "")
    ).replace(/(?:javascript|vbscript|blob|file|filesystem)\s*:/gi, "");
    if (DANGEROUS_CSS_RESIDUAL_RE.test(unescapeCssText(safe))) {
      return "";
    }
  }
  if (forStyleTag) {
    safe = safe.replace(/\]\]>/g, "").replace(/&/g, "&amp;").replace(/</g, "");
  }
  return safe;
}

const VALID_SVG_ATTR_NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9._:-]*$/;

function sanitizeSvgOpeningTag(tagSource) {
  // Parse tag name and attributes sequentially (handling quotes and slash separators)
  const len = tagSource.length;
  let i = 1;
  let isClose = false;
  if (tagSource[i] === "/") {
    isClose = true;
    i += 1;
  }
  const nameStart = i;
  while (i < len && !/[\s/>]/.test(tagSource[i])) i += 1;
  const tagName = tagSource.slice(nameStart, i);
  const tagLower = tagName.toLowerCase();
  const tagLocal = getSvgLocalName(tagLower);
  const isTagSelfClosing = !isClose && /\/\s*>$/.test(tagSource);
  if (!tagName || SVG_DANGEROUS_TAG_NAMES.has(tagLower) || SVG_DANGEROUS_TAG_NAMES.has(tagLocal)) {
    return { removed: true, tagLower, tagLocal, isClose, isSelfClosing: isTagSelfClosing, html: "" };
  }
  if (isClose) {
    return { removed: false, tagLower, tagLocal, isClose: true, isSelfClosing: false, html: `</${tagName}>` };
  }

  let selfClosing = false;
  const keptAttrs = [];
  while (i < len) {
    while (i < len && (tagSource[i] === "/" || /\s/.test(tagSource[i]))) {
      if (tagSource[i] === "/" && i + 1 < len && tagSource[i + 1] === ">") {
        selfClosing = true;
      }
      i += 1;
    }
    if (i >= len || tagSource[i] === ">") {
      if (i > 0 && tagSource[i - 1] === "/") selfClosing = true;
      break;
    }
    const attrStart = i;
    while (i < len && !/[\s=/>"']/.test(tagSource[i])) i += 1;
    const attrName = tagSource.slice(attrStart, i);
    if (!attrName) {
      i += 1;
      continue;
    }
    while (i < len && /\s/.test(tagSource[i])) i += 1;
    let rawAttrVal = null;
    let quote = "";
    if (i < len && tagSource[i] === "=") {
      i += 1;
      while (i < len && /\s/.test(tagSource[i])) i += 1;
      if (i < len && (tagSource[i] === '"' || tagSource[i] === "'")) {
        quote = tagSource[i];
        i += 1;
        const valStart = i;
        while (i < len && tagSource[i] !== quote) i += 1;
        rawAttrVal = tagSource.slice(valStart, i);
        if (i < len && tagSource[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(tagSource[i])) {
          if (tagSource[i] === "/" && i + 1 < len && tagSource[i + 1] === ">") break;
          i += 1;
        }
        rawAttrVal = tagSource.slice(valStart, i);
      }
    }

    if (!VALID_SVG_ATTR_NAME_RE.test(attrName)) {
      continue;
    }
    const attrLower = attrName.toLowerCase();
    const attrLocal = getSvgLocalName(attrLower);
    if (attrLower.startsWith("on") || attrLocal.startsWith("on")) {
      continue;
    }
    if (
      rawAttrVal !== null &&
      (SVG_URI_ATTR_NAMES.has(attrLower) || SVG_URI_ATTR_NAMES.has(attrLocal)) &&
      (isDangerousSvgUri(rawAttrVal) ||
        (SVG_EXTERNAL_URI_BLOCKED_TAGS.has(tagLocal) && isExternalHttpSvgUri(rawAttrVal)))
    ) {
      keptAttrs.push(`${attrName}="#"`);
      continue;
    }
    if (rawAttrVal !== null && (attrLocal === "style" || SVG_URL_REF_ATTR_NAMES.has(attrLocal))) {
      const needsStyleSanitize =
        attrLocal === "style" ||
        /url\s*\(/i.test(decodeHtmlEntities(rawAttrVal)) ||
        /url\s*\(/i.test(unescapeCssText(rawAttrVal));
      if (needsStyleSanitize) {
        const cleanedAttrVal = escapeHtml(sanitizeSvgStyleBlock(rawAttrVal));
        if (quote) {
          keptAttrs.push(`${attrName}=${quote}${cleanedAttrVal}${quote}`);
        } else {
          keptAttrs.push(`${attrName}="${cleanedAttrVal}"`);
        }
        continue;
      }
    }
    if (rawAttrVal === null) {
      keptAttrs.push(attrName);
    } else if (quote) {
      keptAttrs.push(`${attrName}=${quote}${rawAttrVal}${quote}`);
    } else {
      keptAttrs.push(`${attrName}="${rawAttrVal.replace(/"/g, "&quot;")}"`);
    }
  }

  const attrStr = keptAttrs.length > 0 ? ` ${keptAttrs.join(" ")}` : "";
  const closeSlash = selfClosing ? " /" : "";
  return {
    removed: false,
    tagName,
    tagLower,
    tagLocal,
    isClose: false,
    isSelfClosing: selfClosing,
    html: `<${tagName}${attrStr}${closeSlash}>`
  };
}

/**
 * Sanea SVG antes de pasarlo a `data:image/svg+xml` para neutralizar scripts embebidos,
 * `foreignObject`, animaciones SVG activas, entidades XML, cualquier cantidad de `on*` y URIs peligrosas.
 * @param {string} svgMarkup
 * @returns {string|null}
 */
export function sanitizeSvgMarkup(svgMarkup) {
  if (typeof svgMarkup !== "string" || !svgMarkup.trim()) return null;

  const stripPass = (input) => {
    const out = [];
    let i = 0;
    const len = input.length;
    let skipDepthTag = null;
    let skipDepthCount = 0;

    while (i < len) {
      const lt = input.indexOf("<", i);
      if (lt === -1) {
        if (!skipDepthTag) out.push(input.slice(i));
        break;
      }
      if (!skipDepthTag && lt > i) {
        out.push(input.slice(i, lt));
      }
      if (input.startsWith("<!--", lt)) {
        const endComment = input.indexOf("-->", lt + 4);
        i = endComment === -1 ? len : endComment + 3;
        continue;
      }
      if (input.startsWith("<?", lt)) {
        const endPi = input.indexOf("?>", lt + 2);
        i = endPi === -1 ? len : endPi + 2;
        continue;
      }
      if (input.startsWith("<![CDATA[", lt)) {
        const endCdata = input.indexOf("]]>", lt + 9);
        i = endCdata === -1 ? len : endCdata + 3;
        continue;
      }
      if (/^<!(?:doctype|entity|attlist|element|notation)/i.test(input.slice(lt, lt + 14))) {
        let j = lt + 2;
        let q = "";
        let bracketDepth = 0;
        while (j < len) {
          const c = input[j];
          if (q) {
            if (c === q) q = "";
          } else if (c === '"' || c === "'") {
            q = c;
          } else if (c === "[") {
            bracketDepth += 1;
          } else if (c === "]" && bracketDepth > 0) {
            bracketDepth -= 1;
          } else if (c === ">" && bracketDepth === 0) {
            j += 1;
            break;
          }
          j += 1;
        }
        i = j;
        continue;
      }

      // Buscar fin del tag respetando comillas; si hay otro '<' sin comillas antes de '>',
      // neutralizar el fragmento incompleto como '&lt;' para evitar recomposición de tags peligrosos.
      let j = lt + 1;
      let quote = "";
      let brokenByLt = false;
      while (j < len) {
        const ch = input[j];
        if (quote) {
          if (ch === quote) quote = "";
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === "<") {
          brokenByLt = true;
          break;
        } else if (ch === ">") {
          j += 1;
          break;
        }
        j += 1;
      }
      if (brokenByLt || j > len || (j === len && input[len - 1] !== ">")) {
        if (!skipDepthTag) {
          out.push("&lt;", input.slice(lt + 1, j));
        }
        i = j;
        continue;
      }
      const rawTag = input.slice(lt, j);
      const parsed = sanitizeSvgOpeningTag(rawTag);

      if (skipDepthTag) {
        const sameSkipTag = parsed.tagLocal === skipDepthTag || parsed.tagLower === skipDepthTag;
        if (sameSkipTag) {
          if (parsed.isClose) {
            skipDepthCount -= 1;
            if (skipDepthCount <= 0) {
              skipDepthTag = null;
              skipDepthCount = 0;
            }
          } else if (!parsed.isSelfClosing) {
            skipDepthCount += 1;
          }
        }
        i = j;
        continue;
      }

      if (parsed.removed) {
        if (!parsed.isClose && !parsed.isSelfClosing) {
          skipDepthTag = parsed.tagLocal || parsed.tagLower;
          skipDepthCount = 1;
        }
        i = j;
        continue;
      }

      if (parsed.tagLocal === "style" && !parsed.isClose && !parsed.isSelfClosing) {
        const restAfterStyle = input.slice(j);
        const closeStyleMatch = /<\/(?:[a-z0-9_-]+:)?style\s*>/i.exec(restAfterStyle);
        const rawCssBody = closeStyleMatch ? restAfterStyle.slice(0, closeStyleMatch.index) : restAfterStyle;
        const cssBody = rawCssBody
          .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, "$1")
          .replace(/<!\[CDATA\[/gi, "")
          .replace(/\]\]>/g, "");
        out.push(parsed.html, sanitizeSvgStyleBlock(cssBody, { forStyleTag: true }), `</${parsed.tagName}>`);
        i = closeStyleMatch ? j + closeStyleMatch.index + closeStyleMatch[0].length : len;
        continue;
      }

      out.push(parsed.html);
      i = j;
    }

    return out.join("");
  };

  let cleaned = svgMarkup;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = stripPass(cleaned);
    if (next === cleaned) break;
    cleaned = next;
  }

  if (!/<svg[\s>/]/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

const PREVIEW_BASE64_RE = /^[A-Za-z0-9+/_=-]+$/;

/**
 * Escapa cierres `</script` para inyectar JS seguro dentro de etiquetas `<script>`.
 */
export const escapeCloseScript = (js) => String(js ?? "").replace(/<\/script(?=[\s>/]|$)/gi, "<\\/script");

/**
 * Serializa datos JSON de forma segura para embeber dentro de `<script>`,
 * neutralizando tanto `</script` como secuencias HTML5 `<!-- <script>`.
 * @param {any} value
 * @returns {string}
 */
export function escapeJsonForInlineScript(value) {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

/**
 * Construye una URL `data:` segura para una imagen o SVG del workspace.
 * Siempre sanea SVG incluso cuando se almacenó con `base64` o `isBinary: true`.
 *
 * @param {object} entry
 * @param {string} [refPath=""]
 * @param {{ mimeResolver?: (p: string) => string, budgetCheck?: (bytesLen: number, isSvg: boolean) => boolean }} [options]
 * @returns {{ src: string, isSvg: boolean, byteLength: number } | null}
 */
export function buildSafeImageDataUrl(
  entry,
  refPath = "",
  { mimeResolver = getImageMimeType, budgetCheck = null } = {}
) {
  if (!entry) return null;
  const rawTargetPath = entry.path || refPath || "";
  const targetPath = String(rawTargetPath).split(/[?#]/)[0];
  const ext = getFileExtension(targetPath);
  const resolvedMime = mimeResolver(targetPath);
  const rawB64Candidate =
    typeof entry.base64 === "string" && entry.base64.length > 0
      ? entry.base64
      : entry.isBinary && typeof entry.content === "string" && entry.content.length > 0
        ? entry.content
        : null;
  let extractedB64 = rawB64Candidate;
  let dataUrlMimeOverride = null;
  if (typeof extractedB64 === "string") {
    const trimmedB64 = extractedB64.trim();
    const dataPrefixMatch = /^data:(image\/[a-z0-9.+-]+);base64,([\s\S]+)$/i.exec(trimmedB64);
    if (dataPrefixMatch) {
      dataUrlMimeOverride = dataPrefixMatch[1].toLowerCase();
      extractedB64 = dataPrefixMatch[2];
    }
  }
  const compactB64 = typeof extractedB64 === "string" ? extractedB64.replace(/\s+/g, "") : "";
  let stdB64 = null;
  if (compactB64 && PREVIEW_BASE64_RE.test(compactB64)) {
    const normalized = compactB64.replace(/-/g, "+").replace(/_/g, "/");
    const rem = normalized.length % 4;
    if (rem === 0) {
      stdB64 = normalized;
    } else if (rem === 2) {
      stdB64 = `${normalized}==`;
    } else if (rem === 3) {
      stdB64 = `${normalized}=`;
    }
  }

  if (ext === "svg" || resolvedMime === "image/svg+xml" || dataUrlMimeOverride === "image/svg+xml") {
    let svgText = typeof entry.content === "string" && entry.content.trim().length > 0 && !entry.isBinary
      ? entry.content
      : "";
    if (!svgText && stdB64) {
      try {
        svgText = new TextDecoder("utf-8", { fatal: false }).decode(base64ToBytes(stdB64));
      } catch {
        svgText = "";
      }
    }
    if (!svgText.trim()) return null;
    if (typeof budgetCheck === "function" && !budgetCheck(svgText.length, true)) return null;
    const sanitizedSvg = sanitizeSvgMarkup(svgText);
    if (!sanitizedSvg) return null;
    const svgWithXmlns = /<svg\b[^>]*\bxmlns\s*=/i.test(sanitizedSvg)
      ? sanitizedSvg
      : sanitizedSvg.replace(/<svg(?=[\s/>])/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    try {
      const encodedSvg = safeEncodeURIComponent(svgWithXmlns)
        .replace(/'/g, "%27")
        .replace(/"/g, "%22");
      return {
        src: `data:image/svg+xml;charset=utf-8,${encodedSvg}`,
        isSvg: true,
        byteLength: svgWithXmlns.length
      };
    } catch {
      return null;
    }
  }

  if (stdB64) {
    if (typeof budgetCheck === "function" && !budgetCheck(stdB64.length, false)) return null;
    const mime = dataUrlMimeOverride || mimeResolver(targetPath);
    return {
      src: `data:${mime};base64,${stdB64}`,
      isSvg: false,
      byteLength: Math.floor((stdB64.length * 3) / 4)
    };
  }
  return null;
}

/**
 * Construye una clave de almacenamiento acotada por proyecto para historiales de vista previa.
 * @param {string} prefix
 * @param {string} projectId
 * @returns {string}
 */
export function buildProjectHistoryStorageKey(prefix, projectId) {
  const safeId = String(projectId || "default").trim() || "default";
  return `${prefix}.${safeId}`;
}

/**
 * Lee una lista de historial deduplicada y acotada desde un objeto Storage.
 * @param {string} storageKey
 * @param {Storage | null} [storage]
 * @param {number} [maxItems]
 * @param {number} [maxChars]
 * @returns {string[]}
 */
export function loadBoundedStorageHistory(
  storageKey,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
  maxItems = 10,
  maxChars = 4000
) {
  if (!storage || typeof storage.getItem !== "function") return [];
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out = [];
    for (const item of parsed) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > maxChars) continue;
      if (out.length === 0 || out[out.length - 1] !== trimmed) {
        out.push(trimmed);
      }
      if (out.length >= maxItems) break;
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Guarda una nueva entrada al inicio de un historial acotado en Storage sin duplicar consecutivos.
 * @param {string} storageKey
 * @param {string} rawEntry
 * @param {Storage | null} [storage]
 * @param {number} [maxItems]
 * @param {number} [maxChars]
 * @returns {string[]}
 */
export function saveBoundedStorageHistoryEntry(
  storageKey,
  rawEntry,
  storage = typeof localStorage !== "undefined" ? localStorage : null,
  maxItems = 10,
  maxChars = 4000
) {
  const trimmed = typeof rawEntry === "string" ? rawEntry.trim() : "";
  const existing = loadBoundedStorageHistory(storageKey, storage, maxItems, maxChars);
  if (!trimmed || trimmed.length > maxChars) {
    return existing;
  }
  const next = existing[0] === trimmed
    ? existing.slice(0, maxItems)
    : [trimmed, ...existing].slice(0, maxItems);
  if (storage && typeof storage.setItem === "function") {
    try {
      storage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* tolerante a QuotaExceededError / SecurityError */
    }
  }
  return next;
}
