/**
 * Diagnóstico / linting en vivo bajo demanda (debounce 500 ms) para JavaScript (Acorn lazy),
 * TypeScript / TSX (transpilación offline + Acorn), JSON (`JSON.parse` + localizador de línea/columna),
 * HTML (escáner estructural puro) y CSS (escáner estructural puro sin dependencias).
 */

import { transpileTypeScriptAndJsx } from "../preview/tsTranspiler.js";
import { JSX_RUNTIME_HELPER } from "../preview/ts/jsxExpander.js";
import {
  getPathExtension,
  HTML_VOID_TAGS,
  indexToLineCol,
  JS_REGEX_PREFIX_KEYWORDS,
  normalizeSlashPath
} from "./languageConfig.js";

export const LIVE_LINT_DEBOUNCE_MS = 500;
export const MAX_LIVE_LINT_CHARS = 350000;
const ACORN_CDN_URL = "https://esm.sh/acorn@8.14.0";
const MAX_LIVE_DIAGNOSTICS = 25;
const ACORN_LOAD_TIMEOUT_MS = 4000;
const ACORN_RETRY_COOLDOWN_MS = 60_000;

const LIVE_LINT_EXTENSIONS = new Set([
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "mts",
  "cts",
  "json",
  "html",
  "htm",
  "css",
  "c",
  "h",
  "cpp",
  "cxx",
  "cc",
  "hpp",
  "hxx",
  "hh",
  "rs",
  "go",
  "java",
  "cs",
  "py",
  "pyw",
  "sql",
  "md",
  "markdown"
]);

const JSON_NUM_STICKY_RE = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const HTML_TAG_NAME_RE = /^([a-zA-Z][a-zA-Z0-9:-]*)/;
const HTML_CLOSE_TAG_RE = {
  script: /<\/script\s*>/gi,
  style: /<\/style\s*>/gi
};

let lazyAcornModulePromise = null;
let lastAcornFailureAt = 0;

/**
 * Carga diferida y compartida de Acorn desde CDN con timeout acotado y cooldown ante fallos
 * para evitar tormentas de red offline o sesiones colgadas en iPadOS.
 */
export async function loadAcornModule() {
  if (lazyAcornModulePromise) return lazyAcornModulePromise;
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return null;
  }
  if (lastAcornFailureAt && (Date.now() - lastAcornFailureAt) < ACORN_RETRY_COOLDOWN_MS) {
    return null;
  }

  let timeoutId = null;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => reject(new Error("Acorn load timeout")), ACORN_LOAD_TIMEOUT_MS);
    if (typeof timeoutId?.unref === "function") timeoutId.unref();
  });

  lazyAcornModulePromise = Promise.race([import(ACORN_CDN_URL), timeoutPromise])
    .then((mod) => {
      if (timeoutId !== null) clearTimeout(timeoutId);
      if (mod && typeof mod.parse === "function") {
        lastAcornFailureAt = 0;
        return mod;
      }
      lazyAcornModulePromise = null;
      lastAcornFailureAt = Date.now();
      return null;
    })
    .catch(() => {
      if (timeoutId !== null) clearTimeout(timeoutId);
      lazyAcornModulePromise = null;
      lastAcornFailureAt = Date.now();
      return null;
    });

  return lazyAcornModulePromise;
}

async function getLazyAcornParse() {
  const mod = await loadAcornModule();
  return typeof mod?.parse === "function" ? mod.parse : null;
}

function extractHtmlTagAttributes(rawTag, startOffset) {
  const attrs = [];
  const len = rawTag.length;
  let pos = startOffset;
  while (pos < len) {
    while (pos < len && (rawTag.charCodeAt(pos) <= 32 || rawTag[pos] === "/")) pos += 1;
    if (pos >= len) break;
    const attrStart = pos;
    while (pos < len) {
      const ch = rawTag[pos];
      if (ch <= " " || ch === "=" || ch === "/") break;
      pos += 1;
    }
    const attrName = rawTag.slice(attrStart, pos).toLowerCase();
    while (pos < len && rawTag.charCodeAt(pos) <= 32) pos += 1;
    let attrVal = "";
    if (pos < len && rawTag[pos] === "=") {
      pos += 1;
      while (pos < len && rawTag.charCodeAt(pos) <= 32) pos += 1;
      if (pos < len && (rawTag[pos] === '"' || rawTag[pos] === "'")) {
        const quote = rawTag[pos];
        pos += 1;
        const valStart = pos;
        while (pos < len && rawTag[pos] !== quote) pos += 1;
        attrVal = rawTag.slice(valStart, pos);
        if (pos < len) pos += 1;
      } else {
        const valStart = pos;
        while (pos < len && rawTag.charCodeAt(pos) > 32 && rawTag[pos] !== "/") pos += 1;
        attrVal = rawTag.slice(valStart, pos);
      }
    }
    if (attrName) {
      attrs.push({ name: attrName, value: attrVal, offset: attrStart });
    }
  }
  return attrs;
}

