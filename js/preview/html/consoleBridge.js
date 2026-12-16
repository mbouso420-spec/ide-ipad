/**
 * Script puente inyectado dentro de `<iframe srcdoc>` para consola JS, LoopGuard, mini-REPL e interceptor de navegación.
 */

import { buildLoopGuardRuntime } from "../loopGuard.js";
import { escapeJsonForInlineScript } from "../previewUtils.js";

const REGEX_PRECEDING_KEYWORDS = new Set([
  "return", "throw", "case", "in", "of", "typeof", "void", "delete", "await", "yield", "else", "do"
]);
const DECL_KEYWORDS = new Set(["var", "let", "const", "function", "class", "catch"]);

function isIdentStart(ch) {
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") || ch === "_" || ch === "$";
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= "0" && ch <= "9");
}

function skipWs(src, idx) {
  while (idx < src.length && /\s/.test(src[idx])) idx++;
  return idx;
}

function scanQuotedString(src, start, quote) {
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return src.length;
}

function scanRegexLiteral(src, start) {
  let i = start + 1;
  let inClass = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) {
      i++;
      while (i < src.length && /[a-z]/i.test(src[i])) i++;
      return i;
    } else if (ch === "\n" || ch === "\r") {
      return start + 1;
    }
    i++;
  }
  return start + 1;
}

function canPrecedeRegex(prevChar, prevWord, prevPrevChar) {
  if (!prevChar) return true;
  if ((prevChar === "+" && prevPrevChar === "+") || (prevChar === "-" && prevPrevChar === "-")) {
    return false;
  }
  if ("([{,;=:?!&|^~+-*%<>".includes(prevChar)) return true;
  return Boolean(prevWord && REGEX_PRECEDING_KEYWORDS.has(prevWord));
}

function scanRhsExpressionEnd(src, start) {
  let i = start;
  let lastSigEnd = start;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  let ternaryDepth = 0;
  let prevChar = "=";
  let prevPrevChar = "";
  let prevWord = "";
  const tplStack = [];

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (tplStack.length > 0 && tplStack[tplStack.length - 1] === brace) {
      if (ch === "\\") { i += 2; lastSigEnd = Math.min(src.length, i); continue; }
      if (ch === "`") { tplStack.pop(); i++; lastSigEnd = i; prevPrevChar = prevChar; prevChar = "`"; prevWord = ""; continue; }
      if (ch === "$" && next === "{") { i += 2; lastSigEnd = i; brace++; continue; }
      i++;
      lastSigEnd = i;
      continue;
    }

    if (ch === "'" || ch === "\"") {
      i = scanQuotedString(src, i, ch);
      lastSigEnd = i;
      prevPrevChar = prevChar;
      prevChar = ch;
      prevWord = "";
      continue;
    }
    if (ch === "`") {
      tplStack.push(brace);
      i++;
      lastSigEnd = i;
      continue;
    }
    if (ch === "/" && next === "/") {
      const nl = src.indexOf("\n", i + 2);
      i = nl === -1 ? src.length : nl;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (ch === "/" && canPrecedeRegex(prevChar, prevWord, prevPrevChar)) {
      i = scanRegexLiteral(src, i);
      lastSigEnd = i;
      prevPrevChar = prevChar;
      prevChar = "/";
      prevWord = "";
      continue;
    }

    if (ch === "(") paren++;
    else if (ch === ")") {
      if (paren === 0 && bracket === 0 && brace === 0) break;
      paren--;
    } else if (ch === "[") bracket++;
    else if (ch === "]") {
      if (bracket === 0 && paren === 0 && brace === 0) break;
      bracket--;
    } else if (ch === "{") brace++;
    else if (ch === "}") {
      if (brace === 0 && paren === 0 && bracket === 0) break;
      brace--;
      if (tplStack.length > 0 && tplStack[tplStack.length - 1] === brace) {
        i++;
        lastSigEnd = i;
        continue;
      }
    } else if (paren === 0 && bracket === 0 && brace === 0) {
      if (ch === ";" || ch === ",") break;
      if (ch === "?" && next !== "." && next !== "?" && prevChar !== "?") {
        ternaryDepth++;
      } else if (ch === ":") {
        if (ternaryDepth === 0) break;
        ternaryDepth--;
      } else if (ch === "\n" || ch === "\r") {
        const afterWs = skipWs(src, i);
        const nextTok = src[afterWs] || "";
        const nextNextTok = src[afterWs + 1] || "";
        const continues =
          nextTok === "." ||
          nextTok === "?" ||
          nextTok === ":" ||
          nextTok === "+" ||
          (nextTok === "|" && nextNextTok === "|") ||
          (nextTok === "&" && nextNextTok === "&") ||
          "+?:=,&|".includes(prevChar);
        if (!continues) break;
        i = afterWs;
        continue;
      }
    }

    if (!/\s/.test(ch)) {
      if (isIdentStart(ch)) {
        let j = i + 1;
        while (j < src.length && isIdentPart(src[j])) j++;
        prevWord = src.slice(i, j);
        prevPrevChar = "";
        prevChar = src[j - 1];
        i = j;
        lastSigEnd = i;
        continue;
      }
      prevPrevChar = prevChar;
      prevChar = ch;
      prevWord = "";
      lastSigEnd = i + 1;
    }
    i++;
  }
  return lastSigEnd;
}

/**
 * Reescribe asignaciones y llamadas a `location` (`location.href = ...`, `location.assign(...)`,
 * `location.replace(...)`, `location.reload()`, `window.location = ...`) hacia `window.__ideNavigate(...)` /
 * `window.__ideReload(...)` para evitar que `<iframe srcdoc>` navegue fuera del sandbox hacia el IDE padre.
 */
