/**
 * Resolución de assets HTML/CSS/media/JSON del proyecto y puente runtime de assets dinámicos.
 */

import { normalizePath } from "../../storage/workspaceDb.js";
import { getImageMimeType, IMAGE_EXTENSIONS } from "../../storage/fileImport.js";
import { isTouchOrMobileDevice } from "../../utils/dom.js";
import {
  MAX_PREVIEW_ASSET_BYTES,
  MAX_TOTAL_INLINED_CSS,
  getFileExtension,
  getParentFolder,
  isIgnoredPreviewPath,
  resolveRelativePath,
  buildSafeImageDataUrl,
  escapeCloseScript,
  escapeJsonForInlineScript,
  decodeHtmlEntities,
  normalizeNfc,
  scanHtmlCommentEnd
} from "../previewUtils.js";

export { IMAGE_EXTENSIONS, escapeCloseScript };

export const escapeCloseStyle = (css) => css.replace(/<\/style(?=[\s>/]|$)/gi, "<\\/style");

/**
 * Filtra únicamente los archivos que pertenecen a la misma carpeta base (y subcarpetas relativas de ese conjunto),
 * omitiendo carpetas masivas (node_modules, dist, etc.) y archivos sin contenido descargado (lazy).
 */
export function filterFolderScopeFiles(allFiles, baseFolder) {
  if (!Array.isArray(allFiles)) return [];
  const cleanBase = baseFolder ? normalizePath(baseFolder) : "";
  const prefix = cleanBase ? `${cleanBase}/` : "";

  return allFiles.filter((f) => {
    if (!f || !f.path) return false;
    const clean = normalizePath(f.path);
    if (isIgnoredPreviewPath(clean)) return false;
    if (f.contentLoaded === false) return false;
    if (f.content === null || f.content === undefined) return false;
    if (prefix && !clean.startsWith(prefix)) return false;

    return true;
  });
}

/**
 * Construye un mapa de todos los archivos del espacio de trabajo disponibles para la vista previa,
 * indexados por su ruta normalizada y excluyendo directorios pesados.
 */
export function buildWorkspaceAssetMap(allFiles) {
  const map = new Map();
  const shortNameEntries = [];
  const shortNameCounts = new Map();

  for (const f of allFiles || []) {
    if (!f || !f.path) continue;
    const clean = normalizePath(f.path);
    if (!isIgnoredPreviewPath(clean)) {
      map.set(clean, f);
      const baseName = f.shortName || clean.split("/").pop();
      if (baseName) {
        shortNameCounts.set(baseName, (shortNameCounts.get(baseName) || 0) + 1);
        shortNameEntries.push([baseName, f]);
      }
    }
  }

  // Registrar atajos `shortName` solo si no colisionan ni ocultan rutas exactas
  for (const [baseName, file] of shortNameEntries) {
    if (!map.has(baseName) && shortNameCounts.get(baseName) === 1) {
      map.set(baseName, file);
    }
  }

  return map;
}

function decodePreviewPathRef(rawRef) {
  const decodedEntities = decodeHtmlEntities(rawRef, 2);
  const stripped = String(decodedEntities || "")
    .trim()
    .split("?")[0]
    .split("#")[0]
    .replace(/\\/g, "/");
  if (!stripped || !stripped.includes("%")) {
    return stripped;
  }
  try {
    return decodeURIComponent(stripped).replace(/\\/g, "/");
  } catch {
    return stripped;
  }
}

export function normalizeProtocolRelativeUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (/^\/\/[^/\s]/.test(trimmed)) {
    return `https:${trimmed}`;
  }
  return null;
}

/**
 * Divide un atributo `srcset` de forma segura (respetando comas dentro de URIs `data:` y espacios en nombres)
 * devolviendo los URLs extraídos o reescribiéndolos mediante `transformUrl`.
 */
export function parseSrcsetAttribute(rawSrcset, transformUrl = null) {
  if (!rawSrcset || typeof rawSrcset !== "string") {
    return typeof transformUrl === "function" ? rawSrcset : [];
  }
  const parts = [];
  let cur = "";
  for (let i = 0; i < rawSrcset.length; i += 1) {
    const ch = rawSrcset[i];
    if (ch === ",") {
      const trimmed = cur.trim();
      if (/^data:[^\s,]*$/i.test(trimmed)) {
        cur += ch;
        continue;
      }
      parts.push(cur);
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur) parts.push(cur);

  if (typeof transformUrl !== "function") {
    const urls = [];
    for (const rawPart of parts) {
      const trimmed = rawPart.trim();
      if (!trimmed) continue;
      const descMatch = /^(.*?)(\s+\d+(?:\.\d+)?[wx])$/i.exec(trimmed);
      const urlPart = (descMatch ? descMatch[1] : trimmed).trim();
      if (urlPart) urls.push(urlPart);
    }
    return urls;
  }

  return parts
    .map((rawPart) => {
      const trimmed = rawPart.trim();
      if (!trimmed) return rawPart;
      const descMatch = /^(.*?)(\s+\d+(?:\.\d+)?[wx])$/i.exec(trimmed);
      const urlPart = (descMatch ? descMatch[1] : trimmed).trim();
      const descPart = descMatch ? descMatch[2] : "";
      const nextUrl = transformUrl(urlPart);
      if (!nextUrl) return rawPart;
      const leadWs = rawPart.slice(0, rawPart.length - rawPart.trimStart().length);
      return `${leadWs}${nextUrl}${descPart}`;
    })
    .join(",");
}

function scanHtmlOpenTags(src, onTag) {
  const input = String(src || "");
  const len = input.length;
  let i = 0;
  while (i < len) {
    const lt = input.indexOf("<", i);
    if (lt === -1) break;
    const nextCh = input[lt + 1] || "";
    if (!/[a-zA-Z]/.test(nextCh)) {
      i = lt + 1;
      continue;
    }
    let nameEnd = lt + 2;
    while (nameEnd < len && /[a-zA-Z0-9:-]/.test(input[nameEnd])) nameEnd += 1;
    const tagLower = input.slice(lt + 1, nameEnd).toLowerCase();
    let p = nameEnd;
    let quote = null;
    while (p < len) {
      const ch = input[p];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      p += 1;
    }
    if (p >= len) break;
    onTag(tagLower, input.slice(lt, p + 1));
    i = p + 1;
  }
}

export function readOpenTagAttr(tagSource, targetName, { emptyBoolean = false } = {}) {
  const wanted = String(targetName || "").toLowerCase();
  const len = tagSource.length;
  let i = 1;
  while (i < len && !/[\s/>]/.test(tagSource[i])) i += 1;
  while (i < len) {
    while (i < len && (tagSource[i] === "/" || /\s/.test(tagSource[i]))) i += 1;
    if (i >= len || tagSource[i] === ">") break;
    const nameStart = i;
    while (i < len && !/[\s=/>"']/.test(tagSource[i])) i += 1;
    const name = tagSource.slice(nameStart, i).toLowerCase();
    if (!name) {
      i += 1;
      continue;
    }
    while (i < len && /\s/.test(tagSource[i])) i += 1;
    let val = emptyBoolean ? "" : null;
    if (i < len && tagSource[i] === "=") {
      i += 1;
      while (i < len && /\s/.test(tagSource[i])) i += 1;
      if (i < len && (tagSource[i] === '"' || tagSource[i] === "'")) {
        const q = tagSource[i];
        i += 1;
        const valStart = i;
        while (i < len && tagSource[i] !== q) i += 1;
        val = tagSource.slice(valStart, i);
        if (i < len && tagSource[i] === q) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(tagSource[i])) {
          if (tagSource[i] === "/" && i + 1 < len && tagSource[i + 1] === ">") break;
          i += 1;
        }
        val = tagSource.slice(valStart, i);
      }
    }
    if (name === wanted) {
      return val;
    }
  }
  return null;
}

function stripHtmlCommentsSafe(rawHtml) {
  const input = String(rawHtml || "");
  const out = [];
  let i = 0;
  while (i < input.length) {
    const start = input.indexOf("<!--", i);
    if (start === -1) {
      out.push(input.slice(i));
      break;
    }
    if (start > i) out.push(input.slice(i, start));
    i = scanHtmlCommentEnd(input, start);
  }
  return out.join("");
}

/**
 * Extrae todas las rutas relativas de hojas CSS, scripts JS, imágenes y recursos referenciados por el HTML.
 */
export function extractReferencedAssetPaths(entryPath, rawHtml, options = {}) {
  if (!rawHtml || typeof rawHtml !== "string") return [];
  const origDir = getParentFolder(entryPath);
  let dir = origDir;
  const htmlWithoutComments = stripHtmlCommentsSafe(rawHtml);
  const baseTagMatch = htmlWithoutComments.match(/<base\b([^>]*)>/i);
  if (baseTagMatch) {
    const baseHrefMatch = baseTagMatch[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/i);
    const rawBaseHref = baseHrefMatch ? (baseHrefMatch[1] ?? baseHrefMatch[2] ?? baseHrefMatch[3] ?? "") : "";
    const trimmedBase = decodeHtmlEntities(rawBaseHref).trim();
    if (trimmedBase && !/^(?:https?:)?\/\//i.test(trimmedBase)) {
      const cleanBase = trimmedBase.split("?")[0].split("#")[0];
      dir =
        cleanBase === "/"
          ? ""
          : cleanBase.startsWith("/")
            ? normalizePath(cleanBase.replace(/^\/+/, ""))
            : resolveRelativePath(origDir, cleanBase);
    }
  }
  const paths = new Set();
  const includeMedia = Boolean(options?.includeMedia);

  const addCandidateRef = (rawRef) => {
    if (!rawRef || typeof rawRef !== "string") return;
    const entityDecoded = decodeHtmlEntities(rawRef);
    const rawTrimmed = entityDecoded.trim().split("?")[0].split("#")[0];
    if (!rawTrimmed || /^(https?:|data:|blob:|\/\/|#)/i.test(rawTrimmed)) return;
    const candidates = [rawTrimmed.replace(/\\/g, "/")];
    const decoded = decodePreviewPathRef(rawRef);
    if (decoded && decoded !== candidates[0]) {
      candidates.push(decoded);
    }
    for (const clean of candidates) {
      const resolved = resolveRelativePath(dir, clean);
      if (resolved) paths.add(resolved);
      if (origDir !== dir) {
        const origResolved = resolveRelativePath(origDir, clean);
        if (origResolved) paths.add(origResolved);
      }
      const rootClean = normalizePath(clean);
      if (rootClean) {
        paths.add(rootClean);
        paths.add(`public/${rootClean}`);
        paths.add(`static/${rootClean}`);
        if (rootClean.includes("/")) {
          const withoutFirstSeg = rootClean.slice(rootClean.indexOf("/") + 1);
          if (withoutFirstSeg) {
            paths.add(withoutFirstSeg);
            paths.add(`public/${withoutFirstSeg}`);
            paths.add(`static/${withoutFirstSeg}`);
          }
        }
      }
    }
  };

  scanHtmlOpenTags(htmlWithoutComments, (tagLower, fullTag) => {
    if (tagLower === "link") {
      const rawRel = readOpenTagAttr(fullTag, "rel");
      if (!rawRel) return;
      const normRel = decodeHtmlEntities(rawRel).trim().toLowerCase();
      const relTokens = normRel.split(/\s+/);
      const isStyle = relTokens.includes("stylesheet");
      const isIcon =
        includeMedia &&
        /^(?:icon|shortcut\s+icon|apple-touch-icon(?:-precomposed)?|mask-icon)$/.test(relTokens.join(" "));
      if (isStyle || isIcon) {
        const hrefVal = readOpenTagAttr(fullTag, "href");
        if (hrefVal) addCandidateRef(hrefVal);
      }
      return;
    }

    if (tagLower === "script") {
      const srcVal = readOpenTagAttr(fullTag, "src");
      if (srcVal) addCandidateRef(srcVal);
      return;
    }

    if (!includeMedia) return;

    if (tagLower === "img" || tagLower === "source" || tagLower === "input" || tagLower === "video" || tagLower === "audio") {
      const srcVal = readOpenTagAttr(fullTag, "src");
      if (srcVal) addCandidateRef(srcVal);
    }
    if (tagLower === "img" || tagLower === "source") {
      const srcsetVal = readOpenTagAttr(fullTag, "srcset");
      if (srcsetVal) {
        for (const u of parseSrcsetAttribute(srcsetVal)) {
          addCandidateRef(u);
        }
      }
    }
    if (tagLower === "video") {
      const posterVal = readOpenTagAttr(fullTag, "poster");
      if (posterVal) addCandidateRef(posterVal);
    }
    if (tagLower === "image") {
      const hrefVal = readOpenTagAttr(fullTag, "href");
      if (hrefVal) addCandidateRef(hrefVal);
      const xlinkVal = readOpenTagAttr(fullTag, "xlink:href");
      if (xlinkVal) addCandidateRef(xlinkVal);
    }
    for (const lazyAttr of ["data-src", "data-lazy-src", "data-original", "data-bg"]) {
      const lazyVal = readOpenTagAttr(fullTag, lazyAttr);
      if (lazyVal) addCandidateRef(lazyVal);
    }
    const dataSrcsetVal = readOpenTagAttr(fullTag, "data-srcset");
    if (dataSrcsetVal) {
      for (const u of parseSrcsetAttribute(dataSrcsetVal)) {
        addCandidateRef(u);
      }
    }
  });

  if (includeMedia) {
    // url(...) y image-set(...) en estilos inline o bloques <style> (incluyendo entidades &quot; / &#39;)
    const decodedForUrls = decodeHtmlEntities(htmlWithoutComments);
    const urlRegex = /url\s*\(\s*(?:"([^"]+)"|'([^']+)'|([^)"']+?))\s*\)/gi;
    let match;
    while ((match = urlRegex.exec(decodedForUrls)) !== null) {
      const url = match[1] || match[2] || match[3];
      if (url) addCandidateRef(url);
    }
    const imageSetRegex = /(?:-webkit-)?image-set\s*\(([\s\S]*?)\)/gi;
    while ((match = imageSetRegex.exec(decodedForUrls)) !== null) {
      const inner = match[1] || "";
      const strRe = /(?:"([^"]+)"|'([^']+)')/g;
      let sm;
      while ((sm = strRe.exec(inner)) !== null) {
        const url = sm[1] || sm[2];
        if (url) addCandidateRef(url);
      }
    }
  }

  return Array.from(paths);
}

function extractBalancedCssFunction(conditions, keyword) {
  const re = new RegExp(`\\b${keyword}\\(`, "i");
  const match = re.exec(conditions);
  if (!match) {
    return null;
  }
  const startIdx = match.index;
  const openParenIdx = startIdx + match[0].length - 1;
  let depth = 1;
  let p = openParenIdx + 1;
  let quote = null;
  while (p < conditions.length && depth > 0) {
    const ch = conditions[p];
    if (quote) {
      if (ch === "\\") {
        p += 2;
        continue;
      }
      if (ch === quote) quote = null;
    } else {
      if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === "(") {
        depth += 1;
      } else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          const inner = conditions.slice(openParenIdx + 1, p).trim();
          const rest = (conditions.slice(0, startIdx) + conditions.slice(p + 1)).trim();
          return { inner, rest };
        }
      }
    }
    p += 1;
  }
  return null;
}