const EXTERNAL_OR_DYNAMIC_ASSET_RE = /^(?:https?:|data:|blob:|mailto:|tel:|javascript:|about:|\/\/|#)/i;

function buildProjectPathIndex(projectPaths) {
  if (!projectPaths) return null;
  const exactSet = new Set();
  const lowerMap = new Map();
  for (const raw of projectPaths) {
    const clean = normalizeSlashPath(raw);
    if (!clean) continue;
    exactSet.add(clean);
    const lower = clean.toLowerCase();
    if (!lowerMap.has(lower)) {
      lowerMap.set(lower, clean);
    }
  }
  return { exactSet, lowerMap };
}

function isExternalOrDynamicAssetRef(rawRef) {
  const trimmed = String(rawRef || "").trim();
  if (!trimmed) return true;
  if (EXTERNAL_OR_DYNAMIC_ASSET_RE.test(trimmed)) return true;
  if (trimmed.includes("${") || trimmed.includes("{{") || trimmed.includes("<%")) return true;
  return false;
}

function resolveLocalAssetRef(baseFilePath, rawRef) {
  const stripped = String(rawRef || "").trim().split(/[?#]/)[0].trim();
  let decoded = stripped;
  if (stripped.includes("%")) {
    try {
      decoded = decodeURIComponent(stripped);
    } catch {
      decoded = stripped;
    }
  }
  const normalizedRef = decoded.replace(/\\/g, "/");
  if (!normalizedRef) return null;

  if (normalizedRef.startsWith("/")) {
    return {
      cleanRef: stripped,
      resolvedPath: normalizeSlashPath(normalizedRef),
      escapesRoot: false
    };
  }

  const baseNorm = normalizeSlashPath(baseFilePath);
  const stack = baseNorm ? baseNorm.split("/").slice(0, -1) : [];
  let escapesRoot = false;
  for (const seg of normalizedRef.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (stack.length > 0) {
        stack.pop();
      } else {
        escapesRoot = true;
      }
    } else {
      stack.push(seg);
    }
  }
  return {
    cleanRef: stripped,
    resolvedPath: stack.join("/"),
    escapesRoot
  };
}

function checkLocalAssetReference(rawRef, indexOffset, filePath, pathIndex, tagLabel, pushIssue) {
  if (!pathIndex || isExternalOrDynamicAssetRef(rawRef)) return;
  const res = resolveLocalAssetRef(filePath, rawRef);
  if (!res || !res.resolvedPath) return;

  if (res.escapesRoot) {
    pushIssue(
      indexOffset,
      "warning",
      `[${tagLabel} warning] La ruta "${res.cleanRef}" sube fuera de la raíz del proyecto.`
    );
    return;
  }

  if (pathIndex.exactSet.has(res.resolvedPath)) return;

  // Coincidencia insensible a mayúsculas/minúsculas (ej. img/Logo.png vs img/logo.png)
  const caseMatch = pathIndex.lowerMap.get(res.resolvedPath.toLowerCase());
  if (caseMatch) {
    pushIssue(
      indexOffset,
      "warning",
      `[${tagLabel} warning] La ruta "${res.cleanRef}" no coincide en mayúsculas/minúsculas (archivo existente: "${caseMatch}").`
    );
    return;
  }

  pushIssue(
    indexOffset,
    "warning",
    `[${tagLabel} warning] Imagen o recurso no encontrado en el proyecto: "${res.cleanRef}".`
  );
}

function parseSrcsetUrls(rawSrcset) {
  const urls = [];
  const text = String(rawSrcset || "");
  if (!text.trim()) return urls;
  // Evitar partir data: URIs que contienen coma
  if (/^\s*data:/i.test(text)) return urls;
  for (const part of text.split(",")) {
    const candidate = part.trim().split(/\s+/)[0];
    if (candidate) urls.push(candidate);
  }
  return urls;
}

function scanCssUrlsForBrokenAssets(cssText, baseOffset, filePath, pathIndex, tagLabel, pushIssue) {
  if (!pathIndex || !cssText) return;
  const len = cssText.length;
  let i = 0;
  while (i < len) {
    const ch = cssText[i];
    if (ch === "/" && cssText[i + 1] === "*") {
      const end = cssText.indexOf("*/", i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (
      (ch === "u" || ch === "U") &&
      (cssText[i + 1] === "r" || cssText[i + 1] === "R") &&
      (cssText[i + 2] === "l" || cssText[i + 2] === "L") &&
      cssText[i + 3] === "("
    ) {
      const prevCh = i > 0 ? cssText[i - 1] : " ";
      if (/[a-zA-Z0-9_-]/.test(prevCh)) {
        i += 1;
        continue;
      }
      const urlStart = i;
      i += 4;
      while (i < len && cssText.charCodeAt(i) <= 32) i += 1;
      let rawRef = "";
      if (i < len && (cssText[i] === '"' || cssText[i] === "'")) {
        const q = cssText[i];
        i += 1;
        const valStart = i;
        while (i < len && cssText[i] !== q && cssText[i] !== "\n" && cssText[i] !== "\r") {
          if (cssText[i] === "\\") i += 2;
          else i += 1;
        }
        rawRef = cssText.slice(valStart, i);
        if (i < len && cssText[i] === q) i += 1;
        while (i < len && cssText[i] !== ")" && cssText[i] !== "\n") i += 1;
        if (i < len && cssText[i] === ")") i += 1;
      } else {
        const valStart = i;
        while (i < len && cssText[i] !== ")" && cssText[i] !== "\n" && cssText[i] !== "\r") i += 1;
        rawRef = cssText.slice(valStart, i).trim();
        if (i < len && cssText[i] === ")") i += 1;
      }
      if (rawRef) {
        checkLocalAssetReference(rawRef, baseOffset + urlStart, filePath, pathIndex, tagLabel, pushIssue);
      }
      continue;
    }
    i += 1;
  }
}

/**
 * Indica si un archivo participa en el diagnóstico en vivo del editor.
 * @param {string} filePath
 * @returns {boolean}
 */
export function isLiveLintablePath(filePath) {
  return LIVE_LINT_EXTENSIONS.has(getPathExtension(filePath));
}

/**
 * Convierte un índice de carácter 0-based en `{ line, column }` 1-based.
 * @param {string} text
 * @param {number} index
 */
/**
 * Escáner JSON ligero para obtener línea/columna cuando el motor JS (p. ej. WebKit/V8 moderno)
 * omite el índice exacto en `SyntaxError.message`.
 */
function locateJsonSyntaxFallback(text) {
  const len = text.length;
  let i = 0;

  const skipWs = () => {
    while (i < len) {
      const code = text.charCodeAt(i);
      if (code === 32 || code === 9 || code === 10 || code === 13) {
        i += 1;
      } else {
        break;
      }
    }
  };

  const fail = (msg, idx = i) => {
    const loc = indexToLineCol(text, idx);
    return { line: loc.line, column: loc.column, message: msg };
  };

  const parseString = () => {
    const start = i;
    i += 1; // '"'
    while (i < len) {
      const ch = text[i];
      if (ch === '"') {
        i += 1;
        return null;
      }
      if (ch === "\\") {
        i += 1;
        if (i >= len) return fail("Secuencia de escape JSON incompleta", start);
        const esc = text[i];
        if (!'"\\/bfnrtu'.includes(esc)) {
          return fail(`Escape JSON inválido "\\${esc}"`, i);
        }
        if (esc === "u") {
          const hex = text.slice(i + 1, i + 5);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
            return fail("Escape Unicode \\uXXXX inválido en JSON", i);
          }
          i += 4;
        }
        i += 1;
        continue;
      }
      if (text.charCodeAt(i) < 0x20) {
        return fail("Carácter de control sin escapar dentro de cadena JSON", i);
      }
      i += 1;
    }
    return fail("Cadena JSON sin comilla de cierre", start);
  };

  const parseValue = (depth = 0) => {
    if (depth > 256) return fail("Anidamiento JSON excesivo");
    skipWs();
    if (i >= len) return fail("Se esperaba un valor JSON antes del fin de archivo", Math.max(0, len - 1));
    const ch = text[i];

    if (ch === '"') return parseString();

    if (ch === "{") {
      i += 1;
      skipWs();
      if (i < len && text[i] === "}") {
        i += 1;
        return null;
      }
      while (i < len) {
        skipWs();
        if (text[i] !== '"') {
          if (text[i] === "}") return fail("Coma final no permitida antes de '}' en JSON");
          return fail("Las claves de un objeto JSON deben ir entre comillas dobles");
        }
        const keyErr = parseString();
        if (keyErr) return keyErr;
        skipWs();
        if (text[i] !== ":") {
          return fail("Se esperaba ':' después de la clave JSON");
        }
        i += 1;
        const valErr = parseValue(depth + 1);
        if (valErr) return valErr;
        skipWs();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === "}") {
          i += 1;
          return null;
        }
        return fail("Se esperaba ',' o '}' en objeto JSON");
      }
      return fail("Objeto JSON '{' sin cerrar");
    }

    if (ch === "[") {
      i += 1;
      skipWs();
      if (i < len && text[i] === "]") {
        i += 1;
        return null;
      }
      while (i < len) {
        skipWs();
        if (text[i] === "]") return fail("Coma final no permitida antes de ']' en JSON");
        const elemErr = parseValue(depth + 1);
        if (elemErr) return elemErr;
        skipWs();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === "]") {
          i += 1;
          return null;
        }
        return fail("Se esperaba ',' o ']' en arreglo JSON");
      }
      return fail("Arreglo JSON '[' sin cerrar");
    }

    if (ch === "t" && text.startsWith("true", i)) { i += 4; return null; }
    if (ch === "f" && text.startsWith("false", i)) { i += 5; return null; }
    if (ch === "n" && text.startsWith("null", i)) { i += 4; return null; }

    JSON_NUM_STICKY_RE.lastIndex = i;
    const numMatch = JSON_NUM_STICKY_RE.exec(text);
    if (numMatch) {
      i += numMatch[0].length;
      return null;
    }

    return fail(`Token JSON inesperado '${ch}'`);
  };

  const err = parseValue(0);
  if (err) return err;
  skipWs();
  if (i < len) {
    return fail(`Contenido inesperado después del JSON raíz ('${text[i]}')`);
  }
  return { line: 1, column: 1, message: "JSON inválido" };
}

/**
 * Valida un documento JSON sin dependencias externas.
 * @param {string} code
 */
export function lintJson(code) {
  const src = String(code ?? "");
  if (!src.trim()) return [];
  try {
    JSON.parse(src);
    return [];
  } catch (err) {
    const rawMsg = err?.message || "JSON inválido";
    const lineColMatch = /line\s+(\d+)\s+column\s+(\d+)/i.exec(rawMsg);
    if (lineColMatch) {
      return [{
        line: Number(lineColMatch[1]) || 1,
        column: Number(lineColMatch[2]) || 1,
        severity: "error",
        message: `[JSON] ${rawMsg}`
      }];
    }
    const posMatch = /at position\s+(\d+)/i.exec(rawMsg);
    if (posMatch) {
      const loc = indexToLineCol(src, Number(posMatch[1]));
      return [{
        line: loc.line,
        column: loc.column,
        severity: "error",
        message: `[JSON] ${rawMsg}`
      }];
    }
    const located = locateJsonSyntaxFallback(src);
    return [{
      line: located.line,
      column: located.column,
      severity: "error",
      message: `[JSON] ${located.message}`
    }];
  }
}

/**
 * Valida estructura básica HTML (etiquetas sin cerrar, cierres huérfanos, comentarios abiertos, IDs duplicados
 * y, cuando se entrega `projectPaths`, rutas locales rotas de imágenes/recursos sin peticiones de red).
 * @param {string} code
 * @param {{ filePath?: string, projectPaths?: Iterable<string> | null }} [options]
 */
export function lintHtml(code, { filePath = "", projectPaths = null } = {}) {
  const src = String(code ?? "");
  if (!src.trim()) return [];

  const issues = [];
  const stack = [];
  const seenIds = new Set();
  const pathIndex = buildProjectPathIndex(projectPaths);
  const len = src.length;
  let i = 0;

  const pushIssue = (index, severity, message) => {
    if (issues.length >= MAX_LIVE_DIAGNOSTICS) return;
    const { line, column } = indexToLineCol(src, index);
    issues.push({ line, column, severity, message });
  };

  while (i < len && issues.length < MAX_LIVE_DIAGNOSTICS) {
    const lt = src.indexOf("<", i);
    if (lt === -1) break;

    // Comentario HTML
    if (src.startsWith("<!--", lt)) {
      const endComment = src.indexOf("-->", lt + 4);
      if (endComment === -1) {
        pushIssue(lt, "error", "[HTML] Comentario '<!--' sin cerrar con '-->'.");
        break;
      }
      i = endComment + 3;
      continue;
    }

    // Declaración <!DOCTYPE ...> o CDATA
    if (src.startsWith("<!", lt) || src.startsWith("<?", lt)) {
      const gt = src.indexOf(">", lt + 2);
      if (gt === -1) {
        pushIssue(lt, "error", "[HTML] Declaración '<' sin cerrar con '>'.");
        break;
      }
      i = gt + 1;
      continue;
    }

    // Escanear hasta '>' respetando comillas de atributos
    let cursor = lt + 1;
    let quote = "";
    while (cursor < len) {
      const ch = src[cursor];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      } else if (ch === "<") {
        // Nuevo '<' antes de cerrar etiqueta actual
        break;
      }
      cursor += 1;
    }

    if (cursor >= len || src[cursor] !== ">") {
      pushIssue(lt, "error", "[HTML] Etiqueta abierta '<' sin carácter de cierre '>'.");
      if (cursor >= len) break;
      i = Math.max(lt + 1, cursor);
      continue;
    }

    const rawTag = src.slice(lt + 1, cursor).trim();
    i = cursor + 1;
    if (!rawTag) continue;

    if (rawTag.startsWith("/")) {
      const closeName = rawTag.slice(1).trim().split(/\s+/)[0].toLowerCase();
      if (!closeName || HTML_VOID_TAGS.has(closeName)) continue;

      let foundAt = -1;
      for (let s = stack.length - 1; s >= 0; s -= 1) {
        if (stack[s].name === closeName) {
          foundAt = s;
          break;
        }
      }
      if (foundAt === -1) {
        pushIssue(lt, "error", `[HTML] Etiqueta de cierre inesperada </${closeName}> sin apertura.`);
      } else {
        while (stack.length - 1 > foundAt) {
          const unclosed = stack.pop();
          pushIssue(unclosed.index, "error", `[HTML] La etiqueta <${unclosed.name}> quedó abierta antes de </${closeName}>.`);
        }
        stack.pop();
      }
      continue;
    }

    const selfClosing = rawTag.endsWith("/");
    const nameMatch = HTML_TAG_NAME_RE.exec(rawTag);
    if (!nameMatch) continue;
    const tagName = nameMatch[1].toLowerCase();

    // Extraer atributos una sola vez: IDs duplicados y rutas de imágenes/assets locales
    const attrs = extractHtmlTagAttributes(rawTag, nameMatch[0].length);
    let inputType = "";
    if (pathIndex && tagName === "input") {
      const typeAttr = attrs.find((a) => a.name === "type");
      inputType = (typeAttr?.value || "").trim().toLowerCase();
    }

    for (const attr of attrs) {
      if (attr.name === "id" && attr.value) {
        if (seenIds.has(attr.value)) {
          pushIssue(lt, "warning", `[HTML warning] Atributo id="${attr.value}" duplicado en el documento.`);
        } else {
          seenIds.add(attr.value);
        }
        continue;
      }
      if (!pathIndex || !attr.value) continue;

      const attrPos = lt + 1 + attr.offset;
      if (
        (tagName === "img" && attr.name === "src") ||
        (tagName === "source" && attr.name === "src") ||
        (tagName === "video" && attr.name === "poster") ||
        (tagName === "input" && inputType === "image" && attr.name === "src") ||
        (tagName === "image" && (attr.name === "href" || attr.name === "xlink:href"))
      ) {
        checkLocalAssetReference(attr.value, attrPos, filePath, pathIndex, "HTML", pushIssue);
      } else if ((tagName === "img" || tagName === "source") && attr.name === "srcset") {
        for (const url of parseSrcsetUrls(attr.value)) {
          checkLocalAssetReference(url, attrPos, filePath, pathIndex, "HTML", pushIssue);
        }
      } else if (attr.name === "style" && /url\s*\(/i.test(attr.value)) {
        scanCssUrlsForBrokenAssets(attr.value, attrPos, filePath, pathIndex, "HTML", pushIssue);
      }
    }

    // Saltar contenido crudo de <script> y <style> para evitar falsos positivos en JS/CSS embebido
    if ((tagName === "script" || tagName === "style") && !selfClosing) {
      const closeRe = HTML_CLOSE_TAG_RE[tagName];
      closeRe.lastIndex = i;
      const closeHit = closeRe.exec(src);
      if (!closeHit) {
        pushIssue(lt, "error", `[HTML] Etiqueta <${tagName}> sin cierre </${tagName}>.`);
        break;
      }
      if (tagName === "style" && pathIndex) {
        const cssBody = src.slice(i, closeHit.index);
        scanCssUrlsForBrokenAssets(cssBody, i, filePath, pathIndex, "HTML", pushIssue);
      }
      i = closeHit.index + closeHit[0].length;
      continue;
    }

    if (!selfClosing && !HTML_VOID_TAGS.has(tagName)) {
      stack.push({ name: tagName, index: lt });
    }
  }

  for (const unclosed of stack) {
    pushIssue(unclosed.index, "error", `[HTML] Etiqueta <${unclosed.name}> sin cerrar.`);
  }

  return issues;
}

/**
 * Respaldo offline sin CDN para detectar cadenas, comentarios y delimitadores sin cerrar en JS.
 */
function fallbackLintJsDelimiters(code) {
  const stack = [];
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const closeToOpen = { ")": "(", "]": "[", "}": "{" };
  const len = code.length;
  let i = 0;
  let expectRegex = true;

  const scanTemplateFrom = (contentStart, openTickIndex) => {
    i = contentStart;
    while (i < len) {
      if (code[i] === "\\") {
        i += 2;
        continue;
      }
      if (code[i] === "`") {
        i += 1;
        expectRegex = false;
        return null;
      }
      if (code[i] === "$" && code[i + 1] === "{") {
        stack.push({ ch: "{", index: i + 1, isTemplateExpr: true, templateOpenIndex: openTickIndex });
        i += 2;
        expectRegex = true;
        return "expr";
      }
      i += 1;
    }
    const loc = indexToLineCol(code, openTickIndex);
    return [{ line: loc.line, column: loc.column, severity: "error", message: "[JS] Literal ` sin cerrar." }];
  };

  while (i < len) {
    const ch = code[i];
    const next = code[i + 1];

    if (ch <= " ") {
      i += 1;
      continue;
    }

    if (ch === "/" && next === "/") {
      const nl = code.indexOf("\n", i + 2);
      i = nl === -1 ? len : nl + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = code.indexOf("*/", i + 2);
      if (end === -1) {
        const loc = indexToLineCol(code, i);
        return [{ line: loc.line, column: loc.column, severity: "error", message: "[JS] Comentario '/*' sin cerrar." }];
      }
      i = end + 2;
      continue;
    }
    if (ch === "/" && expectRegex) {
      const rStart = i;
      i += 1;
      let inClass = false;
      let rClosed = false;
      while (i < len) {
        const rc = code[i];
        if (rc === "\\") {
          i += 2;
          continue;
        }
        if (rc === "\n" || rc === "\r") break;
        if (rc === "[") {
          inClass = true;
        } else if (rc === "]" && inClass) {
          inClass = false;
        } else if (rc === "/" && !inClass) {
          rClosed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (rClosed) {
        while (i < len && /[a-zA-Z]/.test(code[i])) i += 1;
        expectRegex = false;
        continue;
      }
      i = rStart + 1;
      expectRegex = true;
      continue;
    }

    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      let closed = false;
      i += 1;
      while (i < len) {
        if (code[i] === "\\") {
          i += 2;
          continue;
        }
        if (code[i] === "\n" || code[i] === "\r") {
          const loc = indexToLineCol(code, start);
          return [{ line: loc.line, column: loc.column, severity: "error", message: `[JS] Cadena ${quote}...${quote} sin cerrar.` }];
        }
        if (code[i] === quote) {
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) {
        const loc = indexToLineCol(code, start);
        return [{ line: loc.line, column: loc.column, severity: "error", message: `[JS] Literal ${quote} sin cerrar.` }];
      }
      expectRegex = false;
      continue;
    }

    if (ch === "`") {
      const tplRes = scanTemplateFrom(i + 1, i);
      if (Array.isArray(tplRes)) return tplRes;
      continue;
    }

    if (pairs[ch]) {
      stack.push({ ch, index: i });
      expectRegex = true;
      i += 1;
      continue;
    }

    if (closeToOpen[ch]) {
      if (stack.length === 0 || stack[stack.length - 1].ch !== closeToOpen[ch]) {
        const loc = indexToLineCol(code, i);
        return [{ line: loc.line, column: loc.column, severity: "error", message: `[JS] Delimitador inesperado '${ch}'.` }];
      }
      const popped = stack.pop();
      if (popped.isTemplateExpr) {
        const tplRes = scanTemplateFrom(i + 1, popped.templateOpenIndex);
        if (Array.isArray(tplRes)) return tplRes;
        continue;
      }
      expectRegex = ch === "}";
      i += 1;
      continue;
    }

    if ((ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$") {
      const idStart = i;
      i += 1;
      while (i < len) {
        const c = code[i];
        if ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === "$") {
          i += 1;
        } else {
          break;
        }
      }
      expectRegex = JS_REGEX_PREFIX_KEYWORDS.has(code.slice(idStart, i));
      continue;
    }

    if (ch >= "0" && ch <= "9") {
      while (i < len && ((code[i] >= "0" && code[i] <= "9") || code[i] === "." || code[i] === "_" || code[i] === "x" || code[i] === "X")) {
        i += 1;
      }
      expectRegex = false;
      continue;
    }

    expectRegex = true;
    i += 1;
  }

  if (stack.length > 0) {
    const top = stack[stack.length - 1];
    if (top.isTemplateExpr) {
      const loc = indexToLineCol(code, top.templateOpenIndex);
      return [{ line: loc.line, column: loc.column, severity: "error", message: "[JS] Literal ` sin cerrar." }];
    }
    const loc = indexToLineCol(code, top.index);
    return [{ line: loc.line, column: loc.column, severity: "error", message: `[JS] Falta cerrar '${pairs[top.ch]}' abierto aquí.` }];
  }
  return [];
}

/**
 * Valida sintaxis JavaScript usando Acorn (cargado lazy desde esm.sh) con fallback léxico offline.
 * @param {string} code
 * @param {string} [ext="js"]
 * @param {{ parseFn?: Function }} [options]
 */
export async function lintJavaScript(code, ext = "js", { parseFn = null } = {}) {
  const src = String(code ?? "");
  if (!src.trim()) return [];

  const acornParse = typeof parseFn === "function" ? parseFn : await getLazyAcornParse();
  if (!acornParse) {
    return fallbackLintJsDelimiters(src);
  }

  const sourceType = ext === "cjs" ? "script" : "module";
  try {
    acornParse(src, {
      ecmaVersion: "latest",
      sourceType,
      allowHashBang: true,
      locations: true
    });
    return [];
  } catch (err) {
    // Si falló con script estricto dentro de .js sin import/export por `with` o similar, no ocultar error real
    const loc = err?.loc || (typeof err?.pos === "number" ? indexToLineCol(src, err.pos) : { line: 1, column: 1 });
    const cleanMsg = String(err?.message || "Error de sintaxis JavaScript")
      .replace(/\s*\(\d+:\d+\)\s*$/, "")
      .trim();
    return [{
      line: Number(loc.line) || 1,
      column: Number(loc.column ?? 0) + (err?.loc ? 1 : 0),
      severity: "error",
      message: `[JS] ${cleanMsg}`
    }];
  }
}

/**
 * Valida estructura básica CSS (comentarios/cadenas sin cerrar, llaves/paréntesis/corchetes
 * desbalanceados, declaraciones malformadas, bloques vacíos y rutas `url(...)` locales rotas) sin dependencias externas.
 * @param {string} code
 * @param {{ filePath?: string, projectPaths?: Iterable<string> | null }} [options]
 * @returns {Array<{ line: number, column: number, severity: "error" | "warning", message: string }>}
 */
export function lintCss(code, { filePath = "", projectPaths = null } = {}) {
  const src = String(code ?? "");
  if (!src.trim()) return [];

  const issues = [];
  const stack = [];
  const pairs = { "{": "}", "(": ")", "[": "]" };
  const closeToOpen = { "}": "{", ")": "(", "]": "[" };
  const pathIndex = buildProjectPathIndex(projectPaths);
  const len = src.length;
  let i = 0;

  // Seguimiento de contenido de declaración dentro de bloques `{ ... }`
  let declStartIdx = -1;
  let declText = "";
  let inBlockHasContent = false;
  const blockStack = []; // { openIdx, hasContent, isAtRule }
  let seenAtSinceBoundary = false;

  const pushIssue = (index, severity, message) => {
    if (issues.length >= MAX_LIVE_DIAGNOSTICS) return;
    const { line, column } = indexToLineCol(src, index);
    issues.push({ line, column, severity, message });
  };

  const checkDeclaration = (rawText, startIndex) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    if (trimmed.startsWith("@")) return;
    const topBlock = blockStack.length > 0 ? blockStack[blockStack.length - 1] : null;
    if (!topBlock || topBlock.isAtRule) return;
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx === -1) {
      pushIssue(startIndex, "error", `[CSS] Declaración sin ':' ("${trimmed.slice(0, 40)}").`);
      return;
    }
    const prop = trimmed.slice(0, colonIdx).trim();
    const val = trimmed.slice(colonIdx + 1).trim();
    if (!prop) {
      pushIssue(startIndex, "error", "[CSS] Falta el nombre de la propiedad antes de ':'.");
    } else if (!val) {
      pushIssue(startIndex, "error", `[CSS] Falta el valor para la propiedad "${prop}".`);
    }
  };

  const resetDecl = () => {
    declStartIdx = -1;
    declText = "";
  };

  while (i < len && issues.length < MAX_LIVE_DIAGNOSTICS) {
    const ch = src[i];
    const next = src[i + 1];

    // Comentario /* ... */
    if (ch === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) {
        pushIssue(i, "error", "[CSS] Comentario '/*' sin cerrar con '*/'.");
        return issues;
      }
      i = end + 2;
      continue;
    }

    // Cadena '...' o "..."
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      let closed = false;
      if (declStartIdx === -1 && blockStack.length > 0) declStartIdx = i;
      i += 1;
      while (i < len) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === "\n" || src[i] === "\r") {
          pushIssue(start, "error", `[CSS] Cadena ${quote}...${quote} sin cerrar antes del fin de línea.`);
          closed = true;
          break;
        }
        if (src[i] === quote) {
          closed = true;
          i += 1;
          break;
        }
        i += 1;
      }
      if (!closed) {
        pushIssue(start, "error", `[CSS] Cadena ${quote}...${quote} sin cerrar.`);
        return issues;
      }
      if (blockStack.length > 0 && stack.every((s) => s.ch === "{")) {
        declText += src.slice(start, i);
        inBlockHasContent = true;
      }
      continue;
    }

    if (ch === "@" && stack.every((s) => s.ch === "{")) {
      seenAtSinceBoundary = true;
    }

    if (ch === "{") {
      if (blockStack.length > 0) {
        blockStack[blockStack.length - 1].hasContent = true;
      }
      stack.push({ ch: "{", index: i });
      blockStack.push({ openIdx: i, hasContent: false, isAtRule: seenAtSinceBoundary });
      seenAtSinceBoundary = false;
      inBlockHasContent = false;
      resetDecl();
      i += 1;
      continue;
    }

    if (ch === "}") {
      if (stack.length === 0 || stack[stack.length - 1].ch !== "{") {
        pushIssue(i, "error", "[CSS] Llave de cierre '}' inesperada sin apertura.");
        i += 1;
        continue;
      }
      checkDeclaration(declText, declStartIdx === -1 ? i : declStartIdx);
      resetDecl();
      stack.pop();
      const closedBlock = blockStack.pop();
      if (closedBlock && !closedBlock.hasContent && !inBlockHasContent && !closedBlock.isAtRule) {
        pushIssue(closedBlock.openIdx, "warning", "[CSS warning] Regla CSS vacía sin declaraciones.");
      }
      inBlockHasContent = blockStack.length > 0 ? blockStack[blockStack.length - 1].hasContent : false;
      seenAtSinceBoundary = false;
      i += 1;
      continue;
    }

    if (ch === "(" || ch === "[") {
      stack.push({ ch, index: i });
      if (blockStack.length > 0 && stack.filter((s) => s.ch !== "{").length === 1) {
        if (declStartIdx === -1) declStartIdx = i;
        declText += ch;
        inBlockHasContent = true;
      }
      i += 1;
      continue;
    }

    if (ch === ")" || ch === "]") {
      if (stack.length === 0 || stack[stack.length - 1].ch !== closeToOpen[ch]) {
        pushIssue(i, "error", `[CSS] Delimitador inesperado '${ch}' sin apertura.`);
      } else {
        stack.pop();
        if (blockStack.length > 0 && stack.every((s) => s.ch === "{")) {
          declText += ch;
        }
      }
      i += 1;
      continue;
    }

    if (ch === ";" && stack.every((s) => s.ch === "{")) {
      if (blockStack.length > 0) {
        checkDeclaration(declText, declStartIdx === -1 ? i : declStartIdx);
        if (declText.trim()) {
          blockStack[blockStack.length - 1].hasContent = true;
          inBlockHasContent = true;
        }
      }
      seenAtSinceBoundary = false;
      resetDecl();
      i += 1;
      continue;
    }

    if (blockStack.length > 0 && stack.every((s) => s.ch === "{")) {
      if (ch > " ") {
        if (declStartIdx === -1) declStartIdx = i;
        blockStack[blockStack.length - 1].hasContent = true;
        inBlockHasContent = true;
      }
      if (declStartIdx !== -1) {
        declText += ch;
      }
    }

    i += 1;
  }

  for (let s = stack.length - 1; s >= 0; s -= 1) {
    const unclosed = stack[s];
    pushIssue(unclosed.index, "error", `[CSS] Falta cerrar '${pairs[unclosed.ch]}' abierto aquí.`);
  }

  if (pathIndex && issues.length < MAX_LIVE_DIAGNOSTICS) {
    scanCssUrlsForBrokenAssets(src, 0, filePath, pathIndex, "CSS", pushIssue);
  }

  return issues;
}