export function rewriteProgrammaticNavigation(code) {
  const src = String(code || "");
  if (!src.includes("location")) return src;

  let out = "";
  let i = 0;
  let lastCopied = 0;
  let prevChar = "";
  let prevPrevChar = "";
  let prevWord = "";
  let braceDepth = 0;
  const tplStack = [];
  const braceKindStack = [];

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    if (tplStack.length > 0 && tplStack[tplStack.length - 1] === braceDepth) {
      if (ch === "\\") { i += 2; continue; }
      if (ch === "`") { tplStack.pop(); i++; prevPrevChar = prevChar; prevChar = "`"; prevWord = ""; continue; }
      if (ch === "$" && next === "{") {
        i += 2;
        braceDepth++;
        braceKindStack.push("tpl");
        continue;
      }
      i++;
      continue;
    }

    if (ch === "'" || ch === "\"") {
      i = scanQuotedString(src, i, ch);
      prevPrevChar = prevChar;
      prevChar = ch;
      prevWord = "";
      continue;
    }
    if (ch === "`") {
      tplStack.push(braceDepth);
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      const nl = src.indexOf("\n", i + 2);
      i = nl === -1 ? src.length : nl + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      continue;
    }
    if (ch === "/" && canPrecedeRegex(prevChar, prevWord, prevPrevChar)) {
      i = scanRegexLiteral(src, i);
      prevPrevChar = prevChar;
      prevChar = "/";
      prevWord = "";
      continue;
    }

    if (isIdentStart(ch)) {
      let j = i + 1;
      while (j < src.length && isIdentPart(src[j])) j++;
      const word = src.slice(i, j);

      const isRootObj = word === "window" || word === "self" || word === "globalThis" || word === "document";
      const isBareLoc = word === "location" && prevChar !== "." && !DECL_KEYWORDS.has(prevWord);

      let locEnd = -1;
      if (isBareLoc) {
        locEnd = j;
      } else if (isRootObj && prevChar !== "." && !DECL_KEYWORDS.has(prevWord)) {
        let p = skipWs(src, j);
        if (src[p] === ".") {
          p = skipWs(src, p + 1);
          if (src.slice(p, p + 8) === "location" && !isIdentPart(src[p + 8] || "")) {
            locEnd = p + 8;
          }
        }
      }

      if (locEnd !== -1) {
        let k = skipWs(src, locEnd);
        if (src[k] === ".") {
          const propStart = skipWs(src, k + 1);
          let propEnd = propStart;
          while (propEnd < src.length && isIdentPart(src[propEnd])) propEnd++;
          const prop = src.slice(propStart, propEnd);
          const afterProp = skipWs(src, propEnd);
          if ((prop === "assign" || prop === "replace") && src[afterProp] === "(") {
            out += src.slice(lastCopied, i) + "window.__ideNavigate(";
            i = afterProp + 1;
            lastCopied = i;
            prevPrevChar = prevChar;
            prevChar = "(";
            prevWord = "";
            continue;
          }
          if (prop === "reload" && src[afterProp] === "(") {
            out += src.slice(lastCopied, i) + "window.__ideReload(";
            i = afterProp + 1;
            lastCopied = i;
            prevPrevChar = prevChar;
            prevChar = "(";
            prevWord = "";
            continue;
          }
          if (prop === "href" && src[afterProp] === "=" && src[afterProp + 1] !== "=" && src[afterProp + 1] !== ">") {
            const rhsStart = skipWs(src, afterProp + 1);
            const rhsEnd = scanRhsExpressionEnd(src, rhsStart);
            const rhsExpr = src.slice(rhsStart, rhsEnd).trim();
            if (rhsExpr) {
              out += src.slice(lastCopied, i) + `window.__ideNavigate(${rhsExpr})`;
              i = rhsEnd;
              lastCopied = i;
              prevPrevChar = prevChar;
              prevChar = ")";
              prevWord = "";
              continue;
            }
          }
        } else if (src[k] === "=" && src[k + 1] !== "=" && src[k + 1] !== ">") {
          const currentBraceKind = braceKindStack.length > 0 ? braceKindStack[braceKindStack.length - 1] : "block";
          const inClassMemberScope = currentBraceKind === "class";
          const inDestructuringPattern = isBareLoc && (prevChar === "{" || prevChar === ",") && currentBraceKind !== "block";
          const allowedBareBoundary =
            !isBareLoc ||
            (!inClassMemberScope &&
              !inDestructuringPattern &&
              (!prevChar ||
                ";{})".includes(prevChar) ||
                (prevPrevChar === "=" && prevChar === ">") ||
                prevWord === "else" ||
                prevWord === "return"));
          if (allowedBareBoundary) {
            const rhsStart = skipWs(src, k + 1);
            const rhsEnd = scanRhsExpressionEnd(src, rhsStart);
            const rhsExpr = src.slice(rhsStart, rhsEnd).trim();
            if (rhsExpr) {
              out += src.slice(lastCopied, i) + `window.__ideNavigate(${rhsExpr})`;
              i = rhsEnd;
              lastCopied = i;
              prevPrevChar = prevChar;
              prevChar = ")";
              prevWord = "";
              continue;
            }
          }
        }
      }

      prevWord = word;
      prevPrevChar = "";
      prevChar = src[j - 1];
      i = j;
      continue;
    }

    if (ch === "{") {
      braceDepth++;
      let kind = "block";
      const lookback = src.slice(Math.max(0, i - 180), i);
      if (/\bclass\b[^{};]*$/.test(lookback)) {
        kind = "class";
      } else if (prevChar === ")" || prevWord === "else" || prevWord === "try" || prevWord === "finally" || prevWord === "do" || !prevChar || prevChar === ";") {
        kind = "block";
      } else if (DECL_KEYWORDS.has(prevWord) || "=([,:?".includes(prevChar)) {
        kind = "expr";
      }
      braceKindStack.push(kind);
    } else if (ch === "}") {
      if (braceDepth > 0) braceDepth--;
      if (braceKindStack.length > 0) braceKindStack.pop();
    }

    if (!/\s/.test(ch)) {
      prevPrevChar = prevChar;
      prevChar = ch;
      prevWord = "";
    }
    i++;
  }

  return lastCopied === 0 ? src : out + src.slice(lastCopied);
}

const SRCDOC_LINE_MAP_MARKER = "/*__STUDIO_LINE_MAP__*/[]";

/**
 * Devuelve el número de línea 1-based correspondiente a un offset de carácter dentro de `text`.
 * @param {string} text
 * @param {number} charOffset
 * @returns {number}
 */
