/**
 * Parser multi-lenguaje de ubicaciones de error en consola, resolución segura de archivo objetivo
 * y generador de prompts acotados y redactados para corrección asistida con IA.
 * Módulo ES puro sin dependencias DOM.
 */

import { redactSensitiveTokens } from "../security/credentialGuard.js";

const MAX_SNIPPET_CHARS = 4000;
const DEFAULT_RADIUS_LINES = 25;
const NO_LINE_MAX_LINES = 50;
const MAX_SCAN_CHARS = 24000;

const VIRTUAL_FILE_RE =
  /^(?:(?:about:)?srcdoc|about:blank|<(?:exec|stdin|string|unknown|anonymous|eval|module)>|anonymous|eval|vm)$/i;

const PYODIDE_INTERNAL_FRAME_RE =
  /^(?:\/?lib\/python[^/]*\/|\/?usr\/lib\/python[^/]*\/|.*\/_pyodide\/|.*\/pyodide\/|<frozen\s)/i;

const NON_SOURCE_TLD_RE = /^(?:com|org|net|gov|edu|int|arpa)$/i;

const MASKED_URL_RE =
  /\b(?:https?|blob|data|file|filesystem|ws|wss|chrome-extension|moz-extension|safari-web-extension|safari-extension):[^\s)"'<>]+/gi;

const PYTHON_FRAME_RE = /(?:File|Archivo)\s+"([^"\r\n]+)",\s*(?:line|l[ií]nea)\s+(\d+)/g;