/**
 * Valida sintaxis TypeScript / TSX 100% offline transpilando tipos/JSX con `tsTranspiler.js`
 * y verificando el JavaScript resultante con Acorn (o respaldo léxico offline).
 * @param {string} code
 * @param {"ts" | "tsx"} [ext="ts"]
 * @param {{ parseFn?: Function }} [options]
 */
export async function lintTypeScript(code, ext = "ts", { parseFn = null } = {}) {
  const src = String(code ?? "");
  if (!src.trim()) return [];
  const isJsx = ext === "tsx" || ext === "jsx";
  const tag = ext === "jsx" ? "[JSX]" : ext === "tsx" ? "[TSX]" : "[TS]";
  const maxLines = src.split("\n").length;

  let transpiledCode;
  try {
    const res = transpileTypeScriptAndJsx(src, {
      jsx: isJsx,
      fileName: `document.${ext || "ts"}`
    });
    transpiledCode = res.code;
    if (res.usedJsx) {
      if (transpiledCode.endsWith(`\n${JSX_RUNTIME_HELPER}`)) {
        transpiledCode = transpiledCode.slice(0, -(JSX_RUNTIME_HELPER.length + 1));
      } else if (transpiledCode.endsWith(JSX_RUNTIME_HELPER)) {
        transpiledCode = transpiledCode.slice(0, -JSX_RUNTIME_HELPER.length);
      } else if (transpiledCode.startsWith(JSX_RUNTIME_HELPER)) {
        transpiledCode = transpiledCode.slice(JSX_RUNTIME_HELPER.length);
      }
    }
  } catch (err) {
    const rawLine = err?.line ?? err?.loc?.line;
    const rawColumn =
      err?.column ?? (typeof err?.loc?.column === "number" ? err.loc.column + 1 : undefined);
    const line = Math.min(maxLines, Math.max(1, Number(rawLine) || 1));
    const column = Math.max(1, Number(rawColumn) || 1);
    return [{
      line,
      column,
      severity: "error",
      message: `${tag} ${String(err?.message || "Error de sintaxis TypeScript/JSX")}`
    }];
  }

  const jsIssues = await lintJavaScript(transpiledCode, "js", { parseFn });
  return jsIssues.map((issue) => ({
    line: Math.min(maxLines, Math.max(1, Number(issue.line) || 1)),
    column: Math.max(1, Number(issue.column) || 1),
    severity: issue.severity || "error",
    message: String(issue.message || "Error de sintaxis").replace(/^\[JS\]\s*/i, `${tag} `)
  }));
}

