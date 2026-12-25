/**
 * Grafo ligero de estructura de proyecto y correlatividad entre archivos para el contexto de IA.
 * Extrae relaciones estáticas (imports ES/TS/Python/Rust, #include C/C++, atributos HTML y URLs CSS)
 * de forma 100% offline y construye un resumen compacto para el system prompt.
 */

import {
  getParentFolder,
  isIgnoredPreviewPath,
  normalizePath,
  resolveRelativePath
} from "../preview/previewUtils.js";

const MAX_SCAN_CHARS_PER_FILE = 60_000;
const MAX_REVERSE_SCAN_FILES = 150;
const MAX_REVERSE_SCAN_CHARS = 500_000;
export const MAX_PROJECT_TREE_ENTRIES = 80;
const MAX_SAME_FOLDER_ENTRIES = 40;
const MAX_AUTO_RELATED_FILES = 3;
const MAX_RELATION_LIST_ITEMS = 12;

const EXTERNAL_SCHEME_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const C_SOURCE_EXTS = new Set(["c", "cpp", "cc", "cxx"]);
const C_HEADER_EXTS = new Set(["h", "hpp", "hh", "hxx"]);
const JS_TS_EXTS = new Set(["js", "mjs", "cjs", "ts", "tsx", "jsx", "javascript", "typescript"]);
const HTML_EXTS = new Set(["html", "htm", "svg"]);
const CSS_EXTS = new Set(["css", "scss", "less"]);
const PY_EXTS = new Set(["py", "pyw", "python"]);
const RS_EXTS = new Set(["rs", "rust"]);
const GO_EXTS = new Set(["go", "golang"]);
const JAVA_EXTS = new Set(["java"]);
const CS_EXTS = new Set(["cs", "csharp"]);
const C_CPP_ALL_EXTS = new Set([...C_SOURCE_EXTS, ...C_HEADER_EXTS]);

const GENERIC_EXTENSIONS = [
  ".js",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".jsx",
  ".json",
  ".css",
  ".html",
  ".htm"
];
const INDEX_SUFFIXES = ["/index.js", "/index.ts", "/index.tsx", "/index.jsx", "/index.mjs"];

/**
 * Limpia nombres de archivos o proyectos para evitar saltos de línea o backticks en encabezados del prompt.
 * @param {string} value
 * @returns {string}
 */