const PAREN_LOC_RE =
  /(?:^|[\s([{"'`>,])((?:\.{1,2}[/\\]|\/)?(?:[^\s:/\\()[\]{}"'`@<>,|?*]+[/\\])*[^\s:/\\()[\]{}"'`@<>,|?*]+\.[A-Za-z][A-Za-z0-9_]{0,11})\((\d+)(?:,\s*(\d+))?\)\s*:/g;

const COLON_LOC_RE =
  /(?:^|[\s([{"'`@>,])((?:\.{1,2}[/\\]|\/)?(?:[^\s:/\\()[\]{}"'`@<>,|?*]+[/\\])*[^\s:/\\()[\]{}"'`@<>,|?*]+\.[A-Za-z][A-Za-z0-9_]{0,11}):(\d+)(?::(\d+))?(?=$|[\s)\]}"',;:])/g;

const SRCDOC_LOC_RE =
  /(?:^|[\s([{"'`@])((?:about:)?srcdoc:(\d+)(?::(\d+))?)(?=$|[\s)\]}"',;:])/i;

const BUNDLER_LOC_RE =
  /(?:^|[\s([{"',:])(\[[A-Za-z0-9_+-]+\]\s*L(\d+)(?::(\d+))?|L(\d+):(\d+))(?=$|[\s)\]}"',;:])/;

const NATURAL_LINE_RE =
  /(\(\s*)?\b(?:en\s+(?:la\s+)?)?(?:l[ií]nea|line)\s+(\d+)(?:\s*:\s*(\d+)|\s*,?\s*(?:col(?:umna|umn)?)\s+(\d+))?(\s*\))?/i;

const LANG_HINT_BY_EXT = Object.freeze({
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  tsx: "tsx",
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  py: "python",
  pyw: "python",
  sql: "sql",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  hxx: "cpp",
  hh: "cpp",
  rs: "rust",
  go: "go",
  java: "java",
  cs: "csharp",
  json: "json",
  md: "markdown",
  markdown: "markdown",
  xml: "xml",
  svg: "xml"
});

function normalizeNfc(value) {
  const str = String(value ?? "");
  return typeof str.normalize === "function" ? str.normalize("NFC") : str;
}

function normalizeSlashes(value) {
  return normalizeNfc(String(value ?? "").trim())
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/");
}

function stripLeadingPathPrefixes(rawPath) {
  let clean = normalizeSlashes(rawPath);
  if (clean.startsWith("/project/")) {
    clean = clean.slice("/project/".length);
  }
  while (clean.startsWith("./")) {
    clean = clean.slice(2);
  }
  clean = clean.replace(/^\/+/, "");
  return clean;
}

function isVirtualFilePath(rawPath) {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed) return true;
  return VIRTUAL_FILE_RE.test(trimmed);
}

function parsePositiveInt(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number.parseInt(String(raw), 10);
  return Number.isSafeInteger(num) && num >= 1 ? num : null;
}

function cleanFilePathCandidate(rawPath, fallbackFile) {
  const trimmed = String(rawPath ?? "").trim();
  if (!trimmed || isVirtualFilePath(trimmed)) {
    return fallbackFile;
  }
  const cleaned = stripLeadingPathPrefixes(trimmed);
  return cleaned || fallbackFile;
}

function maskExternalUrls(input) {
  return input.replace(MASKED_URL_RE, (match) => " ".repeat(match.length));
}

function getFileExtensionLower(filePath) {
  const clean = stripLeadingPathPrefixes(filePath);
  const base = clean.includes("/") ? clean.slice(clean.lastIndexOf("/") + 1) : clean;
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === base.length - 1) return "";
  return base.slice(dotIdx + 1).toLowerCase();
}

function getBasename(filePath) {
  const clean = stripLeadingPathPrefixes(filePath);
  const slashIdx = clean.lastIndexOf("/");
  return slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
}

function safeRedact(value) {
  const str = String(value ?? "");
  if (!str) return "";
  try {
    return redactSensitiveTokens(str);
  } catch {
    return str;
  }
}

/**
 * Parsea trazas y mensajes de error multi-lenguaje de consola (JS/TS/JSX/HTML, Python/Pyodide,
 * SQL/SQLite, C/C++/Rust/Go/Java/C#) devolviendo archivo, línea (>=1), columna (>=1 o null) y coincidencia.
 *
 * @param {string} text
 * @param {string} [defaultFilePath=""]
 * @returns {{ filePath: string | null, line: number, column: number | null, rawMatch: string } | null}
 */
export function parseConsoleErrorLocation(text, defaultFilePath = "") {
  if (typeof text !== "string" || !text.trim()) return null;

  const source = text.length > MAX_SCAN_CHARS ? text.slice(0, MAX_SCAN_CHARS) : text;
  const fallbackFile = !isVirtualFilePath(defaultFilePath)
    ? stripLeadingPathPrefixes(defaultFilePath) || null
    : null;

  // 1. Python / Pyodide tracebacks: File "/project/calc.py", line 17 | Archivo "utils.py", línea 12
  PYTHON_FRAME_RE.lastIndex = 0;
  const pyFrames = [];
  let match;
  while ((match = PYTHON_FRAME_RE.exec(source)) !== null) {
    const line = parsePositiveInt(match[2]);
    if (!line) continue;
    pyFrames.push({
      rawPath: match[1],
      line,
      rawMatch: match[0]
    });
  }
  if (pyFrames.length > 0) {
    const userFrames = pyFrames.filter((f) => !PYODIDE_INTERNAL_FRAME_RE.test(f.rawPath));
    const chosen = userFrames.length > 0 ? userFrames[userFrames.length - 1] : pyFrames[pyFrames.length - 1];
    return {
      filePath: cleanFilePathCandidate(chosen.rawPath, fallbackFile),
      line: chosen.line,
      column: null,
      rawMatch: chosen.rawMatch
    };
  }

  const masked = maskExternalUrls(source);

  // 2. C# / MSBuild / TypeScript tsc: Program.cs(12,4):
  PAREN_LOC_RE.lastIndex = 0;
  while ((match = PAREN_LOC_RE.exec(masked)) !== null) {
    const rawFile = match[1];
    const line = parsePositiveInt(match[2]);
    if (!line) continue;
    const ext = getFileExtensionLower(rawFile);
    if (NON_SOURCE_TLD_RE.test(ext)) continue;
    const column = parsePositiveInt(match[3]);
    const rawMatch = `${rawFile}(${match[2]}${match[3] ? `,${match[3]}` : ""}):`;
    return {
      filePath: cleanFilePathCandidate(rawFile, fallbackFile),
      line,
      column,
      rawMatch
    };
  }

  // 3. Archivo explícito file:line(:col) (V8, WebKit, Firefox, GCC/Clang, Rust, Go, Java, TS)
  COLON_LOC_RE.lastIndex = 0;
  while ((match = COLON_LOC_RE.exec(masked)) !== null) {
    const rawFile = match[1];
    const line = parsePositiveInt(match[2]);
    if (!line) continue;
    const ext = getFileExtensionLower(rawFile);
    if (NON_SOURCE_TLD_RE.test(ext)) continue;
    const column = parsePositiveInt(match[3]);
    const rawMatch = `${rawFile}:${match[2]}${match[3] ? `:${match[3]}` : ""}`;
    return {
      filePath: cleanFilePathCandidate(rawFile, fallbackFile),
      line,
      column,
      rawMatch
    };
  }

  // 4. about:srcdoc:line(:col) o srcdoc:line(:col)
  const srcdocMatch = SRCDOC_LOC_RE.exec(source);
  if (srcdocMatch) {
    const line = parsePositiveInt(srcdocMatch[2]);
    if (line) {
      return {
        filePath: fallbackFile,
        line,
        column: parsePositiveInt(srcdocMatch[3]),
        rawMatch: srcdocMatch[1]
      };
    }
  }

  // 5. Shorthand de bundler/transpilador: [TSX] L3:38, L12:5
  const bundlerMatch = BUNDLER_LOC_RE.exec(masked);
  if (bundlerMatch) {
    const line = parsePositiveInt(bundlerMatch[2] || bundlerMatch[4]);
    if (line) {
      return {
        filePath: fallbackFile,
        line,
        column: parsePositiveInt(bundlerMatch[3] || bundlerMatch[5]),
        rawMatch: bundlerMatch[1]
      };
    }
  }

  // 6. Referencias textuales de línea: (línea 4), en línea 14, line 14, (línea 14:5)
  const naturalMatch = NATURAL_LINE_RE.exec(masked);
  if (naturalMatch) {
    const line = parsePositiveInt(naturalMatch[2]);
    if (line) {
      const column = parsePositiveInt(naturalMatch[3] || naturalMatch[4]);
      const hasOpen = Boolean(naturalMatch[1]);
      const hasClose = Boolean(naturalMatch[5]);
      let rawMatch = naturalMatch[0];
      if (hasOpen && !hasClose) {
        rawMatch = rawMatch.slice(naturalMatch[1].length);
      } else if (!hasOpen && hasClose) {
        rawMatch = rawMatch.slice(0, rawMatch.length - naturalMatch[5].length);
      }
      return {
        filePath: fallbackFile,
        line,
        column,
        rawMatch: rawMatch.trim()
      };
    }
  }

  return null;
}

/**
 * Resuelve la ruta de archivo parseada contra la lista de archivos del workspace.
 * Orden de prioridad: coincidencia exacta normalizada (`/` + NFC), coincidencia sin prefijos `./`/`/`/`/project/`,
 * sufijo único de ruta y nombre de archivo único (`basename`).
 * Si `parsedFilePath` es nulo/vacío o virtual (`<exec>`, `about:srcdoc`, etc.), usa `fallbackFilePath`.
 *
 * @param {Array<{ path?: string, id?: string, content?: string }>} files
 * @param {string | null | undefined} parsedFilePath
 * @param {string} [fallbackFilePath=""]
 * @returns {object | null}
 */
export function resolveErrorTargetFile(files, parsedFilePath, fallbackFilePath = "") {
  if (!Array.isArray(files) || files.length === 0) return null;

  const effectiveRaw = !isVirtualFilePath(parsedFilePath) ? String(parsedFilePath) : String(fallbackFilePath || "");
  if (!effectiveRaw.trim() || isVirtualFilePath(effectiveRaw)) return null;

  const normTarget = normalizeSlashes(effectiveRaw);
  const strippedTarget = stripLeadingPathPrefixes(effectiveRaw);
  if (!strippedTarget) return null;

  const entries = [];
  for (const file of files) {
    if (!file || typeof file !== "object") continue;
    const rawPath = typeof file.path === "string" && file.path.trim()
      ? file.path
      : (typeof file.id === "string" ? file.id : "");
    if (!rawPath.trim()) continue;
    const normPath = normalizeSlashes(rawPath);
    const strippedPath = stripLeadingPathPrefixes(rawPath);
    entries.push({
      file,
      normPath,
      strippedPath,
      basename: getBasename(strippedPath)
    });
  }

  if (entries.length === 0) return null;

  // 1. Coincidencia exacta (normalizada `/` + NFC)
  for (const entry of entries) {
    if (entry.normPath === normTarget) {
      return entry.file;
    }
  }

  // 2. Coincidencia sin prefijo `./`, `/` o `/project/`
  for (const entry of entries) {
    if (entry.strippedPath === strippedTarget) {
      return entry.file;
    }
  }

  // 3. Sufijo único de ruta
  const suffixNeedle = `/${strippedTarget}`;
  const suffixMatches = entries.filter((entry) => entry.strippedPath.endsWith(suffixNeedle));
  if (suffixMatches.length === 1) {
    return suffixMatches[0].file;
  }

  // 4. Nombre de archivo único (basename)
  const targetBase = getBasename(strippedTarget);
  if (targetBase) {
    const baseMatches = entries.filter((entry) => entry.basename === targetBase);
    if (baseMatches.length === 1) {
      return baseMatches[0].file;
    }
  }

  return null;
}

function formatBoundedSnippet(code, errorLine, radiusLines) {
  if (!code) {
    return { text: "", startLine: 0, endLine: 0 };
  }

  const allLines = code.split(/\r?\n/);
  const total = allLines.length;
  if (total === 0) {
    return { text: "", startLine: 0, endLine: 0 };
  }

  let startLine;
  let endLine;
  if (errorLine !== null) {
    const clampedCenter = Math.min(Math.max(1, errorLine), total);
    startLine = Math.max(1, clampedCenter - radiusLines);
    endLine = Math.min(total, clampedCenter + radiusLines);
  } else {
    startLine = 1;
    endLine = Math.min(total, NO_LINE_MAX_LINES);
  }

  const padWidth = Math.max(2, String(endLine).length);
  const formatLine = (lineNum, content) => {
    const marker = errorLine === lineNum ? ">> " : "   ";
    return `${marker}${String(lineNum).padStart(padWidth, " ")} | ${content}`;
  };

  const formattedLines = [];
  for (let n = startLine; n <= endLine; n += 1) {
    formattedLines.push({ lineNum: n, text: formatLine(n, allLines[n - 1] ?? "") });
  }

  const joined = formattedLines.map((item) => item.text).join("\n");
  if (joined.length <= MAX_SNIPPET_CHARS) {
    return { text: joined, startLine, endLine };
  }

  const truncNote = "\n… [fragmento truncado]";
  const budget = MAX_SNIPPET_CHARS - truncNote.length;

  // Si hay línea de error, mantenerla siempre visible expandiendo hacia arriba y abajo dentro del presupuesto
  if (errorLine !== null) {
    const centerIdx = Math.min(
      Math.max(0, errorLine - startLine),
      formattedLines.length - 1
    );
    const centerItem = formattedLines[centerIdx];
    const safeCenterText = centerItem.text.length > budget
      ? centerItem.text.slice(0, budget)
      : centerItem.text;

    const kept = [{ lineNum: centerItem.lineNum, text: safeCenterText }];
    let usedChars = safeCenterText.length;
    let up = centerIdx - 1;
    let down = centerIdx + 1;

    while (up >= 0 || down < formattedLines.length) {
      let addedAny = false;
      if (up >= 0) {
        const candidate = formattedLines[up];
        const needed = candidate.text.length + 1;
        if (usedChars + needed <= budget) {
          kept.unshift(candidate);
          usedChars += needed;
          up -= 1;
          addedAny = true;
        } else {
          up = -1;
        }
      }
      if (down < formattedLines.length) {
        const candidate = formattedLines[down];
        const needed = candidate.text.length + 1;
        if (usedChars + needed <= budget) {
          kept.push(candidate);
          usedChars += needed;
          down += 1;
          addedAny = true;
        } else {
          down = formattedLines.length;
        }
      }
      if (!addedAny) break;
    }

    return {
      text: `${kept.map((item) => item.text).join("\n")}${truncNote}`,
      startLine: kept[0].lineNum,
      endLine: kept[kept.length - 1].lineNum
    };
  }

  // Sin línea específica: tomar desde el inicio hasta agotar presupuesto
  const kept = [];
  let usedChars = 0;
  for (const item of formattedLines) {
    const extra = kept.length > 0 ? 1 : 0;
    if (usedChars + extra + item.text.length <= budget) {
      kept.push(item);
      usedChars += extra + item.text.length;
    } else {
      if (kept.length === 0) {
        kept.push({ lineNum: item.lineNum, text: item.text.slice(0, budget) });
      }
      break;
    }
  }

  return {
    text: `${kept.map((item) => item.text).join("\n")}${truncNote}`,
    startLine: kept[0].lineNum,
    endLine: kept[kept.length - 1].lineNum
  };
}

/**
 * Construye un prompt conciso en español para pedir a la IA explicar la causa raíz y dar
 * la corrección exacta del bloque afectado, acotado a ±radiusLines (tope 4000 chars) y redactando secretos.
 *
 * @param {{
 *   filePath?: string,
 *   line?: number | null,
 *   column?: number | null,
 *   message?: string,
 *   code?: string,
 *   radiusLines?: number
 * }} [params]
 * @returns {string}
 */
export function buildErrorFixPrompt({
  filePath = "",
  line = null,
  column = null,
  message = "",
  code = "",
  radiusLines = DEFAULT_RADIUS_LINES
} = {}) {
  const safeFilePath = safeRedact(String(filePath || "").trim());
  const safeMessage = safeRedact(String(message || "").trim());
  const safeCode = safeRedact(typeof code === "string" ? code : String(code ?? ""));
  const parsedLine = parsePositiveInt(line);
  const parsedColumn = parsePositiveInt(column);
  const safeRadius = Number.isFinite(Number(radiusLines))
    ? Math.max(1, Math.min(200, Math.trunc(Number(radiusLines))))
    : DEFAULT_RADIUS_LINES;

  const lines = [
    "Necesito corregir el siguiente error detectado al ejecutar mi código:"
  ];

  if (safeFilePath) {
    lines.push(`Archivo: ${safeFilePath}`);
  }
  if (parsedLine !== null) {
    lines.push(
      parsedColumn !== null
        ? `Ubicación: línea ${parsedLine}, columna ${parsedColumn}`
        : `Ubicación: línea ${parsedLine}`
    );
  }
  lines.push(`Error:\n${safeMessage || "(sin mensaje de error detallado)"}`);

  if (safeCode.length > 0) {
    const snippet = formatBoundedSnippet(safeCode, parsedLine, safeRadius);
    if (snippet.text) {
      const ext = getFileExtensionLower(safeFilePath);
      const langHint = LANG_HINT_BY_EXT[ext] || "";
      lines.push(
        `\nFragmento relevante (líneas ${snippet.startLine}-${snippet.endLine}):\n\`\`\`${langHint}\n${snippet.text}\n\`\`\``
      );
    }
  }

  lines.push(
    "\nPor favor:\n1. Explicá brevemente la causa raíz del error.\n2. Mostrá la corrección exacta del bloque de código afectado."
  );

  return lines.join("\n");
}
