/**
 * Empaquetador de documentos HTML con inlining de CSS, módulos ES/TS/JSX, medios y puente de consola.
 */

import { normalizePath } from "../storage/workspaceDb.js";
import { transpileTypeScriptAndJsx } from "./tsTranspiler.js";
import {
  HTML_EXTENSIONS,
  JS_EXTENSIONS,
  CSS_EXTENSIONS,
  PYTHON_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  SQL_EXTENSIONS,
  C_EXTENSIONS,
  CPP_EXTENSIONS,
  RUST_EXTENSIONS,
  GO_EXTENSIONS,
  JAVA_EXTENSIONS,
  CSHARP_EXTENSIONS,
  TS_EXTENSIONS,
  MAX_PREVIEW_ASSET_BYTES,
  MAX_TOTAL_INLINED_CSS,
  IGNORED_PREVIEW_DIRS,
  getFileExtension,
  getParentFolder,
  resolveRelativePath,
  escapeAttr,
  decodeHtmlEntities,
  scanHtmlCommentEnd
} from "./previewUtils.js";
import {
  buildExactModuleMap,
  inspectModuleUsage,
  hasRelativeDepsInUsage,
  extractModuleDependencyPaths,
  buildVirtualModuleBundle,
  formatVirtualModuleExecution
} from "./moduleBundler.js";
import { buildStandalonePythonPreview } from "./pythonRunner.js";
import {
  buildMarkdownPreview,
  renderMarkdownDocumentHtml,
  formatMdInline
} from "./markdownPreview.js";
import {
  IMAGE_EXTENSIONS,
  escapeCloseStyle,
  escapeCloseScript,
  filterFolderScopeFiles,
  buildWorkspaceAssetMap,
  extractReferencedAssetPaths,
  parseCssImportConditions,
  wrapCssWithConditions,
  extractCssImportPaths,
  createProjectAssetHelpers,
  getMediaMimeType,
  buildRuntimeAssetsBridgeScript,
  extractTextAssetPaths,
  parseSrcsetAttribute,
  isSensitivePreviewAssetPath,
  readOpenTagAttr,
  normalizeProtocolRelativeUrl
} from "./html/assetResolver.js";
import {
  getSavedPreviewHtml,
  savePreviewHtml,
  findBestHtmlEntrypoint,
  findTargetHtmlFile,
  findSiblingHtmlInSameFolder
} from "./html/entrypointResolver.js";
import {
  buildConsoleBridgeScript,
  rewriteProgrammaticNavigation,
  countLineNumberAtOffset,
  countCodeLines,
  extractVirtualModuleLineEntries,
  injectSrcdocLineMap
} from "./html/consoleBridge.js";
import {
  buildStandaloneTsPreview,
  buildStandaloneJsPreview,
  buildStandaloneImagePreview
} from "./html/standalonePreviews.js";

export {
  HTML_EXTENSIONS,
  JS_EXTENSIONS,
  CSS_EXTENSIONS,
  PYTHON_EXTENSIONS,
  MARKDOWN_EXTENSIONS,
  SQL_EXTENSIONS,
  C_EXTENSIONS,
  CPP_EXTENSIONS,
  RUST_EXTENSIONS,
  GO_EXTENSIONS,
  JAVA_EXTENSIONS,
  CSHARP_EXTENSIONS,
  TS_EXTENSIONS,
  MAX_PREVIEW_ASSET_BYTES,
  MAX_TOTAL_INLINED_CSS,
  IGNORED_PREVIEW_DIRS,
  IMAGE_EXTENSIONS,
  getFileExtension,
  getParentFolder,
  resolveRelativePath,
  escapeAttr,
  extractModuleDependencyPaths,
  buildStandalonePythonPreview,
  buildMarkdownPreview,
  renderMarkdownDocumentHtml,
  formatMdInline,
  filterFolderScopeFiles,
  buildWorkspaceAssetMap,
  extractReferencedAssetPaths,
  parseCssImportConditions,
  wrapCssWithConditions,
  extractCssImportPaths,
  extractTextAssetPaths,
  createProjectAssetHelpers,
  isSensitivePreviewAssetPath,
  getSavedPreviewHtml,
  savePreviewHtml,
  findBestHtmlEntrypoint,
  findTargetHtmlFile,
  findSiblingHtmlInSameFolder,
  buildConsoleBridgeScript,
  buildStandaloneTsPreview,
  buildStandaloneJsPreview,
  buildStandaloneImagePreview
};

const SCRIPT_REGEX_KEYWORDS = new Set([
  "return",
  "throw",
  "case",
  "default",
  "delete",
  "void",
  "typeof",
  "await",
  "yield",
  "in",
  "instanceof",
  "of",
  "new",
  "else",
  "do"
]);

function scanScriptOpenTagEnd(src, fromIdx) {
  let p = fromIdx;
  let quote = null;
  while (p < src.length) {
    const ch = src[p];
    if (quote) {
      if (ch === quote) quote = null;
      p += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      p += 1;
      continue;
    }
    if (ch === ">") return p;
    p += 1;
  }
  return -1;
}

function scanScriptCloseTag(src, bodyStart, isJsLike) {
  if (!isJsLike) {
    const rest = src.slice(bodyStart);
    const m = /<\/script(?:[\s/][^>]*)?>/i.exec(rest);
    if (!m) return null;
    return { bodyEnd: bodyStart + m.index, tagEnd: bodyStart + m.index + m[0].length };
  }

  let p = bodyStart;
  let lastSig = { kind: "start", value: "" };
  const tplDepthStack = [];

  const skipQuoted = (start, q) => {
    let j = start + 1;
    while (j < src.length) {
      if (src[j] === "\\") {
        j += 2;
        continue;
      }
      if (src[j] === q) return j + 1;
      j += 1;
    }
    return src.length;
  };

  const canRegex = () => {
    if (lastSig.kind === "start") return true;
    if (lastSig.kind === "op") return lastSig.value !== "++" && lastSig.value !== "--";
    if (lastSig.kind === "ident") return SCRIPT_REGEX_KEYWORDS.has(lastSig.value);
    return false;
  };

  const skipRegex = (start) => {
    let j = start + 1;
    let inClass = false;
    while (j < src.length) {
      const rc = src[j];
      if (rc === "\\") {
        j += 2;
        continue;
      }
      if (rc === "[") inClass = true;
      else if (rc === "]") inClass = false;
      else if (rc === "/" && !inClass) {
        j += 1;
        break;
      } else if (rc === "\n") {
        break;
      }
      j += 1;
    }
    while (j < src.length && /[a-z]/i.test(src[j])) j += 1;
    return j;
  };

  while (p < src.length) {
    if (tplDepthStack.length > 0 && tplDepthStack[tplDepthStack.length - 1] === 0) {
      const tc = src[p];
      if (tc === "\\") {
        p += 2;
        continue;
      }
      if (tc === "`") {
        tplDepthStack.pop();
        lastSig = { kind: "literal", value: "`" };
        p += 1;
        continue;
      }
      if (tc === "$" && src[p + 1] === "{") {
        tplDepthStack[tplDepthStack.length - 1] = 1;
        lastSig = { kind: "op", value: "{" };
        p += 2;
        continue;
      }
      p += 1;
      continue;
    }

    const ch = src[p];
    if (ch === "<" && src[p + 1] === "/" && tplDepthStack.length === 0) {
      const closeMatch = /^<\/script(?:[\s/][^>]*)?>/i.exec(src.slice(p, Math.min(src.length, p + 256)));
      if (closeMatch) {
        return { bodyEnd: p, tagEnd: p + closeMatch[0].length };
      }
    }

    if (/\s/.test(ch)) {
      p += 1;
      continue;
    }
    if (ch === "/" && src[p + 1] === "/") {
      const nl = src.indexOf("\n", p + 2);
      p = nl === -1 ? src.length : nl + 1;
      continue;
    }
    if (ch === "/" && src[p + 1] === "*") {
      const endC = src.indexOf("*/", p + 2);
      p = endC === -1 ? src.length : endC + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      p = skipQuoted(p, ch);
      lastSig = { kind: "literal", value: ch };
      continue;
    }
    if (ch === "`") {
      tplDepthStack.push(0);
      p += 1;
      continue;
    }
    if (ch === "/" && canRegex()) {
      p = skipRegex(p);
      lastSig = { kind: "literal", value: "/" };
      continue;
    }
    if (ch === "{") {
      if (tplDepthStack.length > 0) {
        tplDepthStack[tplDepthStack.length - 1] += 1;
      }
      lastSig = { kind: "op", value: "{" };
      p += 1;
      continue;
    }
    if (ch === "}") {
      if (tplDepthStack.length > 0) {
        tplDepthStack[tplDepthStack.length - 1] -= 1;
      }
      lastSig = { kind: "close", value: "}" };
      p += 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = p + 1;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
      lastSig = { kind: "ident", value: src.slice(p, j) };
      p = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = p + 1;
      while (j < src.length && /[0-9A-Za-z._]/.test(src[j])) j += 1;
      lastSig = { kind: "literal", value: "0" };
      p = j;
      continue;
    }
    if (ch === ")" || ch === "]") {
      lastSig = { kind: "close", value: ch };
      p += 1;
    } else if ((ch === "+" && src[p + 1] === "+") || (ch === "-" && src[p + 1] === "-")) {
      lastSig = { kind: "op", value: ch + ch };
      p += 2;
    } else {
      lastSig = { kind: "op", value: ch };
      p += 1;
    }
  }
  return null;
}