/**
 * Escáner léxico/estructural 100% offline para lenguajes compilados/script/consulta/markup
 * (C, C++, Rust, Go, Java, C#, Python, SQL, Markdown): detecta cadenas/comentarios sin cerrar,
 * delimitadores desbalanceados (`()`, `[]`, `{}`), bloques de código Markdown sin cerrar y mezcla
 * de tabs/espacios en Python.
 */
function lintGenericDelimiters(code, ext) {
  const src = String(code ?? "").replace(/\r\n?/g, "\n");
  if (!src.trim()) return [];
  const issues = [];
  const push = (line, column, severity, message) => {
    if (issues.length >= MAX_LIVE_DIAGNOSTICS) return;
    issues.push({ line: Math.max(1, line), column: Math.max(1, column), severity, message });
  };

  if (ext === "md" || ext === "markdown") {
    const lines = src.split("\n");
    let openFence = null;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!openFence) {
          openFence = { char: marker[0], len: marker.length, line: i + 1 };
        } else if (marker[0] === openFence.char && marker.length >= openFence.len && line.trim().length === marker.length) {
          openFence = null;
        }
        continue;
      }
      if (!openFence && /\[[^\]\n]+\]\([^)\n]*$/.test(line)) {
        const col = line.lastIndexOf("](") + 2;
        push(i + 1, col, "warning", "[Markdown] Enlace con paréntesis sin cerrar.");
      }
    }
    if (openFence) {
      push(openFence.line, 1, "error", `[Markdown] Bloque de código (${openFence.char.repeat(3)}) sin cerrar.`);
    }
    return issues;
  }

  const labelByExt = {
    c: "C",
    h: "C",
    cpp: "C++",
    cxx: "C++",
    cc: "C++",
    hpp: "C++",
    hxx: "C++",
    hh: "C++",
    rs: "Rust",
    go: "Go",
    java: "Java",
    cs: "C#",
    py: "Python",
    pyw: "Python",
    sql: "SQL"
  };
  const tag = `[${labelByExt[ext] || ext.toUpperCase()}]`;
  const isPython = ext === "py" || ext === "pyw";
  const isSql = ext === "sql";
  const isRust = ext === "rs";
  const isGo = ext === "go";
  const isJavaOrCSharp = ext === "java" || ext === "cs";
  const isCpp = ext === "cpp" || ext === "cxx" || ext === "cc" || ext === "hpp" || ext === "hxx" || ext === "hh";
  const checkCurly = !isSql;
  const checkBracket = !isSql;

  if (isPython) {
    let sawTabs = false;
    let sawSpaces = false;
    let firstMixedLine = 0;
    const pyLines = src.split("\n");
    for (let l = 0; l < pyLines.length; l += 1) {
      const m = pyLines[l].match(/^([ \t]+)\S/);
      if (!m) continue;
      const ws = m[1];
      if (ws.includes("\t") && ws.includes(" ") && !firstMixedLine) {
        firstMixedLine = l + 1;
      }
      if (ws.includes("\t")) sawTabs = true;
      if (ws.includes(" ")) sawSpaces = true;
    }
    if (firstMixedLine) {
      push(firstMixedLine, 1, "warning", `${tag} Mezcla de tabuladores y espacios en la misma línea de indentación.`);
    } else if (sawTabs && sawSpaces) {
      push(1, 1, "warning", `${tag} El archivo mezcla indentación con tabuladores y espacios.`);
    }
  }

  const stack = [];
  const matchClose = { ")": "(", "]": "[", "}": "{" };
  const expectedClose = { "(": ")", "[": "]", "{": "}" };
  const len = src.length;
  let i = 0;
  let line = 1;
  let col = 1;
  let lineStart = true;

  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k += 1) {
      if (src.charCodeAt(i) === 10) {
        line += 1;
        col = 1;
        lineStart = true;
      } else {
        col += 1;
        if (src[i] !== " " && src[i] !== "\t") lineStart = false;
      }
      i += 1;
    }
  };

  while (i < len) {
    const ch = src[i];
    const next = src[i + 1] || "";

    if (isSql) {
      if (ch === "-" && next === "-") {
        while (i < len && src[i] !== "\n") advance(1);
        continue;
      }
      if (ch === "/" && next === "*") {
        const startLine = line;
        const startCol = col;
        advance(2);
        let closed = false;
        while (i < len) {
          if (src[i] === "*" && src[i + 1] === "/") {
            advance(2);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Comentario de bloque /* ... */ sin cerrar.`);
        continue;
      }
      if (ch === "'" || ch === '"' || ch === "`") {
        const q = ch;
        const startLine = line;
        const startCol = col;
        advance(1);
        let closed = false;
        while (i < len) {
          if (src[i] === q) {
            if (src[i + 1] === q) {
              advance(2);
              continue;
            }
            advance(1);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Literal ${q}...${q} sin cerrar.`);
        continue;
      }
    } else if (isPython) {
      if (ch === "#") {
        while (i < len && src[i] !== "\n") advance(1);
        continue;
      }
      if ((ch === '"' || ch === "'") && src[i + 1] === ch && src[i + 2] === ch) {
        const triple = ch.repeat(3);
        const startLine = line;
        const startCol = col;
        advance(3);
        let closed = false;
        while (i < len) {
          if (src[i] === "\\") {
            advance(2);
            continue;
          }
          if (src.startsWith(triple, i)) {
            advance(3);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Cadena multilínea ${triple} sin cerrar.`);
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        const startLine = line;
        const startCol = col;
        advance(1);
        let closed = false;
        while (i < len && src[i] !== "\n") {
          if (src[i] === "\\") {
            advance(2);
            continue;
          }
          if (src[i] === q) {
            advance(1);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Cadena ${q}...${q} sin cerrar.`);
        continue;
      }
    } else {
      // C / C++ / Rust / Go / Java / C#
      if (lineStart && (ext === "c" || ext === "h" || isCpp) && ch === "#") {
        while (i < len) {
          if (src[i] === "\\" && src[i + 1] === "\n") {
            advance(2);
            continue;
          }
          if (src[i] === "\n") {
            advance(1);
            break;
          }
          advance(1);
        }
        continue;
      }
      if (ch === "/" && next === "/") {
        while (i < len && src[i] !== "\n") advance(1);
        continue;
      }
      if (ch === "/" && next === "*") {
        const startLine = line;
        const startCol = col;
        advance(2);
        let closed = false;
        while (i < len) {
          if (src[i] === "*" && src[i + 1] === "/") {
            advance(2);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Comentario de bloque /* ... */ sin cerrar.`);
        continue;
      }
      if (isCpp && ch === "R" && next === '"') {
        const openParen = src.indexOf("(", i + 2);
        if (openParen !== -1) {
          const delim = src.slice(i + 2, openParen);
          if (delim.length <= 16 && !/[\s()\\]/.test(delim)) {
            const closeSeq = `)${delim}"`;
            const closeIdx = src.indexOf(closeSeq, openParen + 1);
            if (closeIdx === -1) {
              push(line, col, "error", `${tag} Raw string R"${delim}(...)${delim}" sin cerrar.`);
              break;
            }
            advance((closeIdx + closeSeq.length) - i);
            continue;
          }
        }
      }
      if (ext === "cs" && ch === "@" && (next === '"' || (next === "$" && src[i + 2] === '"'))) {
        const startLine = line;
        const startCol = col;
        advance(next === "$" ? 3 : 2);
        let closed = false;
        while (i < len) {
          if (src[i] === '"') {
            if (src[i + 1] === '"') {
              advance(2);
              continue;
            }
            advance(1);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Cadena verbatim @"..." sin cerrar.`);
        continue;
      }
      if (isJavaOrCSharp && ch === '"' && src[i + 1] === '"' && src[i + 2] === '"') {
        const startLine = line;
        const startCol = col;
        advance(3);
        let closed = false;
        while (i < len) {
          if (src.startsWith('"""', i)) {
            advance(3);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Bloque de texto """ sin cerrar.`);
        continue;
      }
      if (isGo && ch === "`") {
        const startLine = line;
        const startCol = col;
        advance(1);
        let closed = false;
        while (i < len) {
          if (src[i] === "`") {
            advance(1);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Cadena raw con backtick sin cerrar.`);
        continue;
      }
      if (isRust && ch === "r" && (next === '"' || next === "#")) {
        let hashes = 0;
        let k = i + 1;
        while (src[k] === "#") {
          hashes += 1;
          k += 1;
        }
        if (src[k] === '"') {
          const closeSeq = `"${"#".repeat(hashes)}`;
          const closeIdx = src.indexOf(closeSeq, k + 1);
          if (closeIdx === -1) {
            push(line, col, "error", `${tag} Raw string r${"#".repeat(hashes)}"..." sin cerrar.`);
            break;
          }
          advance((closeIdx + closeSeq.length) - i);
          continue;
        }
      }
      if (isRust && ch === "'") {
        // Evitar falsos positivos con lifetimes de Rust ('a, 'static)
        if (/^'[A-Za-z_][A-Za-z0-9_]*(?!')/.test(src.slice(i, i + 32)) && src[i + 2] !== "'") {
          advance(1);
          continue;
        }
      }
      if (isCpp && /[0-9]/.test(ch)) {
        advance(1);
        while (i < len) {
          if (/[A-Za-z0-9_.]/.test(src[i])) {
            advance(1);
            continue;
          }
          if (src[i] === "'" && i + 1 < len && /[0-9A-Za-z_]/.test(src[i + 1])) {
            advance(2);
            continue;
          }
          break;
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        const q = ch;
        const startLine = line;
        const startCol = col;
        advance(1);
        let closed = false;
        while (i < len && src[i] !== "\n") {
          if (src[i] === "\\") {
            advance(2);
            continue;
          }
          if (src[i] === q) {
            advance(1);
            closed = true;
            break;
          }
          advance(1);
        }
        if (!closed) push(startLine, startCol, "error", `${tag} Literal ${q}...${q} sin cerrar.`);
        continue;
      }
    }

    const isOpen = ch === "(" || (checkBracket && ch === "[") || (checkCurly && ch === "{");
    const isClose = ch === ")" || (checkBracket && ch === "]") || (checkCurly && ch === "}");
    if (isOpen) {
      stack.push({ ch, line, col });
    } else if (isClose) {
      const expected = matchClose[ch];
      const top = stack[stack.length - 1];
      if (!top) {
        push(line, col, "error", `${tag} Delimitador '${ch}' inesperado sin apertura.`);
      } else if (top.ch !== expected) {
        push(line, col, "error", `${tag} Se encontró '${ch}' pero se esperaba '${expectedClose[top.ch]}' (abierto en línea ${top.line}).`);
        stack.pop();
      } else {
        stack.pop();
      }
    }

    advance(1);
  }

  for (let s = stack.length - 1; s >= 0 && issues.length < MAX_LIVE_DIAGNOSTICS; s -= 1) {
    const unclosed = stack[s];
    push(unclosed.line, unclosed.col, "error", `${tag} Delimitador '${unclosed.ch}' sin cerrar.`);
  }

  return issues;
}

/**
 * Ejecuta diagnóstico en vivo sobre el archivo indicado si su extensión está soportada.
 * @param {string} filePath
 * @param {string} content
 * @param {{ parseJsFn?: Function, projectPaths?: Iterable<string> | null }} [options]
 * @returns {Promise<Array<{ line: number, column: number, severity: "error" | "warning", message: string }>>}
 */
export async function lintDocument(filePath, content, { parseJsFn = null, projectPaths = null } = {}) {
  const ext = getPathExtension(filePath);
  if (!LIVE_LINT_EXTENSIONS.has(ext)) return [];

  if (ext === "json") {
    return lintJson(content);
  }
  if (ext === "html" || ext === "htm") {
    return lintHtml(content, { filePath, projectPaths });
  }
  if (ext === "css") {
    return lintCss(content, { filePath, projectPaths });
  }
  if (ext === "ts" || ext === "tsx" || ext === "mts" || ext === "cts" || ext === "jsx") {
    return lintTypeScript(content, ext, { parseFn: parseJsFn });
  }
  if (ext === "js" || ext === "mjs" || ext === "cjs") {
    return lintJavaScript(content, ext, { parseFn: parseJsFn });
  }
  return lintGenericDelimiters(content, ext);
}