export function countLineNumberAtOffset(text, charOffset) {
  const src = String(text || "");
  const limit = Math.max(0, Math.min(src.length, Number(charOffset) || 0));
  let line = 1;
  for (let i = 0; i < limit; i += 1) {
    if (src.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

/**
 * Cuenta cuántas líneas (mínimo 1) ocupa un bloque de código.
 * @param {string} code
 * @returns {number}
 */
export function countCodeLines(code) {
  const src = String(code || "");
  if (!src) return 1;
  let lines = 1;
  for (let i = 0; i < src.length; i += 1) {
    if (src.charCodeAt(i) === 10) lines += 1;
  }
  return lines;
}

/**
 * Extrae rangos `srcdocLine -> { file, origStartLine }` para cada módulo definido dentro de
 * un bundle virtual generado por `formatVirtualModuleExecution`.
 * @param {string} bundledCode
 * @param {number} bundleStartLine
 * @returns {Array<{ s: number, e: number, o: number, f: string }>}
 */
export function extractVirtualModuleLineEntries(bundledCode, bundleStartLine) {
  const src = String(bundledCode || "");
  const start = Math.trunc(Number(bundleStartLine) || 0);
  if (!src || start < 1) return [];
  const lines = src.split("\n");
  const headerRe =
    /^__studioDefine\(("(?:[^"\\]|\\.)*"),\s*(?:async\s+)?function\s*\(__studioRequire,\s*module,\s*exports(?:,\s*__studioRequireAsync)?\)\s*\{\r?$/;
  const entries = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = headerRe.exec(lines[i]);
    if (!m) continue;
    let modFile = "";
    try {
      modFile = String(JSON.parse(m[1]) || "").trim();
    } catch {
      modFile = "";
    }
    if (!modFile) continue;
    const bodyStartIdx = i + 1;
    let closeIdx = -1;
    for (let j = bodyStartIdx; j < lines.length; j += 1) {
      if (lines[j] === "});" || lines[j] === "});\r") {
        const nextLine = lines[j + 1] || "";
        if (
          j + 1 >= lines.length ||
          nextLine.startsWith("__studioDefine(") ||
          nextLine.startsWith("__studioRequire(") ||
          nextLine.startsWith("await __studioRequireAsync(")
        ) {
          closeIdx = j;
          break;
        }
      }
    }
    if (closeIdx > bodyStartIdx) {
      let effectiveBodyStart = bodyStartIdx;
      while (effectiveBodyStart < closeIdx) {
        const preambleLine = lines[effectiveBodyStart];
        if (
          preambleLine.startsWith("__studioExport(exports, ") ||
          preambleLine.startsWith("const __studioSync = function(__v)")
        ) {
          effectiveBodyStart += 1;
        } else {
          break;
        }
      }
      if (closeIdx > effectiveBodyStart) {
        entries.push({
          s: start + effectiveBodyStart,
          e: start + closeIdx - 1,
          o: 1,
          f: modFile
        });
      }
      i = closeIdx;
    }
  }
  return entries;
}

/**
 * Inyecta el mapa de líneas `srcdoc -> { f, o }` en una única línea JSON segura dentro de
 * `buildConsoleBridgeScript`, sin desplazar ninguna línea posterior del documento HTML.
 * @param {string} html
 * @param {Array<{ s: number, e: number, o?: number, f: string }>} entries
 * @returns {string}
 */
export function injectSrcdocLineMap(html, entries) {
  const doc = String(html || "");
  if (!Array.isArray(entries) || entries.length === 0) return doc;
  const markerIdx = doc.indexOf(SRCDOC_LINE_MAP_MARKER);
  if (markerIdx === -1) return doc;
  const cleanEntries = [];
  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    const s = Math.trunc(Number(item.s));
    const e = Math.trunc(Number(item.e));
    const o = Math.trunc(Number(item.o || 1));
    const f = typeof item.f === "string" ? item.f.trim() : "";
    if (!(s >= 1) || !(e >= s)) continue;
    cleanEntries.push({ s, e, o: o >= 1 ? o : 1, f });
  }
  if (cleanEntries.length === 0) return doc;
  const serialized = escapeJsonForInlineScript(cleanEntries).replace(/[\r\n]+/g, "");
  return doc.slice(0, markerIdx) + serialized + doc.slice(markerIdx + SRCDOC_LINE_MAP_MARKER.length);
}

export function buildConsoleBridgeScript(mirrorOnScreen, options = {}) {
  const rawNonce = typeof options === "string"
    ? options
    : (typeof options?.bridgeNonce === "string" ? options.bridgeNonce : "");
  const serializedNonce = escapeJsonForInlineScript(rawNonce);

  return `<script>
${buildLoopGuardRuntime()}
(function () {
  var mirror = ${mirrorOnScreen ? "true" : "false"};
  var bridgeNonce = ${serializedNonce};
  var channelPort = null;
  var earlyBuffer = [];
  var MAX_EARLY_BUFFER = 200;
  var supportsMessageChannel = typeof MessageChannel === "function";
  var MAX_LOG_CHARS = 16384;
  var SCRIPT_LINE_MAP = ${SRCDOC_LINE_MAP_MARKER};
  function cleanBridgeFilename(raw) {
    var s = String(raw || "").trim();
    if (!s) return "";
    if (/^(?:about:|blob:|data:|javascript:|https?:|file:|filesystem:|chrome-extension:|moz-extension:|safari-)/i.test(s)) return "";
    if (/^srcdoc$/i.test(s)) return "";
    s = s.replace(/\\\\/g, "/").replace(/^\\.\\//, "").replace(/^\\/+/, "");
    return s;
  }
  function mapSrcdocLocation(line, col) {
    var ln = Number(line);
    if (!(ln > 0 && ln < 1e9)) return null;
    ln = Math.floor(ln);
    var cn = Number(col);
    cn = cn > 0 && cn < 1e9 ? Math.floor(cn) : 0;
    if (Array.isArray(SCRIPT_LINE_MAP)) {
      for (var i = 0; i < SCRIPT_LINE_MAP.length; i += 1) {
        var entry = SCRIPT_LINE_MAP[i];
        if (entry && ln >= entry.s && ln <= entry.e) {
          return { file: cleanBridgeFilename(entry.f || ""), line: (ln - entry.s) + (entry.o || 1), col: cn };
        }
      }
    }
    return { file: "", line: ln, col: cn };
  }
  function rewriteSrcdocStackText(text) {
    if (typeof text !== "string" || !text) return text;
    if (!Array.isArray(SCRIPT_LINE_MAP) || SCRIPT_LINE_MAP.length === 0) return text;
    return text.replace(/(?:about:)?srcdoc:(\\d+)(?::(\\d+))?/gi, function (full, lnStr, colStr) {
      var mapped = mapSrcdocLocation(lnStr, colStr || 0);
      if (!mapped) return full;
      if (mapped.file) {
        return mapped.file + ":" + mapped.line + (mapped.col > 0 ? ":" + mapped.col : "");
      }
      return "about:srcdoc:" + mapped.line + (mapped.col > 0 ? ":" + mapped.col : "");
    });
  }
  function postToParent(payload) {
    if (channelPort) {
      try {
        channelPort.postMessage(payload);
      } catch (_) {}
      return;
    }
    if (supportsMessageChannel && bridgeNonce && payload && !payload.action && payload.level !== "error" && payload.level !== "warn") {
      if (earlyBuffer.length < MAX_EARLY_BUFFER) {
        earlyBuffer.push(payload);
      }
      return;
    }
    if (bridgeNonce) {
      payload.nonce = bridgeNonce;
    }
    if (typeof parent !== "undefined" && parent && typeof parent.postMessage === "function") {
      parent.postMessage(payload, "*");
    }
  }
  function formatArgs(args) {
    var out = Array.prototype.slice.call(args).map(function (item) {
      if (typeof item === "string") return rewriteSrcdocStackText(item);
      if (item === undefined) return "undefined";
      if (item === null) return "null";
      if (typeof item === "bigint") return item.toString() + "n";
      if (typeof item === "symbol") return String(item);
      if (typeof item === "function") return "[Function " + (item.name || "anon") + "]";
      if (item instanceof Error) {
        var header = (item.name || "Error") + ": " + (item.message || "");
        if (item.stack) {
          return header + "\\n" + rewriteSrcdocStackText(item.stack);
        }
        var errLine = Number(item.lineno || item.lineNumber || item.line || 0);
        var errCol = Number(item.colno || item.columnNumber || item.column || 0);
        if (errLine > 0) {
          var mappedErr = mapSrcdocLocation(errLine, errCol);
          if (mappedErr) {
            return header + formatErrorLocation(mappedErr.file, mappedErr.line, mappedErr.col);
          }
        }
        return header;
      }
      try {
        return JSON.stringify(item, null, 2);
      } catch (_) {
        return String(item);
      }
    }).join(" ");
    if (out.length > MAX_LOG_CHARS) {
      return out.slice(0, MAX_LOG_CHARS) + "… [truncado]";
    }
    return out;
  }
  function send(level, args) {
    try {
      var msg = formatArgs(args);
      postToParent({ source: "studio-ide-preview", level: level, text: msg });
      if (mirror) {
        var box = document.getElementById("__js_screen_log");
        if (box) {
          while (box.children.length >= 500 && box.firstChild) {
            box.removeChild(box.firstChild);
          }
          var row = document.createElement("div");
          row.className = level === "error" ? "js-line js-line-error" : level === "warn" ? "js-line js-line-warn" : "js-line";
          row.textContent = msg;
          box.appendChild(row);
        }
      }
    } catch (_) {
      /* omitir error de mirror en consola */
    }
  }
  var origLog = console.log, origWarn = console.warn, origErr = console.error;
  console.log = function () { send("log", arguments); origLog.apply(console, arguments); };
  console.warn = function () { send("warn", arguments); origWarn.apply(console, arguments); };
  console.error = function () { send("error", arguments); origErr.apply(console, arguments); };
  // Limitar y proteger alert/confirm/prompt contra bucles DoS de modales nativos
  (function () {
    var modalWindowMs = 2000;
    var modalWindowLimit = 5;
    var modalSessionLimit = 15;
    var modalTimestamps = [];
    var modalTotal = 0;
    ["alert", "confirm", "prompt"].forEach(function (name) {
      var origModal = typeof window[name] === "function" ? window[name] : null;
      if (!origModal) return;
      window[name] = function () {
        var now = Date.now();
        while (modalTimestamps.length > 0 && now - modalTimestamps[0] > modalWindowMs) {
          modalTimestamps.shift();
        }
        if (modalTotal >= modalSessionLimit || modalTimestamps.length >= modalWindowLimit) {
          send("warn", ["Diálogo " + name + "() bloqueado por límite de seguridad contra bucles de modales."]);
          return name === "confirm" ? false : (name === "prompt" ? null : undefined);
        }
        modalTimestamps.push(now);
        modalTotal += 1;
        try {
          return origModal.apply(window, arguments);
        } catch (_) {
          if (name === "alert" && arguments.length > 0) {
            send("log", ["[alert]", arguments[0]]);
          }
          return name === "confirm" ? false : (name === "prompt" ? null : undefined);
        }
      };
    });
  })();
  function extractStackLocation(stack) {
    if (typeof stack !== "string" || !stack) return null;
    var lines = stack.split(/\\r?\\n/);
    var maxLines = lines.length < 12 ? lines.length : 12;
    var fallbackLoc = null;
    for (var i = 0; i < maxLines; i += 1) {
      var rawLine = lines[i];
      if (!rawLine) continue;
      var maskedLine = rawLine.replace(/\\b(?:https?|blob|data|file|filesystem|chrome-extension|moz-extension|safari-web-extension|safari-extension):[^\\s)"'<>]+/gi, " ");
      var fileMatch = /(?:^|[\\s(@])((?:\\.{0,2}\\/)?[^\\s:/\\\\()[\\]"'@<>]+(?:\\/[^\\s:/\\\\()[\\]"'@<>]+)*\\.[A-Za-z][A-Za-z0-9_]{0,11}):(\\d+)(?::(\\d+))?(?=$|[\\s)\\]])/.exec(maskedLine);
      if (fileMatch) {
        var fName = cleanBridgeFilename(fileMatch[1]);
        var fLine = Number(fileMatch[2]);
        var fCol = fileMatch[3] ? Number(fileMatch[3]) : 0;
        if (fName && fLine > 0 && fLine < 1e9) {
          return { file: fName, line: Math.floor(fLine), col: fCol > 0 && fCol < 1e9 ? Math.floor(fCol) : 0, mapped: true };
        }
      }
      var srcdocMatch = /(?:about:)?srcdoc:(\\d+)(?::(\\d+))?/i.exec(rawLine);
      if (srcdocMatch) {
        var sLine = Number(srcdocMatch[1]);
        var sCol = srcdocMatch[2] ? Number(srcdocMatch[2]) : 0;
        if (sLine > 0 && sLine < 1e9) {
          var mappedSrcdoc = mapSrcdocLocation(sLine, sCol);
          if (mappedSrcdoc && mappedSrcdoc.file) {
            return { file: mappedSrcdoc.file, line: mappedSrcdoc.line, col: mappedSrcdoc.col, mapped: true };
          }
          if (!fallbackLoc) {
            fallbackLoc = {
              file: "",
              line: mappedSrcdoc ? mappedSrcdoc.line : Math.floor(sLine),
              col: mappedSrcdoc ? mappedSrcdoc.col : (sCol > 0 && sCol < 1e9 ? Math.floor(sCol) : 0),
              mapped: true
            };
          }
        }
      }
    }
    return fallbackLoc;
  }
  function formatErrorLocation(file, line, col) {
    var ln = Number(line);
    if (!(ln > 0 && ln < 1e9)) return "";
    ln = Math.floor(ln);
    var cn = Number(col);
    cn = cn > 0 && cn < 1e9 ? Math.floor(cn) : 0;
    var safeFile = cleanBridgeFilename(file);
    if (safeFile) {
      return " (" + safeFile + ":" + ln + (cn > 0 ? ":" + cn : "") + ")";
    }
    return " (línea " + ln + (cn > 0 ? ":" + cn : "") + ")";
  }
  window.addEventListener("error", function (e) {
    var stErr = document.getElementById("__js_status");
    if (stErr) {
      stErr.dataset.failed = "1";
      stErr.style.color = "var(--err)";
      stErr.textContent = "Error en ejecución";
    }
    var baseMsg = e && e.message ? String(e.message) : "Error en ejecución";
    var fromLoopGuard = /Bucle detenido en la línea/.test(baseMsg);
    var suffix = "";
    if (!fromLoopGuard) {
      var locFile = e && e.filename ? cleanBridgeFilename(e.filename) : "";
      var locLine = e && Number(e.lineno) > 0 ? Math.floor(Number(e.lineno)) : 0;
      var locCol = e && Number(e.colno) > 0 ? Math.floor(Number(e.colno)) : 0;
      var locMapped = false;
      if (!locFile && locLine > 0) {
        var mappedEv = mapSrcdocLocation(locLine, locCol);
        if (mappedEv && (mappedEv.file || mappedEv.line !== locLine)) {
          locFile = mappedEv.file;
          locLine = mappedEv.line;
          locCol = mappedEv.col;
          locMapped = true;
        }
      }
      if (!locMapped && (!locLine || !locFile)) {
        var stackLoc = extractStackLocation(e && e.error && e.error.stack);
        if (stackLoc) {
          if ((!locFile && stackLoc.file && stackLoc.line > 0) || (!locLine && stackLoc.line > 0)) {
            locFile = stackLoc.file;
            locLine = stackLoc.line;
            locCol = stackLoc.col;
          }
        }
      }
      suffix = formatErrorLocation(locFile, locLine, locCol);
      if (suffix && baseMsg.indexOf(suffix.trim()) !== -1) {
        suffix = "";
      }
    }
    send("error", [baseMsg + suffix]);
  });
  var reportedImgErrors = Object.create(null);
  var reportedImgCount = 0;
  window.addEventListener("error", function (e) {
    try {
      if (!e || !e.target || e.target === window) return;
      var tag = String(e.target.tagName || "").toUpperCase();
      if (tag !== "IMG") return;
      if (typeof e.target.getAttribute === "function" && e.target.getAttribute("data-studio-resolving") === "1") return;
      var rawSrc = (typeof e.target.getAttribute === "function" ? e.target.getAttribute("src") : "") || e.target.src || "";
      var key = String(rawSrc || "(sin src)").slice(0, 120);
      if (reportedImgErrors[key] || reportedImgCount >= 20) return;
      reportedImgErrors[key] = true;
      reportedImgCount += 1;
      if (key.indexOf("data:") === 0) {
        send("warn", ["[Vista previa] No se pudo decodificar la imagen embebida (" + key.slice(0, 40) + "…)."]);
      } else if (/^http:\\/\\//i.test(key)) {
        send("warn", ["[Vista previa] Imagen HTTP bloqueada por seguridad (usá HTTPS): " + key]);
      } else if (/^https:\\/\\//i.test(key)) {
        send("warn", ["[Vista previa] No se pudo cargar la imagen externa: " + key]);
      } else {
        send("warn", ['[Vista previa] No se pudo cargar la imagen local: "' + key + '" (verificá que exista en el repositorio y pese ≤ 25 MB; si ya estaba en GitHub, tocá Repositorio → Actualizar remoto).']);
      }
    } catch (_) {}
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    var stErr = document.getElementById("__js_status");
    if (stErr) {
      stErr.dataset.failed = "1";
      stErr.style.color = "var(--err)";
      stErr.textContent = "Error en ejecución";
    }
    var reason = e ? e.reason : null;
    var reasonText = "Promesa rechazada desconocida";
    try {
      reasonText = reason && reason.message ? String(reason.message) : String(reason);
    } catch (_) {
      reasonText = "[objeto de rechazo no serializable]";
    }
    var rejSuffix = "";
    if (!/Bucle detenido en la línea/.test(reasonText)) {
      var rFile = reason && typeof reason === "object" ? cleanBridgeFilename(reason.fileName || reason.sourceURL || "") : "";
      var rLine = reason && typeof reason === "object" ? Number(reason.lineno || reason.lineNumber || reason.line || 0) : 0;
      var rCol = reason && typeof reason === "object" ? Number(reason.colno || reason.columnNumber || reason.column || 0) : 0;
      var rMapped = false;
      if (!rFile && rLine > 0) {
        var mappedRej = mapSrcdocLocation(rLine, rCol);
        if (mappedRej && (mappedRej.file || mappedRej.line !== rLine)) {
          rFile = mappedRej.file;
          rLine = mappedRej.line;
          rCol = mappedRej.col;
          rMapped = true;
        }
      }
      if (!rMapped && (!rFile || !(rLine > 0))) {
        var rStack = reason && typeof reason === "object" && typeof reason.stack === "string" ? extractStackLocation(reason.stack) : null;
        if (rStack) {
          if ((!rFile && rStack.file && rStack.line > 0) || (!(rLine > 0) && rStack.line > 0)) {
            rFile = rStack.file;
            rLine = rStack.line;
            rCol = rStack.col;
          }
        }
      }
      rejSuffix = formatErrorLocation(rFile, rLine, rCol);
      if (rejSuffix && reasonText.indexOf(rejSuffix.trim()) !== -1) {
        rejSuffix = "";
      }
    }
    send("error", ["Promesa rechazada: " + reasonText + rejSuffix]);
  });
  // Shim seguro en memoria para localStorage/sessionStorage/history dentro de iframe sandbox (origin 'null')
  (function () {
    function createMemoryStorage() {
      var store = Object.create(null);
      return {
        getItem: function (k) { return Object.prototype.hasOwnProperty.call(store, String(k)) ? store[String(k)] : null; },
        setItem: function (k, v) { store[String(k)] = String(v); },
        removeItem: function (k) { delete store[String(k)]; },
        clear: function () { store = Object.create(null); },
        key: function (i) { var keys = Object.keys(store); return i >= 0 && i < keys.length ? keys[i] : null; },
        get length() { return Object.keys(store).length; }
      };
    }
    ["localStorage", "sessionStorage"].forEach(function (prop) {
      try {
        var testStorage = window[prop];
        void testStorage.length;
      } catch (_) {
        try {
          var mem = createMemoryStorage();
          Object.defineProperty(window, prop, { configurable: true, get: function () { return mem; } });
        } catch (_2) {}
      }
    });
    try {
      void document.cookie;
    } catch (_) {
      try {
        var memCookies = Object.create(null);
        Object.defineProperty(document, "cookie", {
          configurable: true,
          get: function () {
            return Object.keys(memCookies).map(function (k) { return k + "=" + memCookies[k]; }).join("; ");
          },
          set: function (val) {
            var str = String(val || "");
            var eqIdx = str.indexOf("=");
            if (eqIdx === -1) return;
            var name = str.slice(0, eqIdx).trim();
            var rest = str.slice(eqIdx + 1).split(";")[0].trim();
            if (name) memCookies[name] = rest;
          }
        });
      } catch (_3) {}
    }
    try {
      if (window.history) {
        var origPush = window.history.pushState;
        var origReplace = window.history.replaceState;
        window.history.pushState = function () {
          try { return origPush.apply(window.history, arguments); } catch (_) { return undefined; }
        };
        window.history.replaceState = function () {
          try { return origReplace.apply(window.history, arguments); } catch (_) { return undefined; }
        };
        window.history.back = function () {
          postToParent({ source: "studio-ide-preview", action: "history", delta: -1 });
        };
        window.history.forward = function () {
          postToParent({ source: "studio-ide-preview", action: "history", delta: 1 });
        };
        window.history.go = function (delta) {
          var n = typeof delta === "number" ? delta : Number(delta || 0);
          if (!n) {
            postToParent({ source: "studio-ide-preview", action: "reload" });
          } else {
            postToParent({ source: "studio-ide-preview", action: "history", delta: n });
          }
        };
      }
    } catch (_) {}
  })();
  function sanitizeReplCode(raw) {
    var src = String(raw || "");
    if (src.indexOf("location") !== -1) {
      src = src
        .replace(/\\b(?:(?:window|self|globalThis|document)\\s*\\.\\s*)?location\\s*\\.\\s*(?:assign|replace)\\s*\\(/g, "window.__ideNavigate(")
        .replace(/\\b(?:(?:window|self|globalThis|document)\\s*\\.\\s*)?location\\s*\\.\\s*reload\\s*\\(/g, "window.__ideReload(")
        .replace(/\\b(?:(?:window|self|globalThis|document)\\s*\\.\\s*)?location\\s*\\.\\s*href\\s*=(?![=>])\\s*([^;\\n]+)/g, "window.__ideNavigate($1)")
        .replace(/\\b(?:window|self|globalThis|document)\\s*\\.\\s*location\\s*=(?![=>])\\s*([^;\\n]+)/g, "window.__ideNavigate($1)")
        .replace(/(^|[;{}]\\s*)location\\s*=(?![=>])\\s*([^;\\n]+)/g, "$1window.__ideNavigate($2)");
    }
    if (/\\b(?:while|for|do)\\b/.test(src) && src.indexOf("__studioLoopGuard") === -1) {
      var replOut = "";
      var ri = 0;
      var rlen = src.length;
      var skipReplStr = function (pos, q) {
        var j = pos + 1;
        while (j < rlen) {
          if (src[j] === "\\\\") { j += 2; continue; }
          if (src[j] === q) return j + 1;
          j += 1;
        }
        return rlen;
      };
      var skipReplWs = function (pos) {
        var j = pos;
        while (j < rlen) {
          if (/\\s/.test(src[j])) { j += 1; continue; }
          if (src[j] === "/" && src[j + 1] === "/") { var nl = src.indexOf("\\n", j + 2); j = nl === -1 ? rlen : nl + 1; continue; }
          if (src[j] === "/" && src[j + 1] === "*") { var ec = src.indexOf("*/", j + 2); j = ec === -1 ? rlen : ec + 2; continue; }
          break;
        }
        return j;
      };
      var skipReplParen = function (pos) {
        var d = 0;
        var j = pos;
        while (j < rlen) {
          var ch = src[j];
          if (ch === "'" || ch === '"' || ch === "\`") { j = skipReplStr(j, ch); continue; }
          if (ch === "(") d += 1;
          else if (ch === ")") { d -= 1; if (d === 0) return j + 1; }
          j += 1;
        }
        return -1;
      };
      var findSimpleStmtEnd = function (pos) {
        var dP = 0, dB = 0, dBr = 0;
        var j = pos;
        while (j < rlen) {
          var ch = src[j];
          if (ch === "'" || ch === '"' || ch === "\`") { j = skipReplStr(j, ch); continue; }
          if (ch === "(") dP += 1;
          else if (ch === ")") dP = Math.max(0, dP - 1);
          else if (ch === "[") dBr += 1;
          else if (ch === "]") dBr = Math.max(0, dBr - 1);
          else if (ch === "{") dB += 1;
          else if (ch === "}") {
            if (dB === 0 && dP === 0 && dBr === 0) return j;
            dB = Math.max(0, dB - 1);
          } else if ((ch === ";" || ch === "\\n") && dP === 0 && dB === 0 && dBr === 0) {
            return ch === ";" ? j + 1 : j;
          }
          j += 1;
        }
        return rlen;
      };
      while (ri < rlen) {
        var rc = src[ri];
        if (rc === "'" || rc === '"' || rc === "\`") { var es = skipReplStr(ri, rc); replOut += src.slice(ri, es); ri = es; continue; }
        if (rc === "/" && src[ri + 1] === "/") { var nl2 = src.indexOf("\\n", ri + 2); var el = nl2 === -1 ? rlen : nl2 + 1; replOut += src.slice(ri, el); ri = el; continue; }
        if (rc === "/" && src[ri + 1] === "*") { var ec2 = src.indexOf("*/", ri + 2); var eb = ec2 === -1 ? rlen : ec2 + 2; replOut += src.slice(ri, eb); ri = eb; continue; }
        if (/[A-Za-z_$]/.test(rc)) {
          var st = ri;
          while (ri < rlen && /[A-Za-z0-9_$]/.test(src[ri])) ri += 1;
          var w = src.slice(st, ri);
          replOut += w;
          if (w === "while" || w === "for") {
            var ps = skipReplWs(ri);
            if (ps < rlen && src[ps] === "(") {
              var pe = skipReplParen(ps);
              if (pe !== -1) {
                var bs = skipReplWs(pe);
                if (bs < rlen && src[bs] === "{") {
                  replOut += src.slice(ri, bs + 1) + "__studioLoopGuard(0);";
                  ri = bs + 1;
                  continue;
                }
                if (bs < rlen && src[bs] === ";") {
                  replOut += src.slice(ri, bs) + "{__studioLoopGuard(0);}";
                  ri = bs + 1;
                  continue;
                }
                if (bs < rlen) {
                  var se = findSimpleStmtEnd(bs);
                  replOut += src.slice(ri, bs) + "{__studioLoopGuard(0);" + src.slice(bs, se) + "}";
                  ri = se;
                  continue;
                }
              }
            }
          } else if (w === "do") {
            var ds = skipReplWs(ri);
            if (ds < rlen && src[ds] === "{") {
              replOut += src.slice(ri, ds + 1) + "__studioLoopGuard(0);";
              ri = ds + 1;
              continue;
            }
            if (ds < rlen) {
              var dse = findSimpleStmtEnd(ds);
              replOut += src.slice(ri, ds) + "{__studioLoopGuard(0);" + src.slice(ds, dse) + "}";
              ri = dse;
              continue;
            }
          }
          continue;
        }
        replOut += rc;
        ri += 1;
      }
      src = replOut;
    }
    return src;
  }
  // Mini-REPL interactivo conectado al panel Consola JS de Studio IDE
  function handleReplCommand(d) {
    if (!d || d.source !== "studio-ide-repl") return;
    if (d.action === "dispose") return;
    if (d.action !== "eval") return;
    var rawCode = String(d.code || "").trim();
    if (!rawCode) return;
    send("log", ["> " + rawCode]);
    try {
      var code = sanitizeReplCode(rawCode);
      var res = (0, eval)(code);
      if (res !== undefined) {
        send("log", [res]);
      }
    } catch (err) {
      send("error", [err && err.message ? err.message : String(err)]);
    }
  }
  window.addEventListener("message", function (ev) {
    var d = ev && ev.data;
    if (!d || typeof d !== "object") return;
    if (ev.source !== window.parent) return;
    if (d.source === "studio-ide-host" && d.action === "init-channel") {
      if (!bridgeNonce || typeof d.nonce !== "string" || d.nonce !== bridgeNonce) return;
      if (!ev.ports || !ev.ports[0]) return;
      channelPort = ev.ports[0];
      bridgeNonce = "";
      channelPort.onmessage = function (portEv) {
        var pd = portEv && portEv.data;
        if (!pd || typeof pd !== "object") return;
        if (pd.source === "studio-ide-repl" && (pd.action === "asset-resolved" || pd.action === "resolve-asset-result")) {
          try {
            if (typeof MessageEvent === "function" && typeof window.dispatchEvent === "function") {
              window.dispatchEvent(new MessageEvent("message", { data: pd, source: window.parent }));
            }
          } catch (_) {}
          return;
        }
        handleReplCommand(pd);
      };
      if (typeof channelPort.start === "function") {
        try { channelPort.start(); } catch (_) {}
      }
      while (earlyBuffer.length > 0) {
        var buffered = earlyBuffer.shift();
        try {
          channelPort.postMessage(buffered);
        } catch (_) {}
      }
      try {
        channelPort.postMessage({ source: "studio-ide-preview", action: "channel-ready" });
      } catch (_) {}
      return;
    }
    if (channelPort) return;
    if (d.source !== "studio-ide-repl") return;
    if (!bridgeNonce || typeof d.nonce !== "string" || d.nonce !== bridgeNonce) return;
    handleReplCommand(d);
  });
  function normalizeNavRef(ref) {
    return String(ref == null ? "" : ref).replace(/[\\u0000-\\u001f\\u007f]+/g, "").trim().toLowerCase();
  }
  function isBlockedNavScheme(normRef) {
    return /^(javascript:|vbscript:|data:|file:|filesystem:|blob:)/.test(normRef);
  }
  function isExternalNavRef(normRef) {
    return normRef.indexOf("//") === 0 || /^(https?:|mailto:|tel:)/.test(normRef);
  }
  function findClickedAnchor(e) {
    if (typeof e.composedPath === "function") {
      var path = e.composedPath();
      for (var p = 0; p < path.length; p++) {
        var node = path[p];
        if (!node || !node.tagName || typeof node.getAttribute !== "function") continue;
        var tag = String(node.tagName).toLowerCase();
        if (tag === "a" || tag === "area") return node;
      }
    }
    var rawTarget = e.target && e.target.nodeType === 3 ? (e.target.parentElement || e.target.parentNode) : e.target;
    return rawTarget && rawTarget.closest ? rawTarget.closest("a, area") : null;
  }
  function readAnchorHref(a) {
    if (!a || typeof a.getAttribute !== "function") return null;
    var h = a.getAttribute("href");
    if (h != null) return h;
    h = a.getAttribute("xlink:href");
    if (h != null) return h;
    if (typeof a.getAttributeNS === "function") {
      h = a.getAttributeNS("http://www.w3.org/1999/xlink", "href");
      if (h != null) return h;
    }
    return null;
  }
  // Fase de captura: bloqueo estricto de esquemas peligrosos (sin romper tabs SPA con click en burbuja)
  document.addEventListener("click", function (e) {
    var a = findClickedAnchor(e);
    if (!a) return;
    var href = readAnchorHref(a);
    if (href == null) return;
    var normHref = normalizeNavRef(href);
    if (isBlockedNavScheme(normHref)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  // Fase de burbuja en window: permite que SPAs/tabs usen e.preventDefault() y evita escapes nativos de srcdoc
  window.addEventListener("click", function (e) {
    if (e.defaultPrevented) return;
    var a = findClickedAnchor(e);
    if (!a) return;
    var href = readAnchorHref(a);
    if (href == null) return;
    var normHref = normalizeNavRef(href);
    if (isBlockedNavScheme(normHref)) {
      e.preventDefault();
      return;
    }
    if (!normHref) {
      e.preventDefault();
      postToParent({ source: "studio-ide-preview", action: "navigate", href: "./" });
      return;
    }
    if (normHref.startsWith("#")) return;
    if (isExternalNavRef(normHref)) {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
      return;
    }
    e.preventDefault();
    postToParent({
      source: "studio-ide-preview",
      action: "navigate",
      href: href
    });
  }, false);

  // Interceptor de envíos de formularios: bloqueo estricto de esquemas peligrosos en captura
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (!form || !form.getAttribute) return;
    var submitter = e.submitter;
    var action = (submitter && submitter.getAttribute && submitter.getAttribute("formaction")) || form.getAttribute("action");
    if (!action) return;
    var normAction = normalizeNavRef(action);
    if (isBlockedNavScheme(normAction)) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
  // Navegación local de formularios en fase de burbuja (respeta e.preventDefault() de SPAs/React)
  window.addEventListener("submit", function (e) {
    if (e.defaultPrevented) return;
    var form = e.target;
    if (!form || !form.getAttribute) return;
    var submitter = e.submitter;
    var action = (submitter && submitter.getAttribute && submitter.getAttribute("formaction")) || form.getAttribute("action");
    if (!action) {
      e.preventDefault();
      return;
    }
    var normAction = normalizeNavRef(action);
    if (isBlockedNavScheme(normAction)) {
      e.preventDefault();
      return;
    }
    if (normAction.startsWith("#") || isExternalNavRef(normAction)) return;
    e.preventDefault();
    postToParent({
      source: "studio-ide-preview",
      action: "navigate",
      href: action
    });
  }, false);

  // Interceptor de llamadas programáticas de navegación (incluyendo rewrite de location.*)
  var origOpen = typeof window.open === "function" ? window.open.bind(window) : null;
  var triggerNav = function (targetUrl) {
    if (targetUrl == null) return;
    var rawTarget = typeof targetUrl === "string" ? targetUrl : String(targetUrl);
    var normTarget = normalizeNavRef(rawTarget);
    if (!normTarget) normTarget = "/";
    if (isBlockedNavScheme(normTarget)) return;
    if (normTarget.startsWith("#")) {
      window.location.hash = rawTarget;
      return;
    }
    if (isExternalNavRef(normTarget)) {
      if (origOpen) origOpen(rawTarget, "_blank", "noopener,noreferrer");
      return;
    }
    postToParent({
      source: "studio-ide-preview",
      action: "navigate",
      href: rawTarget || "/"
    });
  };
  var triggerReload = function () {
    postToParent({ source: "studio-ide-preview", action: "reload" });
  };
  try {
    Object.defineProperty(window, "__ideNavigate", {
      value: triggerNav,
      configurable: true,
      writable: true,
      enumerable: false
    });
    Object.defineProperty(window, "__ideReload", {
      value: triggerReload,
      configurable: true,
      writable: true,
      enumerable: false
    });
  } catch (_) {
    window.__ideNavigate = triggerNav;
    window.__ideReload = triggerReload;
  }
  try {
    if (origOpen) {
      window.open = function (url) {
        var raw = url == null ? "" : String(url);
        var norm = normalizeNavRef(raw);
        if (!raw || isBlockedNavScheme(norm)) {
          return null;
        }
        if (!isExternalNavRef(norm)) {
          triggerNav(raw);
          return null;
        }
        return origOpen(raw, "_blank", "noopener,noreferrer");
      };
    }
  } catch (_) {}
  try {
    window.navigate = triggerNav;
    if (window.location) {
      window.location.assign = triggerNav;
      window.location.replace = triggerNav;
    }
  } catch (_) {
    /* location no redefinible en este entorno */
  }
})();
</script>`;
}