function readHtmlAttr(attrs, attrName) {
  const re = new RegExp("(?:^|\\s)" + attrName + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s\"'=<>\\x60]+))", "i");
  const m = String(attrs || "").match(re);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? "";
}

function maskHtmlComments(html, seedPrefix) {
  const input = String(html || "");
  const comments = [];
  const prefix = `${seedPrefix}CMT_`;
  const chunks = [];
  let cursor = 0;
  const len = input.length;

  while (cursor < len) {
    const lt = input.indexOf("<", cursor);
    if (lt === -1) break;

    if (input.startsWith("<!--", lt)) {
      const endPos = scanHtmlCommentEnd(input, lt);
      const idx = comments.length;
      comments.push(input.slice(lt, endPos));
      chunks.push(input.slice(cursor, lt), `${prefix}${idx}__`);
      cursor = endPos;
      continue;
    }

    const rawTagMatch = /^<(style|textarea|title|xmp|script)(?=[\s/>])/i.exec(input.slice(lt, lt + 12));
    if (rawTagMatch) {
      const tagName = rawTagMatch[1].toLowerCase();
      const openEnd = scanScriptOpenTagEnd(input, lt + 1 + tagName.length);
      if (openEnd === -1) {
        chunks.push(input.slice(cursor, lt + 1));
        cursor = lt + 1;
        continue;
      }
      const closeRe = new RegExp(`<\\/${tagName}(?:[\\s/][^>]*)?>`, "i");
      const closeMatch = closeRe.exec(input.slice(openEnd + 1));
      const nextPos = closeMatch ? openEnd + 1 + closeMatch.index + closeMatch[0].length : len;
      chunks.push(input.slice(cursor, nextPos));
      cursor = nextPos;
      continue;
    }

    if (/^<[a-zA-Z!/]/.test(input.slice(lt, lt + 2))) {
      const tagEnd = scanScriptOpenTagEnd(input, lt + 1);
      const nextPos = tagEnd === -1 ? lt + 1 : tagEnd + 1;
      chunks.push(input.slice(cursor, nextPos));
      cursor = nextPos;
      continue;
    }

    chunks.push(input.slice(cursor, lt + 1));
    cursor = lt + 1;
  }

  chunks.push(input.slice(cursor));
  return { maskedHtml: chunks.join(""), comments, prefix };
}