export function parseCssImportConditions(rawConditions) {
  let conditions = (rawConditions || "").trim();
  let layerClause = "";
  let supportsCondition = "";
  let mediaQueries = "";

  if (!conditions) {
    return { layerClause, supportsCondition, mediaQueries };
  }

  // 1. Extraer layer(...) o layer
  const extractedLayer = extractBalancedCssFunction(conditions, "layer");
  if (extractedLayer) {
    layerClause = extractedLayer.inner ? `@layer ${extractedLayer.inner}` : `@layer`;
    conditions = extractedLayer.rest;
  } else {
    const layerBareMatch = conditions.match(/\blayer\b/i);
    if (layerBareMatch) {
      layerClause = `@layer`;
      conditions = conditions.replace(layerBareMatch[0], "").trim();
    }
  }

  // 2. Extraer supports(...) soportando paréntesis anidados p. ej. supports((a) and (b))
  const extractedSupports = extractBalancedCssFunction(conditions, "supports");
  if (extractedSupports) {
    supportsCondition = extractedSupports.inner;
    conditions = extractedSupports.rest;
  }

  // 3. El resto de las condiciones corresponden a la lista de media queries
  mediaQueries = conditions.trim();

  return { layerClause, supportsCondition, mediaQueries };
}

/**
 * Envuelve el código CSS inlined con las condiciones semánticas preservadas del `@import`.
 * @param {string} cssContent
 * @param {{ layerClause?: string, supportsCondition?: string, mediaQueries?: string, commentHeader?: string }} options
 * @returns {string}
 */
export function wrapCssWithConditions(cssContent, { layerClause = "", supportsCondition = "", mediaQueries = "", commentHeader = "" } = {}) {
  let wrapped = cssContent;
  if (mediaQueries) {
    wrapped = `@media ${mediaQueries} {\n${wrapped}\n}`;
  }
  if (supportsCondition) {
    wrapped = `@supports (${supportsCondition}) {\n${wrapped}\n}`;
  }
  if (layerClause) {
    wrapped = `${layerClause} {\n${wrapped}\n}`;
  }
  return commentHeader ? `${commentHeader}\n${wrapped}` : wrapped;
}

/**
 * Extrae las rutas locales de reglas @import url(...) presentes en un archivo CSS.
 * Soporta URLs entre comillas simples, dobles, url(...) y con especificadores condicionales (layer, media, supports).
 *
 * @param {string} cssPath Ruta del archivo CSS contenedor (para resolver rutas relativas).
 * @param {string} cssContent Contenido textual de la hoja de estilo.
 * @returns {string[]} Lista de rutas normalizadas de archivos a incrustar.
 */