export function sanitizePromptLabel(value) {
  return String(value || "").replace(/[\r\n`]+/g, " ").trim();
}

function getExtLower(langOrPath) {
  const raw = String(langOrPath || "").trim().toLowerCase();
  if (!raw) return "";
  const base = raw.split(/[/\\]/).pop() || raw;
  if (base.includes(".")) {
    return base.split(".").pop() || "";
  }
  return base;
}

function collectRegexMatches(source, regex, kind, pushFn) {
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(source)) !== null) {
    const raw = (match[1] || "").trim();
    if (raw) {
      pushFn(raw, kind);
    }
    if (match[0].length === 0) {
      regex.lastIndex += 1;
    }
  }
}

/**
 * Extrae especificadores de archivos referenciados desde el contenido de un archivo de texto.
 * @param {string} content
 * @param {string} langOrPath
 * @returns {Array<{ raw: string, kind: string }>}
 */
export function extractFileReferenceSpecifiers(content, langOrPath = "") {
  if (typeof content !== "string" || !content) return [];
  const source = content.length > MAX_SCAN_CHARS_PER_FILE ? content.slice(0, MAX_SCAN_CHARS_PER_FILE) : content;
  const ext = getExtLower(langOrPath);

  const seen = new Set();
  const specs = [];
  const addSpec = (raw, kind) => {
    const clean = String(raw || "").trim();
    if (!clean) return;
    const key = `${kind}:${clean}`;
    if (seen.has(key)) return;
    seen.add(key);
    specs.push({ raw: clean, kind });
  };

  const isHtml = HTML_EXTS.has(ext);
  const isJs = JS_TS_EXTS.has(ext);
  const isCss = CSS_EXTS.has(ext);
  const isCpp = C_CPP_ALL_EXTS.has(ext);
  const isPy = PY_EXTS.has(ext);
  const isRust = RS_EXTS.has(ext);
  const isGo = GO_EXTS.has(ext);
  const isJava = JAVA_EXTS.has(ext);
  const isCs = CS_EXTS.has(ext);

  if (isHtml) {
    collectRegexMatches(
      source,
      /\b(?:src|href|data|poster|action)\s*=\s*["']([^"'\r\n]+)["']/gi,
      "generic",
      addSpec
    );
  }

  if (isJs || isHtml) {
    collectRegexMatches(source, /\bfrom\s+["']([^"'\r\n]+)["']/g, "generic", addSpec);
    collectRegexMatches(source, /^\s*import\s+["']([^"'\r\n]+)["']/gm, "generic", addSpec);
    collectRegexMatches(source, /\bimport\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g, "generic", addSpec);
    collectRegexMatches(source, /\brequire\s*\(\s*["']([^"'\r\n]+)["']\s*\)/g, "generic", addSpec);
  }

  if (isCss || isHtml) {
    collectRegexMatches(
      source,
      /@import\s+(?:url\(\s*)?["']?([^"')\r\n\s]+)["']?\s*\)?/gi,
      "generic",
      addSpec
    );
    collectRegexMatches(source, /\burl\(\s*["']?([^"')\r\n]+)["']?\s*\)/gi, "generic", addSpec);
  }

  if (isCpp) {
    collectRegexMatches(source, /^\s*#\s*include\s*"([^"\r\n]+)"/gm, "c_include", addSpec);
  }

  if (isPy) {
    collectRegexMatches(
      source,
      /^\s*from\s+(\.+[A-Za-z0-9_.]*|[A-Za-z0-9_.]+)\s+import\b/gm,
      "python",
      addSpec
    );
    const importLineRe = /^\s*import\s+([^\r\n#;]+)/gm;
    let m;
    while ((m = importLineRe.exec(source)) !== null) {
      const clause = m[1] || "";
      for (const part of clause.split(",")) {
        const modToken = part.trim().split(/\s+/)[0] || "";
        if (modToken && /^[A-Za-z_][A-Za-z0-9_.]*$/.test(modToken)) {
          addSpec(modToken, "python");
        }
      }
    }
  }

  if (isRust) {
    collectRegexMatches(
      source,
      /^\s*(?:pub(?:\([^)\r\n]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/gm,
      "rust",
      addSpec
    );
  }

  if (isGo) {
    collectRegexMatches(
      source,
      /^\s*import\s+(?:[A-Za-z_][A-Za-z0-9_]*|\.|_)?\s*"([^"\r\n]+)"/gm,
      "go",
      addSpec
    );
    const goBlockRe = /^\s*import\s*\(([\s\S]*?)\)/gm;
    let gb;
    while ((gb = goBlockRe.exec(source)) !== null) {
      collectRegexMatches(gb[1] || "", /"([^"\r\n]+)"/g, "go", addSpec);
    }
  }

  if (isJava) {
    collectRegexMatches(
      source,
      /^\s*import\s+(?:static\s+)?([A-Za-z_][A-Za-z0-9_.]*(?:\.\*)?)\s*;/gm,
      "java",
      addSpec
    );
  }

  if (isCs) {
    collectRegexMatches(
      source,
      /^\s*(?:global\s+)?using\s+(?:static\s+)?(?:[A-Za-z_][A-Za-z0-9_]*\s*=\s*)?([A-Za-z_][A-Za-z0-9_.]*)\s*;/gm,
      "csharp",
      addSpec
    );
  }

  return specs;
}

/**
 * Construye índices rápidos de rutas del proyecto excluyendo artefactos ignorados.
 * @param {Array<string | { path?: string, name?: string, id?: string }>} entries
 */
export function buildProjectPathIndex(entries) {
  const exactSet = new Set();
  const lowerMap = new Map();
  const byBasename = new Map();

  for (const item of entries || []) {
    const rawPath = typeof item === "string" ? item : item?.path || item?.name || item?.id || "";
    const norm = normalizePath(rawPath);
    if (!norm || isIgnoredPreviewPath(norm)) continue;
    if (exactSet.has(norm)) continue;
    exactSet.add(norm);
    const lower = norm.toLowerCase();
    if (!lowerMap.has(lower)) {
      lowerMap.set(lower, norm);
    }
    const base = (norm.split("/").pop() || norm).toLowerCase();
    if (!byBasename.has(base)) {
      byBasename.set(base, []);
    }
    byBasename.get(base).push(norm);
  }

  return { exactSet, lowerMap, byBasename };
}

function lookupProjectPath(candidate, pathIndex) {
  const norm = normalizePath(candidate);
  if (!norm) return null;
  if (pathIndex.exactSet.has(norm)) return norm;
  return pathIndex.lowerMap.get(norm.toLowerCase()) || null;
}

function resolveGenericCandidates(baseCandidates, pathIndex) {
  for (const base of baseCandidates) {
    const cleanBase = normalizePath(base);
    if (!cleanBase) continue;
    const direct = lookupProjectPath(cleanBase, pathIndex);
    if (direct) return direct;
    for (const ext of GENERIC_EXTENSIONS) {
      const withExt = lookupProjectPath(`${cleanBase}${ext}`, pathIndex);
      if (withExt) return withExt;
    }
    for (const idxSuffix of INDEX_SUFFIXES) {
      const withIdx = lookupProjectPath(`${cleanBase}${idxSuffix}`, pathIndex);
      if (withIdx) return withIdx;
    }
  }
  return null;
}

/**
 * Resuelve un especificador extraído contra el índice real de rutas del proyecto.
 * @param {string | { raw: string, kind?: string }} spec
 * @param {string} sourceFilePath
 * @param {{ exactSet: Set<string>, lowerMap: Map<string, string>, byBasename: Map<string, string[]> }} pathIndex
 * @returns {string | null}
 */
export function resolveSpecifierToProjectPath(spec, sourceFilePath, pathIndex) {
  if (!pathIndex || pathIndex.exactSet.size === 0) return null;
  const raw = typeof spec === "string" ? spec : spec?.raw || "";
  const kind = typeof spec === "string" ? "generic" : spec?.kind || "generic";

  let cleaned = String(raw || "").trim();
  if (!cleaned || cleaned.startsWith("#") || cleaned.startsWith("?")) return null;
  if (EXTERNAL_SCHEME_RE.test(cleaned)) return null;

  const hashIdx = cleaned.indexOf("#");
  if (hashIdx !== -1) cleaned = cleaned.slice(0, hashIdx);
  const queryIdx = cleaned.indexOf("?");
  if (queryIdx !== -1) cleaned = cleaned.slice(0, queryIdx);
  cleaned = cleaned.trim();
  if (!cleaned) return null;

  try {
    cleaned = decodeURIComponent(cleaned);
  } catch {
    // Mantener cadena original si no es percent-encoding válido
  }

  const sourceNorm = normalizePath(sourceFilePath);
  const sourceDir = getParentFolder(sourceNorm);

  if (kind === "python") {
    let dotCount = 0;
    while (dotCount < cleaned.length && cleaned[dotCount] === ".") {
      dotCount += 1;
    }
    const modRemainder = cleaned.slice(dotCount).replace(/\.+/g, "/");
    if (dotCount > 0) {
      const dirParts = sourceDir ? sourceDir.split("/").filter(Boolean) : [];
      const pops = Math.max(0, dotCount - 1);
      if (pops > dirParts.length) return null;
      const anchorDir = dirParts.slice(0, dirParts.length - pops).join("/");
      const base = anchorDir && modRemainder ? `${anchorDir}/${modRemainder}` : modRemainder || anchorDir;
      if (!base) return null;
      return (
        lookupProjectPath(`${base}.py`, pathIndex) ||
        lookupProjectPath(`${base}/__init__.py`, pathIndex)
      );
    }
    const modPath = modRemainder.replace(/^\/+/, "");
    if (!modPath) return null;
    return (
      lookupProjectPath(`${modPath}.py`, pathIndex) ||
      lookupProjectPath(`${modPath}/__init__.py`, pathIndex) ||
      (sourceDir
        ? lookupProjectPath(`${sourceDir}/${modPath}.py`, pathIndex) ||
          lookupProjectPath(`${sourceDir}/${modPath}/__init__.py`, pathIndex)
        : null)
    );
  }

  if (kind === "rust") {
    const modName = cleaned.replace(/^\/+|\/+$/g, "");
    if (!modName) return null;
    const baseSource = (sourceNorm.split("/").pop() || "").toLowerCase();
    const candidates = [
      sourceDir ? `${sourceDir}/${modName}.rs` : `${modName}.rs`,
      sourceDir ? `${sourceDir}/${modName}/mod.rs` : `${modName}/mod.rs`
    ];
    if (baseSource && baseSource !== "mod.rs" && baseSource !== "lib.rs" && baseSource !== "main.rs") {
      const stem = baseSource.replace(/\.rs$/, "");
      if (stem) {
        candidates.push(sourceDir ? `${sourceDir}/${stem}/${modName}.rs` : `${stem}/${modName}.rs`);
      }
    }
    for (const cand of candidates) {
      const found = lookupProjectPath(cand, pathIndex);
      if (found) return found;
    }
    return null;
  }

  if (kind === "go") {
    const cleanPkg = cleaned.replace(/^\/+|\/+$/g, "");
    if (!cleanPkg) return null;
    const pkgParts = cleanPkg.split("/").filter(Boolean);
    const lastSeg = pkgParts[pkgParts.length - 1] || "";
    const candidates = [];
    for (let start = 0; start < pkgParts.length; start += 1) {
      const suffix = pkgParts.slice(start).join("/");
      if (suffix) candidates.push(suffix.toLowerCase());
    }
    const allGo = [...pathIndex.exactSet].filter((p) => p.toLowerCase().endsWith(".go") && !p.toLowerCase().endsWith("_test.go"));
    for (const suf of candidates) {
      const match = allGo.find((p) => {
        const dir = getParentFolder(p).toLowerCase();
        return dir === suf || dir.endsWith(`/${suf}`);
      });
      if (match) return match;
    }
    if (lastSeg) {
      const byFile = pathIndex.byBasename.get(`${lastSeg.toLowerCase()}.go`) || [];
      if (byFile.length > 0) return byFile[0];
    }
    return null;
  }

  if (kind === "java") {
    const cleanJava = cleaned.replace(/\.\*$/, "");
    const relPath = cleanJava.replace(/\./g, "/");
    if (!relPath) return null;
    const candidates = [
      `${relPath}.java`,
      `src/main/java/${relPath}.java`,
      `src/${relPath}.java`
    ];
    for (const cand of candidates) {
      const hit = lookupProjectPath(cand, pathIndex);
      if (hit) return hit;
    }
    const segs = cleanJava.split(".").filter(Boolean);
    const clsName = segs[segs.length - 1] || "";
    if (clsName) {
      const byBase = pathIndex.byBasename.get(`${clsName.toLowerCase()}.java`) || [];
      if (byBase.length === 1) return byBase[0];
      if (segs.length >= 2) {
        const suffix = `${segs.slice(-2).join("/")}.java`.toLowerCase();
        const hit = byBase.find((p) => p.toLowerCase().endsWith(suffix));
        if (hit) return hit;
      }
    }
    return null;
  }

  if (kind === "csharp") {
    const relNs = cleaned.replace(/\./g, "/");
    if (!relNs) return null;
    const candidates = [
      `${relNs}.cs`,
      `src/${relNs}.cs`
    ];
    for (const cand of candidates) {
      const hit = lookupProjectPath(cand, pathIndex);
      if (hit) return hit;
    }
    const segs = cleaned.split(".").filter(Boolean);
    const last = segs[segs.length - 1] || "";
    const lowerRel = relNs.toLowerCase();
    const allCs = [...pathIndex.exactSet].filter((p) => p.toLowerCase().endsWith(".cs"));
    const dirHit = allCs.find((p) => {
      const dir = getParentFolder(p).toLowerCase();
      return dir === lowerRel || dir.endsWith(`/${lowerRel}`);
    });
    if (dirHit) return dirHit;
    if (last) {
      const byBase = pathIndex.byBasename.get(`${last.toLowerCase()}.cs`) || [];
      if (byBase.length === 1) return byBase[0];
    }
    return null;
  }

  if (kind === "c_include") {
    const directRel = lookupProjectPath(resolveRelativePath(sourceDir, cleaned), pathIndex);
    if (directRel) return directRel;
    const normClean = normalizePath(cleaned);
    const rootHit = lookupProjectPath(normClean, pathIndex);
    if (rootHit) return rootHit;
    const incHit = lookupProjectPath(`include/${normClean}`, pathIndex);
    if (incHit) return incHit;
    const baseLower = (normClean.split("/").pop() || "").toLowerCase();
    const matches = pathIndex.byBasename.get(baseLower) || [];
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      const sameDirMatch = matches.find((m) => getParentFolder(m) === sourceDir);
      if (sameDirMatch) return sameDirMatch;
      const includeDirMatch = matches.find((m) => /(?:^|\/)include\//i.test(m));
      if (includeDirMatch) return includeDirMatch;
    }
    return null;
  }

  const baseCandidates = [];
  if (cleaned.startsWith("/")) {
    baseCandidates.push(normalizePath(cleaned));
  } else {
    baseCandidates.push(resolveRelativePath(sourceDir, cleaned));
    if (!cleaned.startsWith("./") && !cleaned.startsWith("../")) {
      const rootCand = normalizePath(cleaned);
      if (rootCand && !baseCandidates.includes(rootCand)) {
        baseCandidates.push(rootCand);
      }
    }
  }
  return resolveGenericCandidates(baseCandidates, pathIndex);
}

/**
 * Encuentra pares cabecera/implementación en C/C++ para el archivo activo.
 * @param {string} activePath
 * @param {{ exactSet: Set<string>, lowerMap: Map<string, string>, byBasename: Map<string, string[]> }} pathIndex
 * @returns {string[]}
 */
function findPairedHeaderOrSourcePaths(activePath, pathIndex) {
  const norm = normalizePath(activePath);
  if (!norm || !pathIndex || pathIndex.exactSet.size === 0) return [];
  const base = norm.split("/").pop() || "";
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) return [];
  const stem = base.slice(0, dotIdx);
  const ext = base.slice(dotIdx + 1).toLowerCase();

  let targetExts = null;
  let lookingForHeader = false;
  if (C_SOURCE_EXTS.has(ext)) {
    targetExts = C_HEADER_EXTS;
    lookingForHeader = true;
  } else if (C_HEADER_EXTS.has(ext)) {
    targetExts = C_SOURCE_EXTS;
  } else {
    return [];
  }

  const dir = getParentFolder(norm);
  const candidateDirs = [];
  if (dir) {
    candidateDirs.push(dir);
    if (lookingForHeader && /(?:^|\/)src(?:\/|$)/i.test(dir)) {
      candidateDirs.push(dir.replace(/(^|\/)src(\/|$)/i, "$1include$2"));
    } else if (!lookingForHeader && /(?:^|\/)include(?:\/|$)/i.test(dir)) {
      candidateDirs.push(dir.replace(/(^|\/)include(\/|$)/i, "$1src$2"));
    }
  } else {
    candidateDirs.push("");
  }
  const fallbackRootDir = lookingForHeader ? "include" : "src";
  if (!candidateDirs.includes(fallbackRootDir)) {
    candidateDirs.push(fallbackRootDir);
  }

  const matches = [];
  const seen = new Set([norm]);
  const pushHit = (hit) => {
    if (hit && !seen.has(hit)) {
      seen.add(hit);
      matches.push(hit);
    }
  };

  for (const candDir of candidateDirs) {
    for (const targetExt of targetExts) {
      const candPath = candDir ? `${candDir}/${stem}.${targetExt}` : `${stem}.${targetExt}`;
      pushHit(lookupProjectPath(candPath, pathIndex));
    }
  }

  for (const targetExt of targetExts) {
    const baseKey = `${stem}.${targetExt}`.toLowerCase();
    const byName = pathIndex.byBasename.get(baseKey) || [];
    if (byName.length === 1) {
      pushHit(byName[0]);
    }
  }

  return matches;
}

/**
 * Analiza las relaciones entrantes, salientes y pares cabecera/fuente del archivo activo en el proyecto.
 * @param {any} snapshot
 * @param {{ excludeIds?: Set<string> }} [options]
 */
export function analyzeProjectRelationships(snapshot, { excludeIds } = {}) {
  const excluded = new Set();
  if (excludeIds) {
    for (const id of excludeIds) {
      if (!id) continue;
      excluded.add(String(id));
      const norm = normalizePath(id);
      if (norm) excluded.add(norm);
    }
  }

  const entryMap = new Map();
  const textRecordMap = new Map();

  const registerEntry = (rawEntry, isActive = false) => {
    if (!rawEntry) return;
    const rawPath =
      typeof rawEntry === "string" ? rawEntry : rawEntry.path || rawEntry.name || rawEntry.id || "";
    const norm = normalizePath(rawPath);
    if (!norm || isIgnoredPreviewPath(norm)) return;

    const existing = entryMap.get(norm);
    const isBinary = Boolean(rawEntry?.isBinary);
    const lang = rawEntry?.lang || existing?.lang || "";
    entryMap.set(norm, {
      id: rawEntry?.id || existing?.id || norm,
      path: norm,
      isBinary: existing ? (existing.isBinary && isBinary) : isBinary,
      lang,
      isActive: Boolean(existing?.isActive || isActive)
    });

    const hasLoadedText =
      !isBinary &&
      rawEntry?.contentLoaded !== false &&
      typeof rawEntry?.content === "string";
    if (hasLoadedText) {
      textRecordMap.set(norm, {
        id: rawEntry.id || norm,
        path: norm,
        name: rawEntry.name || norm,
        lang: rawEntry.lang || "",
        content: rawEntry.content,
        contentLoaded: true,
        isBinary: false
      });
    }
  };

  for (const e of snapshot?.allProjectEntries || []) registerEntry(e, false);
  for (const e of snapshot?.projectFiles || []) registerEntry(e, false);
  for (const e of snapshot?.otherOpenFiles || []) registerEntry(e, false);
  if (snapshot?.activeFile) registerEntry(snapshot.activeFile, true);

  const allEntries = [...entryMap.values()];
  const pathIndex = buildProjectPathIndex(allEntries);

  const activeRawPath =
    snapshot?.activeFile?.path || snapshot?.activeFile?.name || snapshot?.activeFile?.id || "";
  const activePath = activeRawPath ? normalizePath(activeRawPath) : "";
  const activeFolder = activePath ? getParentFolder(activePath) : "";

  const outgoing = [];
  const outgoingSet = new Set();
  if (activePath && typeof snapshot?.activeFile?.content === "string") {
    const specs = extractFileReferenceSpecifiers(snapshot.activeFile.content, activePath);
    for (const spec of specs) {
      const resolved = resolveSpecifierToProjectPath(spec, activePath, pathIndex);
      if (resolved && resolved !== activePath && !outgoingSet.has(resolved)) {
        outgoingSet.add(resolved);
        outgoing.push(resolved);
      }
    }
  }

  const paired = [];
  const pairedSet = new Set();
  if (activePath) {
    for (const p of findPairedHeaderOrSourcePaths(activePath, pathIndex)) {
      if (p && p !== activePath && !outgoingSet.has(p) && !pairedSet.has(p)) {
        pairedSet.add(p);
        paired.push(p);
      }
    }
  }

  const incoming = [];
  const incomingSet = new Set();
  if (activePath) {
    let scannedFiles = 0;
    let scannedChars = 0;
    for (const [candidatePath, rec] of textRecordMap.entries()) {
      if (candidatePath === activePath) continue;
      if (scannedFiles >= MAX_REVERSE_SCAN_FILES || scannedChars >= MAX_REVERSE_SCAN_CHARS) {
        break;
      }
      const content = rec.content || "";
      if (!content) continue;
      scannedFiles += 1;
      scannedChars += Math.min(content.length, MAX_SCAN_CHARS_PER_FILE);
      const specs = extractFileReferenceSpecifiers(content, candidatePath);
      for (const spec of specs) {
        const resolved = resolveSpecifierToProjectPath(spec, candidatePath, pathIndex);
        if (resolved === activePath) {
          if (!incomingSet.has(candidatePath)) {
            incomingSet.add(candidatePath);
            incoming.push(candidatePath);
          }
          break;
        }
      }
    }
  }

  const relatedTextFiles = [];
  const seenRelated = new Set();
  const tryPushRelated = (relPath, relation) => {
    if (relatedTextFiles.length >= MAX_AUTO_RELATED_FILES) return;
    if (!relPath || relPath === activePath || seenRelated.has(relPath)) return;
    const rec = textRecordMap.get(relPath);
    if (!rec) return;
    if (excluded.has(relPath) || excluded.has(String(rec.id))) return;
    seenRelated.add(relPath);
    relatedTextFiles.push({ file: rec, relation });
  };

  for (const p of outgoing) tryPushRelated(p, "referenciado por el archivo activo");
  for (const p of paired) tryPushRelated(p, "par cabecera/implementación");
  for (const p of incoming) tryPushRelated(p, "referencia al archivo activo");

  return {
    activePath,
    activeFolder,
    allEntries,
    outgoing,
    paired,
    incoming,
    relatedTextFiles
  };
}

function formatRelationList(paths) {
  const safe = paths.slice(0, MAX_RELATION_LIST_ITEMS).map((p) => sanitizePromptLabel(p));
  const extra = paths.length - safe.length;
  return extra > 0 ? `${safe.join(", ")} (+${extra} más)` : safe.join(", ");
}

/**
 * Formatea un resumen compacto del proyecto, carpeta activa, listado de archivos y correlatividad.
 * @param {any} snapshot
 * @param {ReturnType<typeof analyzeProjectRelationships>} analysis
 * @returns {string}
 */
export function buildProjectStructureSummary(snapshot, analysis) {
  const projectName = sanitizePromptLabel(snapshot?.projectName || "");
  const gh = snapshot?.githubRepo;
  const hasGhRepo = Boolean(gh && gh.owner && gh.repo);
  const allEntries = analysis?.allEntries || [];
  const activePath = analysis?.activePath || "";
  const activeFolder = analysis?.activeFolder || "";
  const outgoing = analysis?.outgoing || [];
  const paired = analysis?.paired || [];
  const incoming = analysis?.incoming || [];
  const hasRelations = outgoing.length > 0 || paired.length > 0 || incoming.length > 0;

  if (!projectName && !hasGhRepo && allEntries.length < 2 && !activeFolder && !hasRelations) {
    return "";
  }

  const lines = ["\n--- CONTEXTO DEL PROYECTO Y CARPETA ACTUAL ---"];

  if (hasGhRepo) {
    const owner = sanitizePromptLabel(gh.owner);
    const repo = sanitizePromptLabel(gh.repo);
    const branch = sanitizePromptLabel(gh.branch || "");
    const labelName = projectName || `${owner}/${repo}`;
    lines.push(
      `Proyecto: ${labelName} (GitHub: ${owner}/${repo}${branch ? `, rama ${branch}` : ""})`
    );
  } else if (projectName) {
    lines.push(`Proyecto local: ${projectName}`);
  }

  if (activePath) {
    lines.push(`Carpeta actual: ${activeFolder ? sanitizePromptLabel(activeFolder) : "(raíz del proyecto)"}`);
  }

  if (allEntries.length >= 2 || activeFolder) {
    const relatedSet = new Set([...outgoing, ...paired, ...incoming]);
    const sameFolder = [];
    const relatedRest = [];
    const otherFiles = [];

    for (const entry of allEntries) {
      const folder = getParentFolder(entry.path);
      if (activePath && folder === activeFolder) {
        sameFolder.push(entry);
      } else if (relatedSet.has(entry.path)) {
        relatedRest.push(entry);
      } else {
        otherFiles.push(entry);
      }
    }

    const byPathAsc = (a, b) => a.path.localeCompare(b.path);
    sameFolder.sort((a, b) => {
      if (a.path === activePath) return -1;
      if (b.path === activePath) return 1;
      return byPathAsc(a, b);
    });
    relatedRest.sort(byPathAsc);
    otherFiles.sort(byPathAsc);

    const selected = [];
    const selectedPaths = new Set();
    const pushEntry = (entry) => {
      if (selected.length >= MAX_PROJECT_TREE_ENTRIES || selectedPaths.has(entry.path)) return;
      selectedPaths.add(entry.path);
      selected.push(entry);
    };

    for (const e of sameFolder.slice(0, MAX_SAME_FOLDER_ENTRIES)) pushEntry(e);
    for (const e of relatedRest) pushEntry(e);
    for (const e of otherFiles) pushEntry(e);
    for (const e of sameFolder.slice(MAX_SAME_FOLDER_ENTRIES)) pushEntry(e);

    if (selected.length > 0) {
      lines.push(`Archivos del proyecto (${allEntries.length} total):`);
      for (const e of selected) {
        const isCurrent = Boolean(activePath && e.path === activePath);
        lines.push(
          `- ${sanitizePromptLabel(e.path)}${isCurrent ? " (activo)" : ""}${e.isBinary ? " [binario]" : ""}`
        );
      }
      const omitted = allEntries.filter((e) => !selectedPaths.has(e.path));
      if (omitted.length > 0) {
        const folderCounts = new Map();
        for (const e of omitted) {
          const slashIdx = e.path.indexOf("/");
          const topDir = slashIdx === -1 ? "(raíz)" : `${e.path.slice(0, slashIdx)}/`;
          folderCounts.set(topDir, (folderCounts.get(topDir) || 0) + 1);
        }
        const topSummary = [...folderCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6)
          .map(([dir, count]) => `${sanitizePromptLabel(dir)} (${count})`)
          .join(", ");
        lines.push(`... (+${omitted.length} archivos más en: ${topSummary})`);
      }
    }
  }

  if (hasRelations) {
    lines.push("Correlatividad del archivo activo:");
    if (outgoing.length > 0) {
      lines.push(`- Referencia a: ${formatRelationList(outgoing)}`);
    }
    if (paired.length > 0) {
      lines.push(`- Par cabecera/implementación: ${formatRelationList(paired)}`);
    }
    if (incoming.length > 0) {
      lines.push(`- Referenciado por: ${formatRelationList(incoming)}`);
    }
  }

  return lines.join("\n");
}