function generateMaskPrefixSeed() {
  try {
    if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(12);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    /* fallback sin WebCrypto */
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

function maskHtmlScripts(src, extraContents = []) {
  const collides = (candidate) => {
    if (src.includes(candidate)) return true;
    for (const extra of extraContents) {
      if (typeof extra === "string" && extra.includes(candidate)) return true;
    }
    return false;
  };
  let prefix = `__STUDIO_SCRIPT_MASK_${generateMaskPrefixSeed()}_`;
  while (collides(prefix)) {
    prefix = `__STUDIO_SCRIPT_MASK_${generateMaskPrefixSeed()}_X_`;
  }

  const entries = [];
  const chunks = [];
  let cursor = 0;

  while (cursor < src.length) {
    const ltIdx = src.indexOf("<", cursor);
    if (ltIdx === -1) break;

    if (src.startsWith("<!--", ltIdx)) {
      const nextPos = scanHtmlCommentEnd(src, ltIdx);
      chunks.push(src.slice(cursor, nextPos));
      cursor = nextPos;
      continue;
    }

    if (/^<script(?=[\s/>])/i.test(src.slice(ltIdx, ltIdx + 9))) {
      const openEnd = scanScriptOpenTagEnd(src, ltIdx + 7);
      if (openEnd === -1) break;

      const attrs = src.slice(ltIdx + 7, openEnd);
      const bodyStart = openEnd + 1;
      const srcAttr = readHtmlAttr(attrs, "src");
      const hasSrc = Boolean(srcAttr && srcAttr.trim());
      const typeRaw = readHtmlAttr(attrs, "type");
      const typeVal = typeRaw ? typeRaw.trim().toLowerCase() : "";
      const isJsLike =
        !hasSrc &&
        (!typeVal ||
          typeVal === "module" ||
          typeVal === "text/javascript" ||
          typeVal === "application/javascript" ||
          typeVal === "text/typescript" ||
          typeVal === "application/typescript" ||
          typeVal === "text/tsx" ||
          typeVal === "text/jsx" ||
          typeVal === "text/babel");

      const closeRes = scanScriptCloseTag(src, bodyStart, isJsLike);
      if (!closeRes) break;

      const idx = entries.length;
      entries.push({
        fullTag: src.slice(ltIdx, closeRes.tagEnd),
        attrs,
        inlineCode: src.slice(bodyStart, closeRes.bodyEnd),
        bodyStartLine: countLineNumberAtOffset(src, bodyStart)
      });
      chunks.push(src.slice(cursor, ltIdx), `${prefix}${idx}__`);
      cursor = closeRes.tagEnd;
      continue;
    }

    // Saltar etiquetas HTML normales respetando comillas para no confundir "<!--" ni "<script>" en atributos
    if (/^<[a-zA-Z!/]/.test(src.slice(ltIdx, ltIdx + 2))) {
      const tagEnd = scanScriptOpenTagEnd(src, ltIdx + 1);
      if (tagEnd === -1) {
        chunks.push(src.slice(cursor, ltIdx + 1));
        cursor = ltIdx + 1;
      } else {
        chunks.push(src.slice(cursor, tagEnd + 1));
        cursor = tagEnd + 1;
      }
      continue;
    }

    chunks.push(src.slice(cursor, ltIdx + 1));
    cursor = ltIdx + 1;
  }

  chunks.push(src.slice(cursor));
  return { maskedHtml: chunks.join(""), entries, prefix };
}

function replaceTagAttrsQuoteAware(tagSource, targetAttrSet, transformFn) {
  const len = tagSource.length;
  let i = 1;
  while (i < len && !/[\s/>]/.test(tagSource[i])) i += 1;
  const chunks = [];
  let lastCopied = 0;
  let changed = false;

  while (i < len) {
    while (i < len && (tagSource[i] === "/" || /\s/.test(tagSource[i]))) i += 1;
    if (i >= len || tagSource[i] === ">") break;
    const nameStart = i;
    while (i < len && !/[\s=/>"']/.test(tagSource[i])) i += 1;
    const rawName = tagSource.slice(nameStart, i);
    const nameLower = rawName.toLowerCase();
    if (!nameLower) {
      i += 1;
      continue;
    }
    while (i < len && /\s/.test(tagSource[i])) i += 1;
    let hasValue = false;
    let val = "";
    let quote = "";
    const attrEndBeforeVal = i;
    if (i < len && tagSource[i] === "=") {
      hasValue = true;
      i += 1;
      while (i < len && /\s/.test(tagSource[i])) i += 1;
      if (i < len && (tagSource[i] === '"' || tagSource[i] === "'")) {
        quote = tagSource[i];
        i += 1;
        const valStart = i;
        while (i < len && tagSource[i] !== quote) i += 1;
        val = tagSource.slice(valStart, i);
        if (i < len && tagSource[i] === quote) i += 1;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(tagSource[i])) {
          if (tagSource[i] === "/" && i + 1 < len && tagSource[i + 1] === ">") break;
          i += 1;
        }
        val = tagSource.slice(valStart, i);
      }
    }
    const attrEnd = hasValue ? i : attrEndBeforeVal;
    if (hasValue && targetAttrSet.has(nameLower)) {
      const replacement = transformFn(nameLower, val, quote, rawName);
      if (replacement === REMOVE_HTML_ATTR) {
        let sliceStart = nameStart;
        if (sliceStart > lastCopied && /\s/.test(tagSource[sliceStart - 1])) {
          sliceStart -= 1;
        }
        chunks.push(tagSource.slice(lastCopied, sliceStart));
        lastCopied = attrEnd;
        changed = true;
      } else if (replacement !== null && replacement !== undefined) {
        const outName = typeof replacement === "object" && replacement.name ? replacement.name : rawName;
        const outVal = typeof replacement === "object" ? replacement.value : replacement;
        const outQuote = typeof replacement === "object" && replacement.quote ? replacement.quote : (quote || '"');
        if (outVal !== val || outName !== rawName) {
          chunks.push(tagSource.slice(lastCopied, nameStart), `${outName}=${outQuote}${outVal}${outQuote}`);
          lastCopied = attrEnd;
          changed = true;
        }
      }
    }
  }

  if (!changed) return tagSource;
  chunks.push(tagSource.slice(lastCopied));
  return chunks.join("");
}

function replaceHtmlOpenTags(src, tagNamesSet, replacer) {
  const input = String(src || "");
  const out = [];
  let cursor = 0;
  const len = input.length;

  while (cursor < len) {
    const lt = input.indexOf("<", cursor);
    if (lt === -1) {
      out.push(input.slice(cursor));
      break;
    }
    if (lt > cursor) {
      out.push(input.slice(cursor, lt));
    }
    const nextCh = input[lt + 1] || "";
    if (!/[a-zA-Z]/.test(nextCh)) {
      out.push("<");
      cursor = lt + 1;
      continue;
    }
    let nameEnd = lt + 2;
    while (nameEnd < len && /[a-zA-Z0-9:-]/.test(input[nameEnd])) nameEnd += 1;
    const tagLower = input.slice(lt + 1, nameEnd).toLowerCase();
    const afterName = input[nameEnd] || "";
    if (!tagNamesSet.has(tagLower) || (afterName && !/[\s/>]/.test(afterName))) {
      out.push(input.slice(lt, nameEnd));
      cursor = nameEnd;
      continue;
    }
    const tagEnd = scanScriptOpenTagEnd(input, nameEnd);
    if (tagEnd === -1) {
      out.push(input.slice(lt));
      break;
    }
    const fullTag = input.slice(lt, tagEnd + 1);
    out.push(replacer(fullTag, tagLower));
    cursor = tagEnd + 1;
  }

  return out.join("");
}

const REMOVE_HTML_ATTR = Symbol("REMOVE_HTML_ATTR");

function removeTagAttrQuoteAware(attrs, attrName) {
  const fakeTag = `<script ${String(attrs || "")}>`;
  const target = new Set([String(attrName || "").toLowerCase()]);
  const cleanedTag = replaceTagAttrsQuoteAware(fakeTag, target, () => REMOVE_HTML_ATTR);
  return cleanedTag.slice(7, -1).trim();
}

/**
 * Inserta un fragmento HTML al inicio del `<head>` siguiendo las reglas HTML5
 * `initial` -> `before html` -> `before head` (respetuoso con comillas en atributos,
 * sin inyectar nunca dentro de atributos, `<template>`, `<style>` ni tras etiquetas que fuerzan `<body>`).
 */
function injectAfterHeadOpen(src, snippet, commentMaskPrefix = "") {
  const input = String(src || "");
  const len = input.length;
  let cursor = 0;
  let insertPos = 0;
  let seenHtml = false;

  while (cursor < len) {
    // Saltar espacios en blanco
    while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
    if (cursor >= len) break;

    // Saltar placeholders de comentarios enmascarados
    if (commentMaskPrefix && input.startsWith(commentMaskPrefix, cursor)) {
      const endMask = input.indexOf("__", cursor + commentMaskPrefix.length);
      if (endMask !== -1) {
        cursor = endMask + 2;
        continue;
      }
    }

    if (input[cursor] !== "<") {
      // Texto no blanco en estado `before head` fuerza `<body>` en HTML5: insertar antes del texto
      break;
    }

    if (input.startsWith("<!--", cursor)) {
      cursor = scanHtmlCommentEnd(input, cursor);
      continue;
    }

    if (/^<!doctype(?=[\s>])/i.test(input.slice(cursor, cursor + 12))) {
      const endDoc = scanScriptOpenTagEnd(input, cursor + 9);
      if (endDoc === -1) break;
      cursor = endDoc + 1;
      if (!seenHtml) insertPos = cursor;
      continue;
    }

    if (input.startsWith("<?", cursor)) {
      // En HTML5 §13.2.5.41, `<?...` entra en bogus comment state y termina en el primer `>`
      const endBogus = input.indexOf(">", cursor + 2);
      cursor = endBogus === -1 ? len : endBogus + 1;
      continue;
    }

    const headSlice = input.slice(cursor, cursor + 9).toLowerCase();
    if (!seenHtml && /^<html(?=[\s/>])/.test(headSlice)) {
      const htmlEnd = scanScriptOpenTagEnd(input, cursor + 5);
      if (htmlEnd === -1) break;
      seenHtml = true;
      cursor = htmlEnd + 1;
      insertPos = cursor;
      continue;
    }

    if (/^<head(?=[\s/>])/.test(headSlice)) {
      const headOpenEnd = scanScriptOpenTagEnd(input, cursor + 5);
      if (headOpenEnd !== -1) {
        return `${input.slice(0, headOpenEnd + 1)}\n${snippet}${input.slice(headOpenEnd + 1)}`;
      }
      break;
    }

    // Elementos válidos en `<head>` que no fuerzan `<body>` ni `<template>`:
    // saltar `<style>...</style>` y `<title>...</title>` completos sin coincidir con `<head>` en su contenido
    const headRawMatch = /^<(style|title)(?=[\s/>])/i.exec(headSlice);
    if (headRawMatch) {
      const tagName = headRawMatch[1].toLowerCase();
      const openEnd = scanScriptOpenTagEnd(input, cursor + 1 + tagName.length);
      if (openEnd === -1) break;
      const closeRe = new RegExp(`<\\/${tagName}(?:[\\s/][^>]*)?>`, "i");
      const closeMatch = closeRe.exec(input.slice(openEnd + 1));
      cursor = closeMatch ? openEnd + 1 + closeMatch.index + closeMatch[0].length : len;
      continue;
    }
    if (/^<(?:meta|link)(?=[\s/>])/.test(headSlice)) {
      const voidEnd = scanScriptOpenTagEnd(input, cursor + 5);
      if (voidEnd === -1) break;
      cursor = voidEnd + 1;
      continue;
    }

    // Cualquier otra etiqueta (`<div title="<head>">`, `<p>`, `<template>`, `<script>`, `<body>`, etc.)
    // cierra `before head`: inyectar en `insertPos` (tras `<html>` o `<!DOCTYPE>` o al inicio)
    // para que HTML5 ubique `<meta http-equiv="Content-Security-Policy">` dentro del `<head>` real.
    break;
  }

  if (insertPos > 0) {
    return `${input.slice(0, insertPos)}\n${snippet}\n${input.slice(insertPos)}`;
  }
  return `${snippet}\n${input}`;
}

/**
 * Localiza el índice del cierre `</body>` real (fuera de comentarios, atributos con comillas,
 * bloques rawtext `<style>`/`<textarea>`/`<title>`/`<script>` y `<template>`).
 */
function findClosingBodyTagIndex(src) {
  const input = String(src || "");
  const len = input.length;
  let cursor = 0;
  let templateDepth = 0;

  while (cursor < len) {
    const lt = input.indexOf("<", cursor);
    if (lt === -1) return -1;

    if (input.startsWith("<!--", lt)) {
      cursor = scanHtmlCommentEnd(input, lt);
      continue;
    }

    const sliceLower = input.slice(lt, lt + 14).toLowerCase();
    if (/^<\/body(?=[\s>])/.test(sliceLower)) {
      const closeEnd = scanScriptOpenTagEnd(input, lt + 6);
      if (closeEnd === -1) return -1;
      if (templateDepth === 0) {
        return lt;
      }
      cursor = closeEnd + 1;
      continue;
    }

    if (/^<template(?=[\s/>])/.test(sliceLower)) {
      const openEnd = scanScriptOpenTagEnd(input, lt + 9);
      if (openEnd === -1) return -1;
      if (input[openEnd - 1] !== "/") templateDepth += 1;
      cursor = openEnd + 1;
      continue;
    }
    if (/^<\/template(?=[\s>])/.test(sliceLower)) {
      const closeEnd = scanScriptOpenTagEnd(input, lt + 10);
      if (closeEnd === -1) return -1;
      if (templateDepth > 0) templateDepth -= 1;
      cursor = closeEnd + 1;
      continue;
    }

    const rawTagMatch = /^<(style|textarea|title|xmp|script)(?=[\s/>])/i.exec(sliceLower);
    if (rawTagMatch) {
      const tagName = rawTagMatch[1].toLowerCase();
      const openEnd = scanScriptOpenTagEnd(input, lt + 1 + tagName.length);
      if (openEnd === -1) return -1;
      const closeRe = new RegExp(`<\\/${tagName}(?:[\\s/][^>]*)?>`, "i");
      const closeMatch = closeRe.exec(input.slice(openEnd + 1));
      cursor = closeMatch ? openEnd + 1 + closeMatch.index + closeMatch[0].length : len;
      continue;
    }

    if (/^<[a-zA-Z!/]/.test(input.slice(lt, lt + 2))) {
      const tagEnd = scanScriptOpenTagEnd(input, lt + 1);
      cursor = tagEnd === -1 ? lt + 1 : tagEnd + 1;
      continue;
    }

    cursor = lt + 1;
  }

  return -1;
}

/**
 * Escáner respetuoso con comillas y entidades HTML para neutralizar `<meta http-equiv="refresh">`
 * (incluso ofuscados con entidades numéricas o `>` dentro de atributos) y etiquetas `<base>`.
 */
function stripDangerousMetaAndBaseTags(src) {
  const input = String(src || "");
  const out = [];
  let cursor = 0;
  const len = input.length;

  while (cursor < len) {
    const lt = input.indexOf("<", cursor);
    if (lt === -1) {
      out.push(input.slice(cursor));
      break;
    }
    if (lt > cursor) {
      out.push(input.slice(cursor, lt));
    }
    const headSlice = input.slice(lt, lt + 8).toLowerCase();
    const isMeta = /^<meta(?=[\s/>])/.test(headSlice);
    const isBase = /^<base(?=[\s/>])/.test(headSlice);
    if (!isMeta && !isBase) {
      out.push("<");
      cursor = lt + 1;
      continue;
    }
    const tagEnd = scanScriptOpenTagEnd(input, lt + 5);
    if (tagEnd === -1) {
      out.push(input.slice(lt));
      break;
    }
    const fullTag = input.slice(lt, tagEnd + 1);
    cursor = tagEnd + 1;
    if (isBase) {
      continue;
    }
    const rawHttpEquiv = readOpenTagAttr(fullTag, "http-equiv", { emptyBoolean: true });
    if (rawHttpEquiv !== null) {
      const normalizedEquiv = decodeHtmlEntities(rawHttpEquiv)
        .replace(/[\u0000-\u0020\u007f]+/g, "")
        .toLowerCase();
      if (normalizedEquiv === "refresh") {
        continue;
      }
    }
    out.push(fullTag);
  }
  return out.join("");
}

const HTML_PREVIEW_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' \'unsafe-eval\' \'wasm-unsafe-eval\' https: blob:; style-src \'unsafe-inline\' https: data: blob:; img-src data: blob: https:; media-src data: blob: https:; font-src data: blob: https:; connect-src https: data: blob:; worker-src blob:; base-uri \'none\'; object-src \'none\'; form-action \'none\';">';

export const HTML_PREVIEW_STRICT_OFFLINE_CSP_META =
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\' blob:; style-src \'unsafe-inline\' data: blob:; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src \'none\'; frame-src \'none\'; object-src \'none\'; base-uri \'none\'; form-action \'none\';">';

export function bundleHtmlWithFolderAssets(
  entryPath,
  rawHtml,
  fileMap,
  ensureJsFile = null,
  transformJs = (code) => code,
  ensureCssFile = null,
  allowParentTraversal = false,
  options = {}
) {
  let resolvedEnsureJsFile = ensureJsFile;
  let resolvedOptions = options && typeof options === "object" ? options : {};
  if (
    ensureJsFile &&
    typeof ensureJsFile === "object" &&
    !("path" in ensureJsFile) &&
    !("content" in ensureJsFile) &&
    ("strictOffline" in ensureJsFile ||
      "bridgeNonce" in ensureJsFile ||
      "maxRuntimeAssetChars" in ensureJsFile)
  ) {
    resolvedOptions = { ...ensureJsFile, ...resolvedOptions };
    resolvedEnsureJsFile = null;
  }
  ensureJsFile = resolvedEnsureJsFile;
  options = resolvedOptions;
  const selectedCspMeta = options?.strictOffline === true
    ? HTML_PREVIEW_STRICT_OFFLINE_CSP_META
    : HTML_PREVIEW_CSP_META;
  const baseTransformJs = typeof transformJs === "function" ? transformJs : (code) => code;
  const safeTransformJs = (code, isModule) => baseTransformJs(rewriteProgrammaticNavigation(code), isModule);

  // Recopilar textos de CSS/assets para garantizar que el prefijo de máscara no colisione con ningún recurso inlineado
  const maskExtraContents = [];
  if (fileMap instanceof Map) {
    for (const entry of fileMap.values()) {
      if (entry && typeof entry.content === "string" && entry.content.includes("__STUDIO_SCRIPT_MASK_")) {
        maskExtraContents.push(entry.content);
      }
    }
  }
  if (ensureCssFile && typeof ensureCssFile.content === "string") {
    maskExtraContents.push(ensureCssFile.content);
  }
  if (ensureJsFile && typeof ensureJsFile.content === "string") {
    maskExtraContents.push(ensureJsFile.content);
  }

  // Enmascarar <script>...</script> y <!-- ... --> antes de leer <base> o transformar etiquetas HTML
  const { maskedHtml: scriptMaskedHtml, entries: scriptEntries, prefix: scriptMaskPrefix } = maskHtmlScripts(
    rawHtml,
    maskExtraContents
  );
  const { maskedHtml, comments: htmlComments, prefix: commentMaskPrefix } = maskHtmlComments(scriptMaskedHtml, scriptMaskPrefix);

  const scopeDir = getParentFolder(entryPath);
  let assetBaseDir = scopeDir;
  const baseOpenIdx = maskedHtml.search(/<base(?=[\s/>])/i);
  if (baseOpenIdx !== -1) {
    const baseTagEnd = scanScriptOpenTagEnd(maskedHtml, baseOpenIdx + 5);
    const rawBaseTag = baseTagEnd !== -1 ? maskedHtml.slice(baseOpenIdx, baseTagEnd + 1) : "";
    const rawBaseHref = rawBaseTag ? readOpenTagAttr(rawBaseTag, "href") : null;
    if (rawBaseHref != null) {
      const trimmedBase = decodeHtmlEntities(rawBaseHref).trim();
      if (trimmedBase && !/^(?:https?:)?\/\//i.test(trimmedBase)) {
        const cleanBase = trimmedBase.split("?")[0].split("#")[0];
        const candDir = cleanBase === "/"
          ? ""
          : cleanBase.startsWith("/")
            ? normalizePath(cleanBase.replace(/^\/+/, ""))
            : resolveRelativePath(scopeDir, cleanBase);
        if (allowParentTraversal || !scopeDir || candDir === scopeDir || candDir.startsWith(`${scopeDir}/`)) {
          assetBaseDir = candDir;
        }
      }
    }
  }
  const dir = assetBaseDir;

  const staticallyInlinedPaths = new Set();
  const {
    resolveEntryFromDir,
    buildEntryDataUrl,
    inlineCssUrls,
    inlineCssImports,
    getTotalInlinedCssBytes,
    addInlinedCssBytes
  } = createProjectAssetHelpers(scopeDir, fileMap, allowParentTraversal, {
    onAssetInlined: (entry) => {
      if (entry?.path) {
        staticallyInlinedPaths.add(normalizePath(entry.path));
      }
    }
  });

  const resolveRawEntry = (rawHref) => resolveEntryFromDir(rawHref, dir);

  const resolveAsset = (rawHref) => {
    let asset = resolveRawEntry(rawHref);
    if (!asset && typeof rawHref === "string") {
      const cleanRef = rawHref.trim().split("?")[0].split("#")[0];
      if (/\.(?:js|mjs|jsx)$/i.test(cleanRef)) {
        const stem = cleanRef.replace(/\.(?:js|mjs|jsx)$/i, "");
        const suffix = rawHref.trim().slice(cleanRef.length);
        for (const ext of [".ts", ".tsx", ".jsx"]) {
          const cand = resolveRawEntry(`${stem}${ext}${suffix}`);
          if (cand && cand.contentLoaded !== false && typeof cand.content === "string") {
            asset = cand;
            break;
          }
        }
      }
    }
    if (!asset || asset.contentLoaded === false || typeof asset.content !== "string") {
      return null;
    }
    return asset;
  };

  let inlinedActiveJs = false;
  let inlinedActiveCss = false;
  const deferredScripts = [];

  const inlineCssContextPath = dir ? `${dir}/__inline__.css` : entryPath;
  let html = maskedHtml.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_fullTag, attrs, cssBody) => {
    const safeCss = escapeCloseStyle(inlineCssImports(cssBody, inlineCssContextPath));
    return `<style${attrs}>${safeCss}</style>`;
  });

  const linkTagSet = new Set(["link"]);
  html = replaceHtmlOpenTags(html, linkTagSet, (tag) => {
    const rawRel = readOpenTagAttr(tag, "rel", { emptyBoolean: true });
    if (rawRel === null) return tag;
    const relTokens = decodeHtmlEntities(rawRel).trim().toLowerCase().split(/\s+/);
    if (!relTokens.includes("stylesheet")) return tag;
    const rawHref = readOpenTagAttr(tag, "href");
    if (!rawHref) return tag;
    const asset = resolveAsset(decodeHtmlEntities(rawHref));
    if (!asset) return tag;
    if (ensureCssFile && normalizePath(asset.path) === normalizePath(ensureCssFile.path)) {
      inlinedActiveCss = true;
    }

    if (asset.content.length > MAX_PREVIEW_ASSET_BYTES) {
      return `<!-- [Studio IDE]: stylesheet "${escapeAttr(asset.path)}" omitido: excede el límite de tamaño individual (${asset.content.length} bytes > ${MAX_PREVIEW_ASSET_BYTES} bytes) -->\n${tag}`;
    }

    if (getTotalInlinedCssBytes() + asset.content.length > MAX_TOTAL_INLINED_CSS) {
      return `<!-- [Studio IDE]: stylesheet "${escapeAttr(asset.path)}" omitido: presupuesto total de CSS superado -->\n${tag}`;
    }

    addInlinedCssBytes(asset.content.length);
    const safeCss = escapeCloseStyle(inlineCssImports(asset.content, asset.path));
    const mediaVal = readOpenTagAttr(tag, "media");
    const mediaAttr = mediaVal && mediaVal.trim() ? ` media="${escapeAttr(mediaVal.trim())}"` : "";
    return `<style${mediaAttr} data-source="${escapeAttr(asset.path)}">\n${safeCss}\n</style>`;
  });

  if (ensureCssFile && !inlinedActiveCss) {
    const cssPath = ensureCssFile.path || "style.css";
    const cssContent = typeof ensureCssFile.content === "string" ? ensureCssFile.content : "";
    if (cssContent.length > MAX_PREVIEW_ASSET_BYTES) {
      const warnTag = `<!-- [Studio IDE]: stylesheet "${escapeAttr(cssPath)}" omitido: excede el límite de tamaño individual (${cssContent.length} bytes > ${MAX_PREVIEW_ASSET_BYTES} bytes) -->`;
      html = injectAfterHeadOpen(html, warnTag, commentMaskPrefix);
    } else if (getTotalInlinedCssBytes() + cssContent.length > MAX_TOTAL_INLINED_CSS) {
      const warnTag = `<!-- [Studio IDE]: stylesheet "${escapeAttr(cssPath)}" omitido: presupuesto total de CSS superado -->`;
      html = injectAfterHeadOpen(html, warnTag, commentMaskPrefix);
    } else {
      addInlinedCssBytes(cssContent.length);
      const safeExtraCss = escapeCloseStyle(inlineCssImports(cssContent, cssPath));
      const styleTag = `<style data-source="${escapeAttr(cssPath)}">\n${safeExtraCss}\n</style>`;
      html = injectAfterHeadOpen(html, styleTag, commentMaskPrefix);
    }
  }

  let hasUnresolvedLocalMedia = false;
  function resolveEntryToDataUrl(rawUrl, baseDir = dir) {
    if (!rawUrl || typeof rawUrl !== "string") return null;
    const cleanUrl = decodeHtmlEntities(rawUrl).trim();
    if (!cleanUrl) return null;
    const protoHttps = normalizeProtocolRelativeUrl(cleanUrl);
    if (protoHttps) {
      return protoHttps;
    }
    if (/^(https?:|data:|blob:|#|\/\/)/i.test(cleanUrl)) return null;
    const entry = resolveEntryFromDir(cleanUrl, baseDir);
    const dataUrl = buildEntryDataUrl(entry, cleanUrl, getMediaMimeType);
    if (!dataUrl) {
      hasUnresolvedLocalMedia = true;
    }
    return dataUrl;
  }

  function inlineSrcsetString(rawSrcset, baseDir = dir) {
    if (!rawSrcset || typeof rawSrcset !== "string") return rawSrcset;
    return parseSrcsetAttribute(rawSrcset, (url) => resolveEntryToDataUrl(url, baseDir));
  }

  const mediaTagSet = new Set(["img", "source", "video", "audio", "link", "input", "image"]);
  const imgSrcAttrs = new Set(["src", "srcset"]);
  const videoAttrs = new Set(["src", "poster"]);
  const mediaSrcOnlyAttrs = new Set(["src"]);
  const linkHrefAttrs = new Set(["href"]);
  const svgImageHrefAttrs = new Set(["href", "xlink:href"]);

  html = replaceHtmlOpenTags(html, mediaTagSet, (fullTag, tagLower) => {
    if (tagLower === "img" || tagLower === "source") {
      return replaceTagAttrsQuoteAware(fullTag, imgSrcAttrs, (attrName, val) => {
        if (attrName === "src") {
          const dataUrl = resolveEntryToDataUrl(val);
          return dataUrl ? { value: dataUrl } : null;
        }
        const inlined = inlineSrcsetString(val);
        return inlined !== val ? { value: inlined } : null;
      });
    }
    if (tagLower === "video") {
      return replaceTagAttrsQuoteAware(fullTag, videoAttrs, (_attrName, val) => {
        const dataUrl = resolveEntryToDataUrl(val);
        return dataUrl ? { value: dataUrl } : null;
      });
    }
    if (tagLower === "audio") {
      return replaceTagAttrsQuoteAware(fullTag, mediaSrcOnlyAttrs, (_attrName, val) => {
        const dataUrl = resolveEntryToDataUrl(val);
        return dataUrl ? { value: dataUrl } : null;
      });
    }
    if (tagLower === "input") {
      const rawType = readOpenTagAttr(fullTag, "type");
      if (!rawType || decodeHtmlEntities(rawType).trim().toLowerCase() !== "image") {
        return fullTag;
      }
      return replaceTagAttrsQuoteAware(fullTag, mediaSrcOnlyAttrs, (_attrName, val) => {
        const dataUrl = resolveEntryToDataUrl(val);
        return dataUrl ? { value: dataUrl } : null;
      });
    }
    if (tagLower === "link") {
      const rawRel = readOpenTagAttr(fullTag, "rel");
      if (!rawRel) return fullTag;
      const normRel = decodeHtmlEntities(rawRel).trim().toLowerCase().replace(/\s+/g, " ");
      if (!/^(?:shortcut icon|icon|apple-touch-icon(?:-precomposed)?|mask-icon)$/.test(normRel)) {
        return fullTag;
      }
      return replaceTagAttrsQuoteAware(fullTag, linkHrefAttrs, (_attrName, val) => {
        const dataUrl = resolveEntryToDataUrl(val);
        return dataUrl ? { value: dataUrl } : null;
      });
    }
    if (tagLower === "image") {
      return replaceTagAttrsQuoteAware(fullTag, svgImageHrefAttrs, (_attrName, val) => {
        const dataUrl = resolveEntryToDataUrl(val);
        return dataUrl ? { name: "href", value: dataUrl } : null;
      });
    }
    return fullTag;
  });

  html = html.replace(/\bstyle\s*=\s*(["'])([\s\S]*?)\1/gi, (fullAttr, quote, styleBody) => {
    if (!styleBody || !/(?:url|image-set)\s*\(/i.test(styleBody)) return fullAttr;
    const decodedStyle = decodeHtmlEntities(styleBody);
    const inlined = inlineCssUrls(decodedStyle, dir);
    const safeInlined = quote === '"' ? inlined.replace(/"/g, "'") : inlined.replace(/'/g, '"');
    return `style=${quote}${safeInlined}${quote}`;
  });

  const exactModuleMap = buildExactModuleMap(fileMap);
  let inlineScriptCounter = 0;

  function compileScriptContent(rawCode, sourcePath, explicitType = "", isModule = false, pretranspiled = null) {
    let executable;
    if (typeof pretranspiled === "string") {
      executable = pretranspiled;
    } else {
      const ext = getFileExtension(sourcePath || "");
      const t = String(explicitType || "").trim().toLowerCase();
      const isTsOrJsxType =
        t === "text/typescript" ||
        t === "application/typescript" ||
        t === "text/tsx" ||
        t === "text/jsx" ||
        t === "text/babel";
      const needsTranspile = TS_EXTENSIONS.has(ext) || ext === "jsx" || isTsOrJsxType;
      executable = String(rawCode || "");
      if (needsTranspile) {
        const enableJsx = ext === "tsx" || ext === "jsx" || t === "text/tsx" || t === "text/jsx" || t === "text/babel";
        executable = transpileTypeScriptAndJsx(executable, {
          jsx: enableJsx,
          fileName: sourcePath || "inline.tsx"
        }).code;
      }
    }
    const rendered = safeTransformJs(executable, isModule);
    return escapeCloseScript(rendered);
  }

  function tryBundleLocalModules(rawCode, sourcePath, pretranspiled = null) {
    if (exactModuleMap.size === 0) return null;
    const ext = getFileExtension(sourcePath || "");
    let jsCode = typeof pretranspiled === "string" ? pretranspiled : String(rawCode || "");
    if (typeof pretranspiled !== "string" && (TS_EXTENSIONS.has(ext) || ext === "jsx")) {
      jsCode = transpileTypeScriptAndJsx(jsCode, {
        jsx: ext === "tsx" || ext === "jsx",
        fileName: sourcePath || "entry.tsx"
      }).code;
    }
    const usage = inspectModuleUsage(jsCode);
    if (!hasRelativeDepsInUsage(usage)) {
      return null;
    }
    const bundle = buildVirtualModuleBundle({
      entryPath: sourcePath,
      entryCode: rawCode,
      exactMap: exactModuleMap,
      transformJs: safeTransformJs,
      transformCss: (cssText, cssPath) => inlineCssImports(cssText, cssPath),
      allowParentTraversal,
      precompiledEntryCode: jsCode,
      precomputedEntryUsage: usage
    });
    return formatVirtualModuleExecution(bundle);
  }

  function makeScriptDesc(
    openTag,
    codeBody,
    closeTag,
    { filePath = "", origStartLine = 1, bundledCode = null, prependNewline = false } = {}
  ) {
    const htmlText = prependNewline
      ? `${openTag}\n${codeBody}\n${closeTag}`
      : `${openTag}${codeBody}${closeTag}`;
    return {
      htmlText,
      filePath,
      origStartLine,
      codeOffsetInTag: openTag.length + (prependNewline ? 1 : 0),
      lineCount: countCodeLines(codeBody),
      bundledCode
    };
  }

  function makeRawScriptDesc(htmlText) {
    return {
      htmlText,
      filePath: "",
      origStartLine: 1,
      codeOffsetInTag: 0,
      lineCount: 0,
      bundledCode: null
    };
  }

  function processScannedScript({ fullTag, attrs, inlineCode, bodyStartLine }) {
    const rawSrcAttr = readHtmlAttr(attrs, "src");
    const srcHref = rawSrcAttr ? rawSrcAttr.trim() : "";
    if (!srcHref) {
      const rawTypeAttr = readHtmlAttr(attrs, "type");
      const type = rawTypeAttr ? rawTypeAttr.trim().toLowerCase() : "";
      const isJsOrTs =
        !type ||
        type === "module" ||
        type === "text/javascript" ||
        type === "application/javascript" ||
        type === "text/typescript" ||
        type === "application/typescript" ||
        type === "text/tsx" ||
        type === "text/jsx" ||
        type === "text/babel";
      if (!isJsOrTs || !inlineCode.trim()) return makeRawScriptDesc(fullTag);
      const isMod = type === "module";
      const virtualExt =
        type === "text/tsx"
          ? "tsx"
          : type === "text/typescript" || type === "application/typescript"
            ? "ts"
            : type === "text/jsx" || type === "text/babel"
              ? "jsx"
              : "js";
      const virtualPath = resolveRelativePath(dir, `__inline_${inlineScriptCounter++}.${virtualExt}`);
      const needsTs = TS_EXTENSIONS.has(virtualExt) || virtualExt === "jsx";
      const precompiled = needsTs
        ? transpileTypeScriptAndJsx(inlineCode, {
            jsx: virtualExt === "tsx" || virtualExt === "jsx",
            fileName: virtualPath
          }).code
        : inlineCode;
      const bundledExec = tryBundleLocalModules(inlineCode, virtualPath, precompiled);
      if (bundledExec) {
        const modAttr = bundledExec.isModuleTag ? ' type="module"' : "";
        const scriptDesc = makeScriptDesc(`<script${modAttr}>`, bundledExec.scriptCode, "</script>", {
          filePath: entryPath,
          origStartLine: bodyStartLine || 1,
          bundledCode: bundledExec.scriptCode,
          prependNewline: true
        });
        if (isMod) {
          deferredScripts.push(scriptDesc);
          return makeRawScriptDesc("");
        }
        return scriptDesc;
      }
      const safeInline = compileScriptContent(inlineCode, virtualPath, type, isMod, precompiled);
      const outAttrs = type && type !== "module" ? removeTagAttrQuoteAware(attrs, "type") : attrs.trim();
      return makeScriptDesc(`<script${outAttrs ? " " + outAttrs : ""}>`, safeInline, "</script>", {
        filePath: entryPath,
        origStartLine: bodyStartLine || 1,
        prependNewline: false
      });
    }
    const asset = resolveAsset(srcHref);
    if (!asset) return makeRawScriptDesc(fullTag);
    if (asset.content.length > MAX_PREVIEW_ASSET_BYTES) {
      return makeRawScriptDesc(fullTag);
    }

    if (ensureJsFile && normalizePath(asset.path) === normalizePath(ensureJsFile.path)) {
      inlinedActiveJs = true;
    }

    const attrType = (readHtmlAttr(attrs, "type") || "").trim().toLowerCase();
    const isModule = attrType === "module";
    const hasDefer = /(?:^|\s)defer(?:\s|$|=)/i.test(attrs);
    const ext = getFileExtension(asset.path || "");
    const precompiled =
      TS_EXTENSIONS.has(ext) || ext === "jsx"
        ? transpileTypeScriptAndJsx(asset.content || "", {
            jsx: ext === "tsx" || ext === "jsx",
            fileName: asset.path
          }).code
        : asset.content;
    const bundledExec = tryBundleLocalModules(asset.content, asset.path, precompiled);
    if (bundledExec) {
      const modAttr = bundledExec.isModuleTag ? ' type="module"' : "";
      const scriptDesc = makeScriptDesc(
        `<script${modAttr} data-source="${escapeAttr(asset.path)}">`,
        bundledExec.scriptCode,
        "</script>",
        {
          filePath: asset.path,
          origStartLine: 1,
          bundledCode: bundledExec.scriptCode,
          prependNewline: true
        }
      );
      if (isModule || hasDefer) {
        deferredScripts.push(scriptDesc);
        return makeRawScriptDesc("");
      }
      return scriptDesc;
    }

    const safeJs = compileScriptContent(asset.content, asset.path, "", isModule, precompiled);

    if (!isModule && hasDefer) {
      deferredScripts.push(
        makeScriptDesc(`<script data-source="${escapeAttr(asset.path)}">`, safeJs, "</script>", {
          filePath: asset.path,
          origStartLine: 1,
          prependNewline: true
        })
      );
      return makeRawScriptDesc("");
    }

    return makeScriptDesc(
      `<script${isModule ? ' type="module"' : ""} data-source="${escapeAttr(asset.path)}">`,
      safeJs,
      "</script>",
      {
        filePath: asset.path,
        origStartLine: 1,
        prependNewline: true
      }
    );
  }

  const processedScriptDescs = scriptEntries.length > 0
    ? scriptEntries.map((entry) => processScannedScript(entry))
    : [];
  const processedScripts = processedScriptDescs.map((desc) => desc.htmlText);

  if (ensureJsFile && !inlinedActiveJs) {
    const extraPath = ensureJsFile.path || "main.js";
    const extraExt = getFileExtension(extraPath);
    const needsExtraTranspile = TS_EXTENSIONS.has(extraExt) || extraExt === "jsx";
    const precompiledExtra = needsExtraTranspile
      ? transpileTypeScriptAndJsx(ensureJsFile.content || "", {
          jsx: extraExt === "tsx" || extraExt === "jsx",
          fileName: extraPath
        }).code
      : String(ensureJsFile.content || "");
    const bundledExtra = tryBundleLocalModules(ensureJsFile.content, extraPath, precompiledExtra);
    if (bundledExtra) {
      const modAttr = bundledExtra.isModuleTag ? ' type="module"' : "";
      deferredScripts.push(
        makeScriptDesc(
          `<script${modAttr} data-source="${escapeAttr(extraPath)}">`,
          bundledExtra.scriptCode,
          "</script>",
          {
            filePath: extraPath,
            origStartLine: 1,
            bundledCode: bundledExtra.scriptCode,
            prependNewline: true
          }
        )
      );
    } else {
      const usageExtra = inspectModuleUsage(precompiledExtra);
      const isExtraModule = Boolean(usageExtra.hasModuleSyntax || usageExtra.hasTopLevelAwait);
      const safeExtraJs = compileScriptContent(ensureJsFile.content, extraPath, "", isExtraModule, precompiledExtra);
      const modAttr = isExtraModule ? ' type="module"' : "";
      deferredScripts.push(
        makeScriptDesc(`<script${modAttr} data-source="${escapeAttr(extraPath)}">`, safeExtraJs, "</script>", {
          filePath: extraPath,
          origStartLine: 1,
          prependNewline: true
        })
      );
    }
  }

  const deferredMaskPrefix = `${scriptMaskPrefix}DEF_`;
  if (deferredScripts.length > 0) {
    const deferredBlock = deferredScripts.map((_, idx) => `${deferredMaskPrefix}${idx}__`).join("\n");
    const bodyCloseIdx = findClosingBodyTagIndex(html);
    if (bodyCloseIdx !== -1) {
      html = `${html.slice(0, bodyCloseIdx)}${deferredBlock}\n${html.slice(bodyCloseIdx)}`;
    } else {
      html = `${html}\n${deferredBlock}`;
    }
  }

  // Neutralizar <meta http-equiv="refresh"> (quote-aware + entidades) y <base ...> para evitar escapes fuera del srcdoc
  html = stripDangerousMetaAndBaseTags(html);

  // Reescribir location.href / location.assign / location.replace en atributos on* inline (ej. onclick="location.href='index.html'")
  const hasInlineHandlers = /(^|[\s<])on[a-z]+\s*=/i.test(html);
  html = html.replace(/(^|[\s<])(on[a-z]+\s*=\s*)(["'])([\s\S]*?)\3/gi, (full, lead, prefix, quote, rawHandler) => {
    if (!rawHandler.includes("location")) return full;
    const decoded = rawHandler
      .replace(/&quot;/gi, "\"")
      .replace(/&#39;|&apos;/gi, "'");
    const rewritten = rewriteProgrammaticNavigation(decoded);
    if (rewritten === decoded) return full;
    const safeAttrBody = quote === "\""
      ? rewritten.replace(/"/g, "&quot;")
      : rewritten.replace(/'/g, "&#39;");
    return `${lead}${prefix}${quote}${safeAttrBody}${quote}`;
  });

  const bridgeNonce = typeof options?.bridgeNonce === "string" ? options.bridgeNonce : "";
  const bridge = buildConsoleBridgeScript(false, { bridgeNonce });
  let runtimePriorityPaths = null;
  if (processedScripts.length > 0 || deferredScripts.length > 0 || ensureJsFile || hasInlineHandlers) {
    const allFileValues = fileMap instanceof Map ? Array.from(fileMap.values()) : [];
    runtimePriorityPaths = new Set();
    for (const s of processedScripts) {
      if (s && s.includes(".")) {
        for (const p of extractTextAssetPaths(entryPath, s, allFileValues, { htmlBaseDir: dir })) {
          runtimePriorityPaths.add(p);
        }
      }
    }
    for (const d of deferredScripts) {
      if (d?.htmlText && d.htmlText.includes(".")) {
        for (const p of extractTextAssetPaths(entryPath, d.htmlText, allFileValues, { htmlBaseDir: dir })) {
          runtimePriorityPaths.add(p);
        }
      }
    }
    if (ensureJsFile && typeof ensureJsFile.content === "string") {
      for (const p of extractTextAssetPaths(ensureJsFile.path || entryPath, ensureJsFile.content, allFileValues, { htmlBaseDir: dir })) {
        runtimePriorityPaths.add(p);
      }
    }
    const seenJsonPaths = new Set();
    for (const f of allFileValues) {
      if (!f || !f.path || f.contentLoaded === false || typeof f.content !== "string") continue;
      const normJ = normalizePath(f.path);
      if (!normJ || seenJsonPaths.has(normJ)) continue;
      seenJsonPaths.add(normJ);
      if (getFileExtension(normJ) !== "json" || f.content.length > MAX_PREVIEW_ASSET_BYTES || isSensitivePreviewAssetPath(normJ)) {
        continue;
      }
      if (!allowParentTraversal && scopeDir && normJ !== scopeDir && !normJ.startsWith(`${scopeDir}/`)) {
        continue;
      }
      for (const p of extractTextAssetPaths(normJ, f.content, allFileValues, { htmlBaseDir: dir })) {
        runtimePriorityPaths.add(p);
      }
    }
  }
  const runtimeBridgeOptions = {};
  if (options?.maxRuntimeAssetChars) {
    runtimeBridgeOptions.maxChars = options.maxRuntimeAssetChars;
  }
  if (bridgeNonce) {
    runtimeBridgeOptions.bridgeNonce = bridgeNonce;
  }
  if (hasUnresolvedLocalMedia) {
    runtimeBridgeOptions.hasUnresolvedMedia = true;
  }
  if (runtimePriorityPaths && runtimePriorityPaths.size > 0) {
    runtimeBridgeOptions.priorityPaths = runtimePriorityPaths;
  }
  if (staticallyInlinedPaths.size > 0) {
    runtimeBridgeOptions.staticallyInlinedPaths = staticallyInlinedPaths;
  }
  const runtimeAssetsBridge = (
    processedScripts.length > 0 ||
    ensureJsFile ||
    hasInlineHandlers ||
    (hasUnresolvedLocalMedia && Boolean(bridgeNonce))
  )
    ? buildRuntimeAssetsBridgeScript(
        dir,
        fileMap,
        allowParentTraversal,
        buildEntryDataUrl,
        getMediaMimeType,
        runtimeBridgeOptions
      )
    : "";
  const combinedHeadBridge = runtimeAssetsBridge
    ? `${selectedCspMeta}\n${bridge}\n${runtimeAssetsBridge}`
    : `${selectedCspMeta}\n${bridge}`;
  html = injectAfterHeadOpen(html, combinedHeadBridge, commentMaskPrefix);

  if (htmlComments.length > 0) {
    const cmtRe = new RegExp(`${commentMaskPrefix}(\\d+)__`, "g");
    html = html.replace(cmtRe, (_, idxStr) => htmlComments[Number(idxStr)] ?? "");
  }

  const lineMapEntries = [];
  if (processedScriptDescs.length > 0 || deferredScripts.length > 0) {
    const combinedMaskRe = new RegExp(`(?:${deferredMaskPrefix}|${scriptMaskPrefix})(\\d+)__`, "g");
    const outChunks = [];
    let lastIdx = 0;
    let currentLine = 1;
    const countNewlines = (str) => {
      let n = 0;
      for (let i = 0; i < str.length; i += 1) {
        if (str.charCodeAt(i) === 10) n += 1;
      }
      return n;
    };
    let maskMatch;
    while ((maskMatch = combinedMaskRe.exec(html)) !== null) {
      const before = html.slice(lastIdx, maskMatch.index);
      outChunks.push(before);
      currentLine += countNewlines(before);
      const isDeferred = maskMatch[0].startsWith(deferredMaskPrefix);
      const desc = isDeferred ? deferredScripts[Number(maskMatch[1])] : processedScriptDescs[Number(maskMatch[1])];
      if (desc && desc.htmlText) {
        const codeStartLine = currentLine + countNewlines(desc.htmlText.slice(0, desc.codeOffsetInTag));
        if (desc.bundledCode) {
          const modEntries = extractVirtualModuleLineEntries(desc.bundledCode, codeStartLine);
          if (modEntries.length > 0) {
            lineMapEntries.push(...modEntries);
          } else if (desc.filePath && desc.lineCount > 0) {
            lineMapEntries.push({
              s: codeStartLine,
              e: codeStartLine + desc.lineCount - 1,
              o: desc.origStartLine || 1,
              f: desc.filePath
            });
          }
        } else if (desc.filePath && desc.lineCount > 0) {
          lineMapEntries.push({
            s: codeStartLine,
            e: codeStartLine + desc.lineCount - 1,
            o: desc.origStartLine || 1,
            f: desc.filePath
          });
        }
        outChunks.push(desc.htmlText);
        currentLine += countNewlines(desc.htmlText);
      }
      lastIdx = maskMatch.index + maskMatch[0].length;
    }
    outChunks.push(html.slice(lastIdx));
    html = outChunks.join("");
  }

  return injectSrcdocLineMap(html, lineMapEntries);
}