export function extractCssImportPaths(cssPath, cssContent, options = {}) {
  if (!cssContent || typeof cssContent !== "string") return [];
  const dir = getParentFolder(cssPath);
  const paths = new Set();
  const addCssCandidate = (rawUrl) => {
    if (!rawUrl || /^(https?:|data:|blob:|\/\/|#)/i.test(rawUrl.trim())) return;
    const cleanRef = decodePreviewPathRef(rawUrl);
    if (!cleanRef) return;
    const resolved = resolveRelativePath(dir, cleanRef);
    if (resolved) paths.add(resolved);
    const rootClean = normalizePath(cleanRef);
    if (rootClean) paths.add(rootClean);
  };
  // Ignorar comentarios /* ... */ para no extraer @import comentados
  const importRegex =
    /(\/\*[\s\S]*?\*\/)|@import\s+(?:url\(\s*(?:["']([^"']+)["']|([^"')]+))\s*\)|["']([^"']+)["'])([^;]*);?/gi;
  let match;
  while ((match = importRegex.exec(cssContent)) !== null) {
    if (match[1]) continue;
    const importUrl = match[2] || match[3] || match[4];
    addCssCandidate(importUrl);
  }
  if (options?.includeMedia) {
    const urlRegex = /(\/\*[\s\S]*?\*\/)|url\(\s*(?:"([^"]+)"|'([^']+)'|([^)"']+?))\s*\)/gi;
    while ((match = urlRegex.exec(cssContent)) !== null) {
      if (match[1]) continue;
      addCssCandidate(match[2] || match[3] || match[4]);
    }
    const imageSetRegex = /(\/\*[\s\S]*?\*\/)|(?:-webkit-)?image-set\s*\(([\s\S]*?)\)/gi;
    while ((match = imageSetRegex.exec(cssContent)) !== null) {
      if (match[1]) continue;
      const inner = match[2] || "";
      const strRe = /(?:"([^"]+)"|'([^']+)')/g;
      let sm;
      while ((sm = strRe.exec(inner)) !== null) {
        addCssCandidate(sm[1] || sm[2]);
      }
    }
  }
  return Array.from(paths);
}

export function getMediaMimeType(filePath) {
  const ext = getFileExtension(filePath || "");
  switch (ext) {
    case "mp4":
    case "m4v":
      return "video/mp4";
    case "webm":
      return "video/webm";
    case "mov":
      return "video/quicktime";
    case "avi":
      return "video/x-msvideo";
    case "mkv":
      return "video/x-matroska";
    case "ogv":
      return "video/ogg";
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "ogg":
      return "audio/ogg";
    case "m4a":
      return "audio/mp4";
    case "flac":
      return "audio/flac";
    default:
      return getImageMimeType(filePath);
  }
}

export function createProjectAssetHelpers(scopeDir, fileMap, allowParentTraversal = false, options = {}) {
  const safeFileMap = fileMap instanceof Map ? fileMap : new Map();
  const onAssetInlined = typeof options?.onAssetInlined === "function" ? options.onAssetInlined : null;
  const scopeDepth = scopeDir ? scopeDir.split("/").filter(Boolean).length : 0;

  const escapesDirectoryScope = (rawRef, baseDir = scopeDir) => {
    const unified = String(rawRef || "").trim().replace(/\\/g, "/");
    if (!unified) return false;
    if (unified.startsWith("/") && scopeDir) return true;
    let depth = baseDir ? baseDir.split("/").filter(Boolean).length : 0;
    for (const seg of unified.split("/")) {
      const part = seg.trim();
      if (!part || part === ".") continue;
      if (part === "..") {
        depth -= 1;
        if (depth < scopeDepth) return true;
      } else {
        depth += 1;
      }
    }
    return false;
  };

  let lowerFileMap = null;
  let uniquePathEntries = null;
  const ensureLookupIndices = () => {
    if (lowerFileMap) return;
    lowerFileMap = new Map();
    uniquePathEntries = [];
    const seenPaths = new Set();
    for (const [k, v] of safeFileMap.entries()) {
      const lowerKey = normalizeNfc(k).toLowerCase();
      if (lowerKey && !lowerFileMap.has(lowerKey)) {
        lowerFileMap.set(lowerKey, v);
      }
      if (v && v.path) {
        const normP = normalizePath(v.path);
        if (normP && !seenPaths.has(normP)) {
          seenPaths.add(normP);
          uniquePathEntries.push({
            normPath: normP,
            lowerPath: normalizeNfc(normP).toLowerCase(),
            entry: v
          });
        }
      }
    }
  };

  const isAllowedResolvedEntry = (entry) => {
    if (!entry) return false;
    const candPath = normalizePath(entry.path || "");
    if (candPath && isStrictlySensitiveSecretPath(candPath)) return false;
    if (!scopeDir || allowParentTraversal) return true;
    const normScope = normalizeNfc(scopeDir).toLowerCase();
    const normCand = normalizeNfc(candPath).toLowerCase();
    return normCand === normScope || normCand.startsWith(`${normScope}/`);
  };

  const lookupEntry = (key) => {
    if (!key) return null;
    const direct = safeFileMap.get(key);
    if (direct) return direct;
    const nfcKey = normalizeNfc(key);
    if (nfcKey !== key) {
      const nfcDirect = safeFileMap.get(nfcKey);
      if (nfcDirect) return nfcDirect;
    }
    ensureLookupIndices();
    return lowerFileMap.get(nfcKey.toLowerCase()) || null;
  };

  const resolveEntryFromCleanRef = (cleanRef, baseDir) => {
    if (!cleanRef) {
      return null;
    }
    if (!allowParentTraversal && escapesDirectoryScope(cleanRef, baseDir)) {
      return null;
    }
    const resolved = resolveRelativePath(baseDir, cleanRef);
    if (!allowParentTraversal && scopeDir && resolved !== scopeDir && !resolved.startsWith(`${scopeDir}/`)) {
      return null;
    }
    let asset = lookupEntry(resolved);
    if (!asset && cleanRef.startsWith("./")) {
      asset = lookupEntry(resolveRelativePath(baseDir, cleanRef.slice(2)));
    }
    if (!asset && cleanRef.startsWith("/") && baseDir && (allowParentTraversal || !scopeDir)) {
      asset = lookupEntry(resolveRelativePath(baseDir, cleanRef.replace(/^\/+/, "")));
    }
    if (!asset && !cleanRef.startsWith("/") && (allowParentTraversal || !cleanRef.startsWith("../"))) {
      const bareRef = cleanRef.startsWith("./") ? cleanRef.slice(2) : cleanRef;
      const strippedRel = allowParentTraversal ? bareRef.replace(/^(?:\.\.\/)+/, "") : bareRef;
      const candidate = strippedRel ? lookupEntry(normalizePath(strippedRel)) : null;
      if (candidate && isAllowedResolvedEntry(candidate)) {
        asset = candidate;
      }
    }
    const strippedLead = normalizePath(
      allowParentTraversal ? cleanRef.replace(/^(?:\.\.\/|\.\/|\/)+/, "") : cleanRef.replace(/^(?:\.\/|\/)+/, "")
    );
    // Fallback estándar para carpetas `public/` y `static/` (Vite, React, Next, Astro)
    if (!asset && (allowParentTraversal || !cleanRef.startsWith("../"))) {
      if (strippedLead) {
        const publicPrefixes = baseDir
          ? [`${baseDir}/public/${strippedLead}`, `${baseDir}/static/${strippedLead}`, `public/${strippedLead}`, `static/${strippedLead}`]
          : [`public/${strippedLead}`, `static/${strippedLead}`];
        for (const pubCand of publicPrefixes) {
          const hit = lookupEntry(normalizePath(pubCand));
          if (hit && isAllowedResolvedEntry(hit)) {
            asset = hit;
            break;
          }
        }
      }
    }
    // Fallback para rutas de GitHub Pages tipo "/mi-repo/assets/foto.png"
    if (!asset && cleanRef.startsWith("/") && strippedLead.includes("/")) {
      const withoutFirstSeg = strippedLead.slice(strippedLead.indexOf("/") + 1);
      if (withoutFirstSeg) {
        for (const ghCand of [withoutFirstSeg, `public/${withoutFirstSeg}`, `static/${withoutFirstSeg}`]) {
          const hit = lookupEntry(normalizePath(ghCand));
          if (hit && isAllowedResolvedEntry(hit)) {
            asset = hit;
            break;
          }
        }
      }
    }
    // Fallback acotado por sufijo único para assets resueltos en subcarpetas (paridad con runtimeAssetsBridge)
    if (!asset && (allowParentTraversal || !cleanRef.startsWith("../"))) {
      if (strippedLead) {
        const wantedLower = normalizeNfc(strippedLead).toLowerCase();
        const suffix = `/${wantedLower}`;
        ensureLookupIndices();
        const suffixMatches = [];
        for (const item of uniquePathEntries) {
          if ((item.lowerPath === wantedLower || item.lowerPath.endsWith(suffix)) && isAllowedResolvedEntry(item.entry)) {
            suffixMatches.push(item);
          }
        }
        if (suffixMatches.length === 1) {
          asset = suffixMatches[0].entry;
        } else if (suffixMatches.length > 1 && baseDir) {
          const baseLow = `${normalizeNfc(baseDir).toLowerCase()}/`;
          const scopedMatches = suffixMatches.filter((m) => m.lowerPath.startsWith(baseLow));
          if (scopedMatches.length === 1) {
            asset = scopedMatches[0].entry;
          }
        }
        if (!asset && strippedLead.includes("/")) {
          const baseNameLower = normalizeNfc(strippedLead.split("/").pop() || "").toLowerCase();
          if (baseNameLower) {
            const baseSuffix = `/${baseNameLower}`;
            const baseMatches = uniquePathEntries.filter(
              (item) => (item.lowerPath === baseNameLower || item.lowerPath.endsWith(baseSuffix)) && isAllowedResolvedEntry(item.entry)
            );
            if (baseMatches.length === 1) {
              asset = baseMatches[0].entry;
            }
          }
        }
      }
    }
    if (asset && !isAllowedResolvedEntry(asset)) {
      return null;
    }
    return asset || null;
  };

  const resolveEntryFromDir = (rawHref, baseDir) => {
    if (!rawHref || /^(https?:|data:|blob:|#|\/\/)/i.test(rawHref.trim())) {
      return null;
    }
    const cleanRef = decodePreviewPathRef(rawHref);
    let asset = resolveEntryFromCleanRef(cleanRef, baseDir);
    if (!asset) {
      const rawTrimmed = String(decodeHtmlEntities(rawHref) || "")
        .trim()
        .split("?")[0]
        .split("#")[0]
        .replace(/\\/g, "/");
      if (rawTrimmed && rawTrimmed !== cleanRef) {
        asset = resolveEntryFromCleanRef(rawTrimmed, baseDir);
      }
    }
    return asset || null;
  };

  let totalInlinedCssBytes = 0;
  let totalInlinedCssMediaBytes = 0;
  const inlinedCssMediaPaths = new Set();
  const MAX_SINGLE_CSS_MEDIA_CHARS = 34 * 1024 * 1024; // ~25 MB raw en Base64 (soporte fotolibros)
  const MAX_SINGLE_CSS_SVG_CHARS = 2 * 1024 * 1024;
  const MAX_TOTAL_CSS_MEDIA_CHARS = 96 * 1024 * 1024;

  function resolveCssAssetMime(filePath) {
    const ext = getFileExtension(filePath || "");
    if (ext === "woff2") return "font/woff2";
    if (ext === "woff") return "font/woff";
    if (ext === "ttf") return "font/ttf";
    if (ext === "otf") return "font/otf";
    if (ext === "eot") return "application/vnd.ms-fontobject";
    return getImageMimeType(filePath);
  }

  function buildEntryDataUrl(entry, refPath, mimeResolver = getImageMimeType, { enforceCssBudget = false } = {}) {
    const entryNormPath = entry?.path ? normalizePath(entry.path) : "";
    const built = buildSafeImageDataUrl(entry, refPath, {
      mimeResolver,
      budgetCheck: enforceCssBudget
        ? (size, isSvg) => {
            const singleCap = isSvg ? MAX_SINGLE_CSS_SVG_CHARS : MAX_SINGLE_CSS_MEDIA_CHARS;
            if (size > singleCap) return false;
            if (entryNormPath && inlinedCssMediaPaths.has(entryNormPath)) {
              return true;
            }
            if (totalInlinedCssMediaBytes + size > MAX_TOTAL_CSS_MEDIA_CHARS) return false;
            totalInlinedCssMediaBytes += size;
            if (entryNormPath) {
              inlinedCssMediaPaths.add(entryNormPath);
            }
            return true;
          }
        : null
    });
    if (built?.src && entry && onAssetInlined) {
      onAssetInlined(entry);
    }
    return built ? built.src : null;
  }

  function inlineCssUrls(cssText, cssDir) {
    const withUrls = String(cssText || "").replace(
      /(\/\*[\s\S]*?\*\/)|url\s*\(\s*(?:"([^"]+)"|'([^']+)'|([^)"']+?))\s*\)/gi,
      (fullMatch, commentBlock, dqUrl, sqUrl, bareUrl) => {
        if (commentBlock) {
          return commentBlock;
        }
        const rawUrl = decodeHtmlEntities(dqUrl || sqUrl || bareUrl || "").trim();
        if (!rawUrl) return fullMatch;
        const protoHttps = normalizeProtocolRelativeUrl(rawUrl);
        if (protoHttps) {
          return `url("${protoHttps}")`;
        }
        const entry = resolveEntryFromDir(rawUrl, cssDir);
        const dataUrl = buildEntryDataUrl(entry, rawUrl, resolveCssAssetMime, { enforceCssBudget: true });
        if (dataUrl) {
          return `url("${dataUrl}")`;
        }
        return fullMatch;
      }
    );
    return withUrls.replace(
      /((?:-webkit-)?image-set\s*\()([\s\S]*?)(\))/gi,
      (_fullSet, openPart, bodyPart, closePart) => {
        const rewrittenBody = bodyPart.replace(
          /(url\s*\([\s\S]*?\))|(?:"([^"]+)"|'([^']+)')/gi,
          (m, urlCall, dqUrl, sqUrl) => {
            if (urlCall) return urlCall;
            const rawUrl = decodeHtmlEntities(dqUrl || sqUrl || "").trim();
            if (!rawUrl) return m;
            const protoHttps = normalizeProtocolRelativeUrl(rawUrl);
            if (protoHttps) return `"${protoHttps}"`;
            const entry = resolveEntryFromDir(rawUrl, cssDir);
            const dataUrl = buildEntryDataUrl(entry, rawUrl, resolveCssAssetMime, { enforceCssBudget: true });
            return dataUrl ? `"${dataUrl}"` : m;
          }
        );
        return `${openPart}${rewrittenBody}${closePart}`;
      }
    );
  }

  const escapeCommentBody = (txt) => String(txt || "").replace(/\*\//g, "* /");
  const MAX_CSS_IMPORT_DEPTH = 64;

  function inlineCssImports(cssContent, cssPath, ancestors = new Set(), depth = 0) {
    if (depth > MAX_CSS_IMPORT_DEPTH) return "";
    const cleanPath = normalizePath(cssPath);
    if (ancestors.has(cleanPath)) return "";
    ancestors.add(cleanPath);

    try {
      const cssDir = getParentFolder(cleanPath);
      const importRegex =
        /(\/\*[\s\S]*?\*\/)|@import\s+(?:url\(\s*(?:["']([^"']+)["']|([^"')]+))\s*\)|["']([^"']+)["'])([^;]*);?/gi;

      const withImports = String(cssContent || "").replace(
        importRegex,
        (match, commentBlock, urlGroup1, urlGroup2, urlGroup3, rawConditions) => {
          if (commentBlock) {
            return commentBlock;
          }
          const importUrl = urlGroup1 || urlGroup2 || urlGroup3;
          if (!importUrl || /^(https?:|data:|blob:|\/\/)/i.test(importUrl)) {
            return match;
          }
          const cleanRef = importUrl.split("?")[0].split("#")[0];
          const safeRefComment = escapeCommentBody(cleanRef);
          const importedAsset = resolveEntryFromDir(importUrl, cssDir);

          if (!importedAsset || importedAsset.contentLoaded === false || typeof importedAsset.content !== "string") {
            return match;
          }

          // 1. Control de límite de tamaño por recurso individual
          if (importedAsset.content.length > MAX_PREVIEW_ASSET_BYTES) {
            return `/* [Studio IDE]: @import "${safeRefComment}" omitido: excede el límite de tamaño individual (${importedAsset.content.length} bytes > ${MAX_PREVIEW_ASSET_BYTES} bytes) */`;
          }

          // 2. Control de presupuesto total acumulado de CSS inlined
          if (totalInlinedCssBytes + importedAsset.content.length > MAX_TOTAL_INLINED_CSS) {
            return `/* [Studio IDE]: @import "${safeRefComment}" omitido: presupuesto total de CSS superado */`;
          }

          totalInlinedCssBytes += importedAsset.content.length;

          // 3. Resolución recursiva de dependencias hijas
          const inlinedChild = inlineCssImports(importedAsset.content, importedAsset.path, ancestors, depth + 1);

          // 4. Extracción y preservación de condiciones (layer, supports, media)
          const conds = parseCssImportConditions(rawConditions);
          const cleanConditionsStr = escapeCommentBody((rawConditions || "").trim());
          const headerComment = `/* @import "${safeRefComment}"${cleanConditionsStr ? " " + cleanConditionsStr : ""} */`;

          return wrapCssWithConditions(inlinedChild, {
            ...conds,
            commentHeader: headerComment
          });
        }
      );

      return inlineCssUrls(withImports, cssDir);
    } finally {
      ancestors.delete(cleanPath);
    }
  }

  return {
    resolveEntryFromDir,
    buildEntryDataUrl,
    inlineCssUrls,
    inlineCssImports,
    getTotalInlinedCssBytes: () => totalInlinedCssBytes,
    addInlinedCssBytes: (n) => {
      totalInlinedCssBytes += n;
    }
  };
}

const TEXT_REFERENCED_ASSET_RE =
  /(["'`])([^"'`\r\n]{1,320}\.(?:png|jpe?g|jfif|pjpeg|pjp|gif|webp|avif|apng|svg|ico|cur|bmp|heic|heif|tiff?|json|mp4|webm|ogg|mp3|wav|m4a|flac|woff2?|ttf|otf)(?:[?#][^"'`\r\n]*)?)\1/gi;

const RUNTIME_DATA_EXT_MIMES = {
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  xml: "application/xml; charset=utf-8"
};
const RUNTIME_MEDIA_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  "mp4", "m4v", "webm", "mov", "avi", "mkv", "ogv",
  "mp3", "wav", "ogg", "m4a", "flac",
  "woff2", "woff", "ttf", "otf", "eot"
]);
const MAX_RUNTIME_ASSET_MAP_CHARS_DESKTOP = 128 * 1024 * 1024;
const MAX_RUNTIME_ASSET_MAP_CHARS_MOBILE = 64 * 1024 * 1024;

const SENSITIVE_DIR_SEGMENTS = new Set([
  "secret",
  "secrets",
  "credential",
  "credentials",
  "token",
  "tokens",
  "private",
  "vault",
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".git",
  ".env"
]);

const SENSITIVE_BASENAME_RE =
  /(?:^|[-_./])(?:secrets?|credentials?|tokens?|api[-_]?keys?|passwd|passwords?|private[-_]?keys?|auth[-_]?keys?|access[-_]?keys?|client[-_]?secrets?|id_rsa|id_ed25519)(?:$|[-_./])/i;

function isStrictlySensitiveSecretPath(normPath) {
  const clean = String(normPath || "").trim().toLowerCase().replace(/\\/g, "/");
  if (!clean) return false;
  const segments = clean.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (SENSITIVE_DIR_SEGMENTS.has(seg) || seg.startsWith(".env.")) {
      return true;
    }
  }
  const base = segments[segments.length - 1] || "";
  if (!base) return false;
  if (
    base === ".env" ||
    base.startsWith(".env.") ||
    base === ".npmrc" ||
    base === ".netrc" ||
    base === ".pypirc" ||
    base === "id_rsa" ||
    base.startsWith("id_rsa.") ||
    base === "id_ed25519" ||
    base.startsWith("id_ed25519.")
  ) {
    return true;
  }
  if (
    base.endsWith(".vault.json") ||
    base.endsWith(".pem") ||
    base.endsWith(".key") ||
    base.endsWith(".p12") ||
    base.endsWith(".pfx") ||
    base.endsWith(".jks") ||
    base.endsWith(".kdbx")
  ) {
    return true;
  }
  return false;
}

export function isSensitivePreviewAssetPath(normPath, options = {}) {
  if (isStrictlySensitiveSecretPath(normPath)) return true;
  const clean = String(normPath || "").trim().toLowerCase().replace(/\\/g, "/");
  if (!clean) return false;
  const segments = clean.split("/").filter(Boolean);
  const base = segments[segments.length - 1] || "";
  if (!base) return false;
  const isSensitiveBase =
    base.includes("secret") ||
    base.includes("credential") ||
    SENSITIVE_BASENAME_RE.test(base);
  if (isSensitiveBase) {
    const ext = getFileExtension(base);
    if (options?.forRuntimeBridge === true) return true;
    // SVG es XML textual y puede contener credenciales incrustadas: nunca eximirlo
    if (ext === "svg" || !IMAGE_EXTENSIONS.has(ext)) return true;
  }
  return false;
}

function getRuntimeAssetMapBudgetChars() {
  return isTouchOrMobileDevice() ? MAX_RUNTIME_ASSET_MAP_CHARS_MOBILE : MAX_RUNTIME_ASSET_MAP_CHARS_DESKTOP;
}

export function buildRuntimeAssetsBridgeScript(
  dir,
  fileMap,
  allowParentTraversal,
  buildEntryDataUrl,
  mimeResolver = getMediaMimeType,
  options = {}
) {
  const rawBridgeNonce = typeof options?.bridgeNonce === "string" ? options.bridgeNonce : "";
  const hasUnresolvedMedia = Boolean(options?.hasUnresolvedMedia);
  if ((!fileMap || fileMap.size === 0) && !(rawBridgeNonce && hasUnresolvedMedia)) return "";
  const scopeDir = dir ? normalizePath(dir) : "";
  const scopePrefix = scopeDir ? `${scopeDir}/` : "";
  const urlEntries = Object.create(null);
  const textEntries = Object.create(null);
  const maxCharsBudget =
    Number.isFinite(Number(options?.maxChars)) && Number(options.maxChars) > 0
      ? Number(options.maxChars)
      : getRuntimeAssetMapBudgetChars();
  const prioritySet = new Set();
  if (options?.priorityPaths) {
    for (const p of options.priorityPaths) {
      const cleanP = normalizePath(p);
      if (cleanP) {
        prioritySet.add(cleanP);
        prioritySet.add(cleanP.toLowerCase());
      }
    }
  }
  const staticallyInlinedSet = new Set();
  if (options?.staticallyInlinedPaths) {
    for (const p of options.staticallyInlinedPaths) {
      const cleanP = normalizePath(p);
      if (cleanP) {
        staticallyInlinedSet.add(cleanP);
        staticallyInlinedSet.add(cleanP.toLowerCase());
      }
    }
  }
  let totalChars = 0;
  let hasEntries = false;

  const seenPaths = new Set();
  const textCandidates = [];
  const mediaCandidates = [];

  for (const [rawKey, entry] of (fileMap ? fileMap.entries() : [])) {
    if (!entry || !entry.path || entry.contentLoaded === false) continue;
    const normPath = normalizePath(entry.path || rawKey);
    if (!normPath || seenPaths.has(normPath)) continue;
    seenPaths.add(normPath);
    if (isSensitivePreviewAssetPath(normPath, { forRuntimeBridge: true })) continue;
    if (!allowParentTraversal && scopeDir && normPath !== scopeDir && !normPath.startsWith(scopePrefix)) {
      continue;
    }
    const ext = getFileExtension(normPath);
    if (Object.prototype.hasOwnProperty.call(RUNTIME_DATA_EXT_MIMES, ext) && typeof entry.content === "string") {
      textCandidates.push({ normPath, ext, entry });
      continue;
    }
    if (RUNTIME_MEDIA_EXTENSIONS.has(ext)) {
      mediaCandidates.push({ normPath, ext, entry });
    }
  }

  const scoreCandidate = (normPath) => {
    const lower = normPath.toLowerCase();
    if (prioritySet.has(normPath) || prioritySet.has(lower)) return 0;
    if (staticallyInlinedSet.has(normPath) || staticallyInlinedSet.has(lower)) return 4;
    if (!scopePrefix || normPath.startsWith(scopePrefix)) return 1;
    if (/^(?:public|static|assets|img|images|media)\//i.test(normPath)) return 2;
    return 3;
  };

  textCandidates.sort((a, b) => scoreCandidate(a.normPath) - scoreCandidate(b.normPath));
  mediaCandidates.sort((a, b) => scoreCandidate(a.normPath) - scoreCandidate(b.normPath));

  for (const { normPath, ext, entry } of textCandidates) {
    if (
      !Object.prototype.hasOwnProperty.call(textEntries, normPath) &&
      entry.content.length <= MAX_PREVIEW_ASSET_BYTES &&
      totalChars + entry.content.length <= maxCharsBudget
    ) {
      textEntries[normPath] = { content: entry.content, mime: RUNTIME_DATA_EXT_MIMES[ext] };
      totalChars += entry.content.length;
      hasEntries = true;
    }
  }

  for (const { normPath, entry } of mediaCandidates) {
    if (Object.prototype.hasOwnProperty.call(urlEntries, normPath)) continue;
    const dataUrl = buildEntryDataUrl(entry, normPath, mimeResolver);
    if (dataUrl && totalChars + dataUrl.length <= maxCharsBudget) {
      urlEntries[normPath] = dataUrl;
      totalChars += dataUrl.length;
      hasEntries = true;
    }
  }

  if (!hasEntries && !(rawBridgeNonce && hasUnresolvedMedia)) return "";

  const serializedBridgeNonce = escapeJsonForInlineScript(rawBridgeNonce);
  const payloadJson = escapeJsonForInlineScript({
    baseDir: scopeDir,
    allowParent: Boolean(allowParentTraversal),
    urls: urlEntries,
    texts: textEntries
  });

  return `<script>
(function () {
  var cfg = ${payloadJson};
  var bridgeNonce = ${serializedBridgeNonce};
  var canResolveFromParent = Boolean(bridgeNonce && typeof parent !== "undefined" && parent && typeof parent.postMessage === "function");
  var inFlightAssetRefs = Object.create(null);
  var missedAssetRefs = Object.create(null);
  var assetReqSeq = 0;
  var normNfc = function (s) {
    var str = String(s == null ? "" : s);
    return typeof str.normalize === "function" ? str.normalize("NFC") : str;
  };
  function buildIndexInfo(map) {
    var lowerToKey = Object.create(null);
    var keysLower = [];
    var baseCounts = Object.create(null);
    var byBase = Object.create(null);
    Object.keys(map).forEach(function (k) {
      var lk = normNfc(k).toLowerCase();
      lowerToKey[lk] = k;
      keysLower.push(lk);
      var base = lk.split("/").pop();
      if (base) {
        baseCounts[base] = (baseCounts[base] || 0) + 1;
        byBase[base] = { key: k, path: lk };
      }
    });
    return { lowerToKey: lowerToKey, keysLower: keysLower, baseCounts: baseCounts, byBase: byBase };
  }
  var urlIdx = buildIndexInfo(cfg.urls);
  var textIdx = buildIndexInfo(cfg.texts);

  function cleanNormPath(p) {
    var parts = String(p || "").replace(/\\\\/g, "/").split("/");
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      var seg = parts[i].trim();
      if (!seg || seg === ".") continue;
      if (seg === "..") {
        if (out.length > 0) out.pop();
      } else {
        out.push(seg);
      }
    }
    return out.join("/");
  }

  function decodeRef(raw) {
    var noHash = String(raw || "").trim().split("#")[0].split("?")[0].replace(/\\\\/g, "/");
    try { return decodeURIComponent(noHash); } catch (_) { return noHash; }
  }

  function inAllowedScope(lowerPath) {
    if (cfg.allowParent || !cfg.baseDir) return true;
    var baseLow = normNfc(cfg.baseDir).toLowerCase();
    return lowerPath === baseLow || lowerPath.indexOf(baseLow + "/") === 0;
  }

  function lookupFromMap(exactMap, idxInfo, rawRef, allowFallbacks) {
    if (!rawRef || typeof rawRef !== "string") return null;
    var trimmed = rawRef.trim();
    var lowerTrim = trimmed.toLowerCase();
    if (lowerTrim.indexOf("https://studio.local/") === 0 || lowerTrim.indexOf("http://studio.local/") === 0) {
      trimmed = "/" + trimmed.slice(lowerTrim.indexOf("studio.local/") + 13).replace(/^\\/+/, "");
    }
    if (!trimmed || trimmed.indexOf("//") === 0 || /^(https?:|data:|blob:|#|javascript:|vbscript:|file:|filesystem:)/i.test(trimmed)) return null;
    var clean = decodeRef(trimmed);
    if (!clean) return null;

    var candidates = [];
    if (clean.charAt(0) === "/") {
      var rootPart = cleanNormPath(clean.replace(/^\\/+/, ""));
      if (cfg.baseDir && cfg.allowParent) {
        candidates.push(cleanNormPath(cfg.baseDir + "/" + rootPart));
      }
      candidates.push(rootPart);
      if (rootPart) {
        candidates.push("public/" + rootPart);
        candidates.push("static/" + rootPart);
        var firstSlash = rootPart.indexOf("/");
        if (firstSlash !== -1) {
          var withoutFirst = rootPart.slice(firstSlash + 1);
          if (withoutFirst) {
            candidates.push(withoutFirst);
            candidates.push("public/" + withoutFirst);
            candidates.push("static/" + withoutFirst);
          }
        }
      }
    } else {
      if (cfg.baseDir) {
        candidates.push(cleanNormPath(cfg.baseDir + "/" + clean));
      }
      candidates.push(cleanNormPath(clean));
    }

    for (var i = 0; i < candidates.length; i++) {
      var cand = candidates[i];
      if (!cand) continue;
      var nfcLower = normNfc(cand).toLowerCase();
      if (!inAllowedScope(nfcLower)) {
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(exactMap, cand)) return exactMap[cand];
      if (Object.prototype.hasOwnProperty.call(idxInfo.lowerToKey, nfcLower)) {
        return exactMap[idxInfo.lowerToKey[nfcLower]];
      }
    }

    if (allowFallbacks) {
      var relNorm = cleanNormPath(clean.replace(/^\\/+/, ""));
      if (relNorm) {
        var relLower = normNfc(relNorm).toLowerCase();
        var suffix = "/" + relLower;
        for (var j = 0; j < idxInfo.keysLower.length; j++) {
          var k = idxInfo.keysLower[j];
          if ((k === relLower || (k.length > suffix.length && k.slice(-suffix.length) === suffix)) && inAllowedScope(k)) {
            return exactMap[idxInfo.lowerToKey[k]];
          }
        }
        var baseName = relLower.split("/").pop();
        if (baseName && idxInfo.baseCounts[baseName] === 1) {
          var baseHit = idxInfo.byBase[baseName];
          if (baseHit && inAllowedScope(baseHit.path)) {
            return exactMap[baseHit.key];
          }
        }
      }
    }
    return null;
  }

  function resolveUrl(rawRef) {
    if (typeof rawRef === "string") {
      var t = rawRef.trim();
      if (/^\\/\\/[^\\/\\s]/.test(t)) {
        return "https:" + t;
      }
    }
    return lookupFromMap(cfg.urls, urlIdx, rawRef, true);
  }

  function resolveSrcset(rawSrcset) {
    if (!rawSrcset || typeof rawSrcset !== "string") return rawSrcset;
    var parts = [];
    var cur = "";
    for (var i = 0; i < rawSrcset.length; i++) {
      var ch = rawSrcset.charAt(i);
      if (ch === ",") {
        var tr = cur.trim();
        if (/^data:[^\\s,]*$/i.test(tr)) {
          cur += ch;
          continue;
        }
        parts.push(cur);
        cur = "";
        continue;
      }
      cur += ch;
    }
    if (cur) parts.push(cur);
    return parts.map(function (rawPart) {
      var trimmed = rawPart.trim();
      if (!trimmed) return rawPart;
      var dm = /^(.*?)(\\s+\\d+(?:\\.\\d+)?[wx])$/i.exec(trimmed);
      var u = (dm ? dm[1] : trimmed).trim();
      var desc = dm ? dm[2] : "";
      var resolved = resolveUrl(u);
      if (!resolved) return rawPart;
      var leadWs = rawPart.slice(0, rawPart.length - rawPart.trimStart().length);
      return leadWs + resolved + desc;
    }).join(",");
  }

  function rewriteCssUrls(cssStr) {
    if (!cssStr || typeof cssStr !== "string" || !/url\\s*\\(/i.test(cssStr)) return cssStr;
    return cssStr.replace(/url\\s*\\(\\s*(?:"([^"]+)"|'([^']+)'|([^)"']+?))\\s*\\)/gi, function (fm, dq, sq, bUrl) {
      var r = resolveUrl((dq || sq || bUrl || "").trim());
      return r ? 'url("' + r + '")' : fm;
    });
  }

  function registerResolvedUrlInMap(canonKey, dataUrl) {
    if (!canonKey || !dataUrl) return;
    cfg.urls[canonKey] = dataUrl;
    var lk = normNfc(canonKey).toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(urlIdx.lowerToKey, lk)) {
      urlIdx.keysLower.push(lk);
      var base = lk.split("/").pop();
      if (base) {
        urlIdx.baseCounts[base] = (urlIdx.baseCounts[base] || 0) + 1;
        urlIdx.byBase[base] = { key: canonKey, path: lk };
      }
    }
    urlIdx.lowerToKey[lk] = canonKey;
  }

  function isLocalRelativeRef(raw) {
    if (!raw || typeof raw !== "string") return false;
    var t = raw.trim();
    if (!t || t.length > 400) return false;
    if (t.indexOf("//") === 0 || /^(https?:|data:|blob:|#|javascript:|vbscript:|file:|filesystem:)/i.test(t)) return false;
    return true;
  }

  if (canResolveFromParent && typeof window.addEventListener === "function") {
    window.addEventListener("message", function (ev) {
      var d = ev && ev.data;
      if (!d || d.source !== "studio-ide-repl" || d.action !== "asset-resolved") return;
      if (typeof window.parent !== "undefined" && ev.source !== window.parent) return;
      if (!bridgeNonce || typeof d.nonce !== "string" || d.nonce !== bridgeNonce) return;
      var ref = String(d.ref || "");
      var dataUrl = typeof d.dataUrl === "string" && d.dataUrl.indexOf("data:image/") === 0 ? d.dataUrl : null;
      if (dataUrl) {
        registerResolvedUrlInMap(String(d.canonicalPath || ref), dataUrl);
        if (ref && d.canonicalPath && ref !== d.canonicalPath && !resolveUrl(ref)) {
          var normRefKey = cleanNormPath(decodeRef(ref));
          if (normRefKey) registerResolvedUrlInMap(normRefKey, dataUrl);
        }
      } else if (ref) {
        missedAssetRefs[ref] = true;
      }
      var cbs = inFlightAssetRefs[ref];
      if (cbs) {
        delete inFlightAssetRefs[ref];
        for (var ci = 0; ci < cbs.length; ci += 1) {
          try { cbs[ci](dataUrl); } catch (_) {}
        }
      }
    });
  }

  if (urlIdx.keysLower.length > 0 || canResolveFromParent) {
    var origSetAttr = Element.prototype.setAttribute;
    var origSetAttrNS = typeof Element.prototype.setAttributeNS === "function" ? Element.prototype.setAttributeNS : null;

    function clearResolvingAttr(el) {
      try {
        if (typeof el.removeAttribute === "function") {
          el.removeAttribute("data-studio-resolving");
        } else {
          origSetAttr.call(el, "data-studio-resolving", "");
        }
      } catch (_) {}
    }

    function warnMissingAsset(rawRef) {
      try {
        parent.postMessage({
          source: "studio-ide-preview",
          nonce: bridgeNonce,
          level: "warn",
          text: '[Vista previa] No se pudo cargar la imagen local: "' + String(rawRef).slice(0, 120) + '" (verificá que exista en el repositorio y pese ≤ 25 MB; si ya estaba en GitHub, tocá Repositorio → Actualizar remoto).'
        }, "*");
      } catch (_) {}
    }

    function fetchAssetFromParent(rawRef, cb) {
      if (inFlightAssetRefs[rawRef]) {
        inFlightAssetRefs[rawRef].push(cb);
        return;
      }
      inFlightAssetRefs[rawRef] = [cb];
      var requestId = "asset-" + (++assetReqSeq);
      try {
        parent.postMessage({
          source: "studio-ide-preview",
          nonce: bridgeNonce,
          action: "resolve-asset",
          requestId: requestId,
          ref: rawRef,
          baseDir: cfg.baseDir
        }, "*");
      } catch (_) {
        delete inFlightAssetRefs[rawRef];
        cb(null);
      }
    }

    function extractUnresolvedSrcsetRefs(rawSrcset) {
      if (!rawSrcset || typeof rawSrcset !== "string") return [];
      var parts = [];
      var cur = "";
      for (var i = 0; i < rawSrcset.length; i++) {
        var ch = rawSrcset.charAt(i);
        if (ch === ",") {
          var tr = cur.trim();
          if (/^data:[^\\s,]*$/i.test(tr)) {
            cur += ch;
            continue;
          }
          parts.push(cur);
          cur = "";
          continue;
        }
        cur += ch;
      }
      if (cur) parts.push(cur);
      var out = [];
      var seen = Object.create(null);
      for (var p = 0; p < parts.length; p++) {
        var trimmed = parts[p].trim();
        if (!trimmed) continue;
        var dm = /^(.*?)(\\s+\\d+(?:\\.\\d+)?[wx])$/i.exec(trimmed);
        var u = (dm ? dm[1] : trimmed).trim();
        if (!u || seen[u] || missedAssetRefs[u] || !isLocalRelativeRef(u) || resolveUrl(u)) continue;
        seen[u] = true;
        out.push(u);
      }
      return out;
    }

    function requestAssetFromParent(el, attrName, rawRef, attrNs) {
      if (!canResolveFromParent || !el || el.nodeType !== 1 || !isLocalRelativeRef(rawRef)) return;
      if (missedAssetRefs[rawRef]) return;
      try { origSetAttr.call(el, "data-studio-resolving", "1"); } catch (_) {}
      fetchAssetFromParent(rawRef, function (dataUrl) {
        clearResolvingAttr(el);
        if (dataUrl) {
          if (attrName === "xlink:href") {
            var curXlink = el.getAttribute ? el.getAttribute("xlink:href") : null;
            if (curXlink === null || curXlink === rawRef) {
              origSetAttr.call(el, "href", dataUrl);
              if (origSetAttrNS) {
                try { origSetAttrNS.call(el, attrNs || "http://www.w3.org/1999/xlink", "xlink:href", dataUrl); } catch (_) {}
              }
            }
          } else {
            var currentAttr = el.getAttribute ? el.getAttribute(attrName) : null;
            if (currentAttr === null || currentAttr === rawRef) {
              if (attrNs && origSetAttrNS) {
                try { origSetAttrNS.call(el, attrNs, attrName, dataUrl); } catch (_) {}
              }
              origSetAttr.call(el, attrName, dataUrl);
            }
          }
        } else {
          warnMissingAsset(rawRef);
        }
      });
    }

    function requestSrcsetAssetsFromParent(el, rawSrcset) {
      if (!canResolveFromParent || !el || el.nodeType !== 1 || !rawSrcset) return;
      var missingRefs = extractUnresolvedSrcsetRefs(rawSrcset);
      if (missingRefs.length === 0) return;
      try { origSetAttr.call(el, "data-studio-resolving", "1"); } catch (_) {}
      var pending = missingRefs.length;
      missingRefs.forEach(function (ref) {
        fetchAssetFromParent(ref, function (dataUrl) {
          pending -= 1;
          if (pending <= 0) {
            clearResolvingAttr(el);
          }
          if (dataUrl) {
            var curSet = el.getAttribute ? el.getAttribute("srcset") : null;
            var nextSet = resolveSrcset(curSet || rawSrcset);
            if (nextSet && nextSet !== curSet) {
              origSetAttr.call(el, "srcset", nextSet);
            }
          } else {
            warnMissingAsset(ref);
          }
        });
      });
    }

    function patchElementMedia(el, attrName) {
      if (!el || el.nodeType !== 1 || !el.getAttribute) return;
      var tag = String(el.tagName || "").toUpperCase();
      var checkAll = !attrName;
      if ((checkAll || attrName === "src") && (tag === "IMG" || tag === "SOURCE" || tag === "VIDEO" || tag === "AUDIO" || tag === "INPUT")) {
        var curSrc = el.getAttribute("src");
        if (curSrc) {
          var resolvedSrc = resolveUrl(curSrc);
          if (resolvedSrc && curSrc !== resolvedSrc) {
            origSetAttr.call(el, "src", resolvedSrc);
          } else if (!resolvedSrc && tag === "IMG" && canResolveFromParent && isLocalRelativeRef(curSrc)) {
            requestAssetFromParent(el, "src", curSrc);
          }
        }
      }
      if ((checkAll || attrName === "srcset") && (tag === "IMG" || tag === "SOURCE")) {
        var curSrcset = el.getAttribute("srcset");
        if (curSrcset) {
          var resolvedSet = resolveSrcset(curSrcset);
          if (resolvedSet && resolvedSet !== curSrcset) {
            origSetAttr.call(el, "srcset", resolvedSet);
          }
          if (canResolveFromParent) {
            requestSrcsetAssetsFromParent(el, resolvedSet || curSrcset);
          }
        }
      }
      if ((checkAll || attrName === "poster") && tag === "VIDEO") {
        var curPoster = el.getAttribute("poster");
        if (curPoster) {
          var resolvedPoster = resolveUrl(curPoster);
          if (resolvedPoster && curPoster !== resolvedPoster) {
            origSetAttr.call(el, "poster", resolvedPoster);
          } else if (!resolvedPoster && canResolveFromParent && isLocalRelativeRef(curPoster)) {
            requestAssetFromParent(el, "poster", curPoster);
          }
        }
      }
      if ((checkAll || attrName === "href" || attrName === "xlink:href") && tag === "IMAGE") {
        var curHref = el.getAttribute("href");
        if (curHref) {
          var resolvedHref = resolveUrl(curHref);
          if (resolvedHref && curHref !== resolvedHref) {
            origSetAttr.call(el, "href", resolvedHref);
          } else if (!resolvedHref && canResolveFromParent && isLocalRelativeRef(curHref)) {
            requestAssetFromParent(el, "href", curHref);
          }
        }
        var curXlink = el.getAttribute("xlink:href");
        if (curXlink) {
          var resolvedXlink = resolveUrl(curXlink);
          if (resolvedXlink && curXlink !== resolvedXlink) {
            origSetAttr.call(el, "href", resolvedXlink);
            if (origSetAttrNS) {
              try { origSetAttrNS.call(el, "http://www.w3.org/1999/xlink", "xlink:href", resolvedXlink); } catch (_) {}
            }
          } else if (!resolvedXlink && canResolveFromParent && isLocalRelativeRef(curXlink)) {
            requestAssetFromParent(el, "xlink:href", curXlink);
          }
        }
      }
      if (checkAll && tag === "STYLE") {
        var styleText = el.textContent;
        if (styleText && /url\\s*\\(/i.test(styleText)) {
          var nextStyleText = rewriteCssUrls(styleText);
          if (nextStyleText !== styleText) {
            el.textContent = nextStyleText;
          }
        }
      }
      if (checkAll || attrName === "style") {
        var st = el.getAttribute("style");
        if (st && /url\\s*\\(/i.test(st)) {
          var nextSt = rewriteCssUrls(st);
          if (nextSt !== st) origSetAttr.call(el, "style", nextSt);
        }
      }
    }

    function scanSubtree(root) {
      if (!root || root.nodeType !== 1) return;
      patchElementMedia(root, null);
      if (root.firstElementChild && typeof root.querySelectorAll === "function") {
        var nodes = root.querySelectorAll("img[src],source[src],video[src],audio[src],input[src],img[srcset],source[srcset],video[poster],image,style,[style]");
        for (var i = 0; i < nodes.length; i++) patchElementMedia(nodes[i], null);
      }
    }

    Element.prototype.setAttribute = function (name, value) {
      var lowerName = String(name || "").toLowerCase();
      var tagUpper = String(this.tagName || "").toUpperCase();
      var rawValStr = String(value);
      var parentResolveAttr = "";
      var needsSrcsetResolve = false;
      if (lowerName === "src" && (tagUpper === "IMG" || tagUpper === "SOURCE" || tagUpper === "VIDEO" || tagUpper === "AUDIO" || tagUpper === "INPUT")) {
        var r = resolveUrl(rawValStr);
        if (r) value = r;
        else if (tagUpper === "IMG" && canResolveFromParent && isLocalRelativeRef(rawValStr)) parentResolveAttr = "src";
      } else if (lowerName === "srcset" && (tagUpper === "IMG" || tagUpper === "SOURCE")) {
        value = resolveSrcset(rawValStr);
        if (canResolveFromParent) needsSrcsetResolve = true;
      } else if (lowerName === "poster" && tagUpper === "VIDEO") {
        var rp = resolveUrl(rawValStr);
        if (rp) value = rp;
        else if (canResolveFromParent && isLocalRelativeRef(rawValStr)) parentResolveAttr = "poster";
      } else if (lowerName === "style") {
        value = rewriteCssUrls(rawValStr);
      } else if ((lowerName === "href" || lowerName === "xlink:href") && tagUpper === "IMAGE") {
        var rh = resolveUrl(rawValStr);
        if (rh) value = rh;
        else if (canResolveFromParent && isLocalRelativeRef(rawValStr)) parentResolveAttr = lowerName;
      }
      var setRet = origSetAttr.call(this, name, value);
      if (parentResolveAttr) {
        requestAssetFromParent(this, parentResolveAttr, rawValStr);
      } else if (needsSrcsetResolve) {
        requestSrcsetAssetsFromParent(this, String(value));
      }
      return setRet;
    };

    if (origSetAttrNS) {
      Element.prototype.setAttributeNS = function (ns, name, value) {
        var lowerName = String(name || "").toLowerCase();
        var tagUpper = String(this.tagName || "").toUpperCase();
        var rawValStr = String(value);
        var needsParentResolve = false;
        if ((lowerName === "href" || lowerName === "xlink:href") && tagUpper === "IMAGE") {
          var rns = resolveUrl(rawValStr);
          if (rns) value = rns;
          else if (canResolveFromParent && isLocalRelativeRef(rawValStr)) needsParentResolve = true;
        }
        var nsRet = origSetAttrNS.call(this, ns, name, value);
        if (needsParentResolve) {
          requestAssetFromParent(this, lowerName, rawValStr, ns);
        }
        return nsRet;
      };
    }

    function wrapUrlProp(proto, prop, resolverFn, parentAttr) {
      try {
        var desc = Object.getOwnPropertyDescriptor(proto, prop);
        if (desc && desc.configurable && typeof desc.set === "function") {
          Object.defineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable,
            get: desc.get,
            set: function (val) {
              var rawStr = String(val == null ? "" : val);
              var r = resolverFn(rawStr);
              var res = desc.set.call(this, r || val);
              if (parentAttr === "srcset" && canResolveFromParent) {
                requestSrcsetAssetsFromParent(this, String(r || rawStr));
              } else if (!r && parentAttr && canResolveFromParent && isLocalRelativeRef(rawStr)) {
                requestAssetFromParent(this, parentAttr, rawStr);
              }
              return res;
            }
          });
        }
      } catch (_) {}
    }
    if (typeof HTMLImageElement !== "undefined") {
      wrapUrlProp(HTMLImageElement.prototype, "src", resolveUrl, "src");
      wrapUrlProp(HTMLImageElement.prototype, "srcset", resolveSrcset, "srcset");
    }
    if (typeof HTMLSourceElement !== "undefined") {
      wrapUrlProp(HTMLSourceElement.prototype, "src", resolveUrl);
      wrapUrlProp(HTMLSourceElement.prototype, "srcset", resolveSrcset, "srcset");
    }
    if (typeof HTMLMediaElement !== "undefined") {
      wrapUrlProp(HTMLMediaElement.prototype, "src", resolveUrl);
    }
    if (typeof HTMLVideoElement !== "undefined") {
      wrapUrlProp(HTMLVideoElement.prototype, "poster", resolveUrl, "poster");
    }
    if (typeof HTMLInputElement !== "undefined") {
      wrapUrlProp(HTMLInputElement.prototype, "src", resolveUrl);
    }
    function patchStyleProto(proto) {
      if (!proto) return;
      try {
        var origSetProp = proto.setProperty;
        if (typeof origSetProp === "function") {
          proto.setProperty = function (prop, value, priority) {
            if (typeof value === "string" && /url\\s*\\(/i.test(value)) {
              value = rewriteCssUrls(value);
            }
            return origSetProp.call(this, prop, value, priority);
          };
        }
      } catch (_) {}
      ["cssText", "backgroundImage", "background", "listStyleImage", "maskImage", "webkitMaskImage", "borderImageSource"].forEach(function (styleProp) {
        wrapUrlProp(proto, styleProp, rewriteCssUrls);
      });
    }
    if (typeof CSSStyleDeclaration !== "undefined" && CSSStyleDeclaration.prototype) {
      patchStyleProto(CSSStyleDeclaration.prototype);
    }
    if (typeof CSS2Properties !== "undefined" && CSS2Properties.prototype && CSS2Properties.prototype !== (typeof CSSStyleDeclaration !== "undefined" ? CSSStyleDeclaration.prototype : null)) {
      patchStyleProto(CSS2Properties.prototype);
    }

    try {
      var innerDesc = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
      if (innerDesc && innerDesc.configurable && typeof innerDesc.set === "function") {
        Object.defineProperty(Element.prototype, "innerHTML", {
          configurable: true,
          enumerable: innerDesc.enumerable,
          get: innerDesc.get,
          set: function (htmlStr) {
            innerDesc.set.call(this, htmlStr);
            scanSubtree(this);
          }
        });
      }
    } catch (_) {}

    try {
      var outerDesc = Object.getOwnPropertyDescriptor(Element.prototype, "outerHTML");
      if (outerDesc && outerDesc.configurable && typeof outerDesc.set === "function") {
        Object.defineProperty(Element.prototype, "outerHTML", {
          configurable: true,
          enumerable: outerDesc.enumerable,
          get: outerDesc.get,
          set: function (htmlStr) {
            var parent = this.parentElement;
            outerDesc.set.call(this, htmlStr);
            if (parent) scanSubtree(parent);
          }
        });
      }
    } catch (_) {}

    try {
      var origInsertAdj = Element.prototype.insertAdjacentHTML;
      if (typeof origInsertAdj === "function") {
        Element.prototype.insertAdjacentHTML = function (position, text) {
          var res = origInsertAdj.call(this, position, text);
          var posLow = String(position || "").toLowerCase();
          var targetRoot = (posLow === "beforebegin" || posLow === "afterend") ? (this.parentElement || this) : this;
          scanSubtree(targetRoot);
          return res;
        };
      }
    } catch (_) {}

    if (typeof MutationObserver === "function") {
      try {
        var obsOpts = {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["src", "srcset", "poster"]
        };
        var obsDisposed = false;
        var obs = new MutationObserver(function (mutations) {
          for (var i = 0; i < mutations.length; i++) {
            var m = mutations[i];
            if (m.type === "attributes") {
              patchElementMedia(m.target, m.attributeName || null);
            } else if (m.addedNodes) {
              for (var j = 0; j < m.addedNodes.length; j++) {
                scanSubtree(m.addedNodes[j]);
              }
            }
          }
        });
        var startObs = function () {
          if (obsDisposed || !document.documentElement) return;
          try { obs.observe(document.documentElement, obsOpts); } catch (_) {}
        };
        var stopObs = function () {
          try { obs.disconnect(); } catch (_) {}
        };
        if (!document.hidden) {
          startObs();
        }
        if (typeof document.addEventListener === "function") {
          document.addEventListener("visibilitychange", function () {
            if (obsDisposed) return;
            if (document.hidden) {
              stopObs();
            } else {
              startObs();
              if (document.body) scanSubtree(document.body);
            }
          });
        }
        var disposeObs = function () {
          obsDisposed = true;
          stopObs();
        };
        window.addEventListener("pagehide", disposeObs);
      } catch (_) {}
    }
    if (canResolveFromParent && typeof document !== "undefined") {
      if (document.readyState === "loading" && typeof document.addEventListener === "function") {
        document.addEventListener("DOMContentLoaded", function () {
          if (document.body) scanSubtree(document.body);
        });
      } else if (document.body) {
        scanSubtree(document.body);
      }
    }
  }

  if (typeof window.fetch === "function") {
    var origFetch = window.fetch.bind(window);
    window.fetch = function (input, init) {
      var reqUrl = typeof input === "string"
        ? input
        : (input && typeof input.href === "string" ? input.href : (input && typeof input.url === "string" ? input.url : ""));
      var textAsset = lookupFromMap(cfg.texts, textIdx, reqUrl, true);
      if (textAsset) {
        return Promise.resolve(new Response(textAsset.content, {
          status: 200,
          headers: { "Content-Type": textAsset.mime }
        }));
      }
      var dataUrl = resolveUrl(reqUrl);
      if (dataUrl) {
        return origFetch(dataUrl, init);
      }
      return origFetch(input, init);
    };
  }

  if (typeof XMLHttpRequest === "function") {
    var origXhrOpen = XMLHttpRequest.prototype.open;
    var origXhrSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__studioReqUrl = url;
      return origXhrOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var textAsset = lookupFromMap(cfg.texts, textIdx, this.__studioReqUrl, true);
      if (textAsset) {
        var xhr = this;
        var respVal = textAsset.content;
        if (xhr.responseType === "json") {
          try { respVal = JSON.parse(String(textAsset.content || "").replace(/^\\uFEFF/, "")); } catch (_) { respVal = null; }
        }
        Promise.resolve().then(function () {
          try {
            Object.defineProperty(xhr, "readyState", { configurable: true, value: 4 });
            Object.defineProperty(xhr, "status", { configurable: true, value: 200 });
            Object.defineProperty(xhr, "responseText", { configurable: true, value: textAsset.content });
            Object.defineProperty(xhr, "response", { configurable: true, value: respVal });
          } catch (_) {}
          try { xhr.dispatchEvent(new Event("readystatechange")); } catch (_) {
            if (typeof xhr.onreadystatechange === "function") xhr.onreadystatechange();
          }
          try { xhr.dispatchEvent(new Event("load")); } catch (_) {
            if (typeof xhr.onload === "function") xhr.onload();
          }
          try { xhr.dispatchEvent(new Event("loadend")); } catch (_) {}
        });
        return;
      }
      var dataUrl = resolveUrl(this.__studioReqUrl);
      if (dataUrl) {
        var prevRespType = this.responseType;
        origXhrOpen.call(this, "GET", dataUrl, true);
        try { if (prevRespType) this.responseType = prevRespType; } catch (_) {}
      }
      return origXhrSend.apply(this, arguments);
    };
  }
})();
</script>`;
}

/**
 * Extrae posibles rutas locales a imágenes, media o datos JSON referenciadas dentro de archivos JS/TS/JSON
 * para asegurar su descarga bajo demanda en proyectos lazy de GitHub antes de construir la vista previa.
 */
export function extractTextAssetPaths(entryPath, rawText, allFiles = [], options = {}) {
  if (!rawText || typeof rawText !== "string") return [];
  const dir = getParentFolder(entryPath);
  const htmlBaseDir = typeof options?.htmlBaseDir === "string" ? normalizePath(options.htmlBaseDir) : "";
  const paths = new Set();

  const knownByBase = new Map();
  if (Array.isArray(allFiles)) {
    for (const f of allFiles) {
      if (!f || !f.path) continue;
      const clean = normalizePath(f.path);
      const base = normalizeNfc(clean.split("/").pop() || "").toLowerCase();
      if (!base) continue;
      const entry = { clean, lower: normalizeNfc(clean).toLowerCase() };
      if (!knownByBase.has(base)) {
        knownByBase.set(base, [entry]);
      } else {
        knownByBase.get(base).push(entry);
      }
    }
  }

  let match;
  TEXT_REFERENCED_ASSET_RE.lastIndex = 0;
  while ((match = TEXT_REFERENCED_ASSET_RE.exec(rawText)) !== null) {
    const rawRef = match[2];
    if (!rawRef || rawRef.includes("${")) continue;
    const trimmed = rawRef.trim().split("?")[0].split("#")[0];
    if (!trimmed || /^(https?:|data:|blob:|\/\/|#)/i.test(trimmed)) continue;

    const candidates = [trimmed.replace(/\\/g, "/")];
    const decoded = decodePreviewPathRef(rawRef);
    if (decoded && decoded !== candidates[0]) {
      candidates.push(decoded);
    }
    for (const clean of candidates) {
      const resolved = resolveRelativePath(dir, clean);
      if (resolved) paths.add(resolved);
      if (htmlBaseDir && htmlBaseDir !== dir) {
        const htmlResolved = resolveRelativePath(htmlBaseDir, clean);
        if (htmlResolved) paths.add(htmlResolved);
      }
      const rootClean = normalizePath(clean);
      if (rootClean) {
        paths.add(rootClean);
        paths.add(`public/${rootClean}`);
        paths.add(`static/${rootClean}`);
      }
      const rootLower = normalizeNfc(rootClean).toLowerCase();
      const baseName = rootLower.split("/").pop();
      const sameBase = baseName ? knownByBase.get(baseName) : null;
      if (sameBase && sameBase.length > 0) {
        const suffixMatches = [];
        for (const cand of sameBase) {
          if (cand.lower === rootLower || cand.lower.endsWith(`/${rootLower}`)) {
            suffixMatches.push(cand.clean);
          }
        }
        if (suffixMatches.length > 0) {
          suffixMatches.sort((a, b) => a.length - b.length);
          for (const matchedPath of suffixMatches.slice(0, 16)) {
            paths.add(matchedPath);
          }
        } else if (sameBase.length === 1) {
          paths.add(sameBase[0].clean);
        }
      }
    }
  }

  return Array.from(paths);
}
