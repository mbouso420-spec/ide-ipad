import { loadAcornModule } from "../editor/liveLinter.js";
import { normalizePath } from "../storage/workspaceDb.js";
import { instrumentLoops } from "../preview/loopGuard.js";
import {
  isBlockedPreviewUrlScheme,
  isIgnoredPreviewPath,
  buildSafeImageDataUrl,
  ensureOriginPreconnect,
  getStrictOfflinePreviewMode
} from "../preview/previewUtils.js";
import { PYTHON_FS_SAFE_EXTENSIONS, MAX_PYTHON_FS_FILES } from "../preview/pythonRunner.js";
import { downloadBlob, escapeHtml, isTouchOrMobileDevice } from "../utils/dom.js";
import { readStoredValue, saveStoredValue } from "../utils/storage.js";
import { createPreviewConsolePanel } from "./preview/previewConsolePanel.js";
import { createDeviceFrameController } from "./preview/deviceFrameController.js";
import { confirmDialogAsync } from "./confirmDialog.js";
import { getLanguage, t } from "../i18n/i18n.js";

const PREVIEW_DOCK_MODE_KEY = "ide.preview.dockMode";
const PREVIEW_AUTORELOAD_KEY = "ide.preview.autoReload";
const PREVIEW_DOCK_WIDTH_KEY = "ide.preview.dockWidth";
const DOCK_MIN_VIEWPORT_WIDTH = 900;
const DOCK_MIN_WIDTH = 300;
const DOCK_DEFAULT_WIDTH = 440;
const AUTO_RELOAD_DEBOUNCE_MS = 650;

function defaultGenerateBridgeNonce() {
  try {
    if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    /* fallback para entornos de prueba sin WebCrypto */
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

const PREVIEW_SANDBOX_BY_MODE = Object.freeze({
  markdown: "",
  json: "",
  css: "",
  image: "allow-scripts",
  python: "allow-scripts",
  sql: "allow-scripts",
  web: "allow-scripts allow-forms allow-popups"
});

const JSON_EXTENSIONS = new Set(["json"]);
const MAX_JSON_TREE_NODES = 600;
const MAX_JSON_TREE_DEPTH = 10;

function renderJsonTreeNode(key, value, depth, budget) {
  const keyHtml = key !== null ? `<span class="jk">"${escapeHtml(String(key))}"</span>: ` : "";
  if (budget.count >= MAX_JSON_TREE_NODES) {
    return `<div class="jl">${keyHtml}<span class="jt">…</span></div>`;
  }
  budget.count += 1;

  if (value === null) {
    return `<div class="jl">${keyHtml}<span class="jnull">null</span></div>`;
  }
  const type = typeof value;
  if (type === "boolean") {
    return `<div class="jl">${keyHtml}<span class="jbool">${value ? "true" : "false"}</span></div>`;
  }
  if (type === "number") {
    return `<div class="jl">${keyHtml}<span class="jnum">${escapeHtml(String(value))}</span></div>`;
  }
  if (type === "string") {
    return `<div class="jl">${keyHtml}<span class="jstr">"${escapeHtml(value)}"</span></div>`;
  }
  if (Array.isArray(value)) {
    const countLabel = escapeHtml(t("preview.json.items", { count: value.length }));
    if (value.length === 0) {
      return `<div class="jl">${keyHtml}<span class="jp">[]</span></div>`;
    }
    if (depth >= MAX_JSON_TREE_DEPTH) {
      return `<div class="jl">${keyHtml}<span class="jp">[ ${countLabel} ]</span></div>`;
    }
    const openAttr = depth < 2 ? " open" : "";
    const children = value
      .map((item, idx) => renderJsonTreeNode(null, item, depth + 1, budget) || String(idx))
      .join("");
    return `<details class="jd"${openAttr}><summary>${keyHtml}<span class="jp">[</span> <span class="jm">${countLabel}</span> <span class="jp">]</span></summary><div class="jc">${children}</div></details>`;
  }
  if (type === "object") {
    const keys = Object.keys(value);
    const countLabel = escapeHtml(t("preview.json.keys", { count: keys.length }));
    if (keys.length === 0) {
      return `<div class="jl">${keyHtml}<span class="jp">{}</span></div>`;
    }
    if (depth >= MAX_JSON_TREE_DEPTH) {
      return `<div class="jl">${keyHtml}<span class="jp">{ ${countLabel} }</span></div>`;
    }
    const openAttr = depth < 2 ? " open" : "";
    const children = keys
      .map((k) => renderJsonTreeNode(k, value[k], depth + 1, budget))
      .join("");
    return `<details class="jd"${openAttr}><summary>${keyHtml}<span class="jp">{</span> <span class="jm">${countLabel}</span> <span class="jp">}</span></summary><div class="jc">${children}</div></details>`;
  }
  return `<div class="jl">${keyHtml}${escapeHtml(String(value))}</div>`;
}

function buildStandaloneJsonPreview(jsonFile) {
  const raw = typeof jsonFile?.content === "string" ? jsonFile.content : "";
  const csp = "default-src 'none'; style-src 'unsafe-inline';";
  let statusClass = "ok";
  let statusText = "";
  let bodyHtml = "";
  let formatted = raw;

  if (!raw.trim()) {
    statusClass = "warn";
    statusText = escapeHtml(t("preview.json.empty"));
    bodyHtml = `<pre class="raw"></pre>`;
  } else {
    try {
      const parsed = JSON.parse(raw);
      formatted = JSON.stringify(parsed, null, 2);
      const summary = Array.isArray(parsed)
        ? ` · ${escapeHtml(t("preview.json.items", { count: parsed.length }))}`
        : parsed && typeof parsed === "object"
          ? ` · ${escapeHtml(t("preview.json.keys", { count: Object.keys(parsed).length }))}`
          : "";
      statusText = `${escapeHtml(t("preview.json.valid"))}${summary}`;
      bodyHtml = `<div class="tree">${renderJsonTreeNode(null, parsed, 0, { count: 0 })}</div>`;
    } catch (err) {
      statusClass = "err";
      const message = err instanceof Error ? err.message : String(err);
      statusText = escapeHtml(t("preview.json.invalid", { message }));
      bodyHtml = `<pre class="raw">${escapeHtml(raw)}</pre>`;
    }
  }

  const html = `<!doctype html>
<html lang="${escapeHtml(getLanguage())}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; padding: 16px; font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: #0f131a; color: #e6edf3; }
  .status { display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px; border-radius: 6px; margin-bottom: 12px; font-weight: 600; font-size: 12px; }
  .status.ok { background: rgba(46, 160, 67, 0.16); color: #7ee787; border: 1px solid rgba(46, 160, 67, 0.35); }
  .status.warn { background: rgba(210, 153, 34, 0.16); color: #e3b341; border: 1px solid rgba(210, 153, 34, 0.35); }
  .status.err { background: rgba(248, 81, 73, 0.16); color: #ffa198; border: 1px solid rgba(248, 81, 73, 0.35); }
  .jd { margin-left: 14px; }
  .jd > summary { cursor: pointer; list-style-position: outside; padding: 1px 0; }
  .jc { margin-left: 14px; border-left: 1px solid rgba(139, 148, 158, 0.28); padding-left: 10px; }
  .jl { padding: 1px 0; white-space: pre-wrap; word-break: break-word; }
  .jk { color: #79c0ff; }
  .jstr { color: #a5d6ff; }
  .jnum { color: #f2cc60; }
  .jbool { color: #ff7b72; font-weight: 600; }
  .jnull { color: #8b949e; font-style: italic; }
  .jp, .jt { color: #8b949e; }
  .jm { color: #8b949e; font-size: 11px; }
  .raw { margin: 0; white-space: pre-wrap; word-break: break-word; padding: 12px; border-radius: 8px; background: rgba(255,255,255,0.04); }
</style>
</head>
<body>
  <div class="status ${statusClass}">${statusText}</div>
  ${bodyHtml}
</body>
</html>`;
  return { html, formatted };
}

function buildStandaloneCssPreview(cssFile, { strictOffline = false } = {}) {
  const rawCss = typeof cssFile?.content === "string" ? cssFile.content : "";
  const safeCss = rawCss.replace(/<\/style/gi, "<\\/style");
  const csp = strictOffline
    ? "default-src 'none'; style-src 'unsafe-inline'; img-src data:;"
    : "default-src 'none'; style-src 'unsafe-inline'; img-src data: https:;";
  return `<!doctype html>
<html lang="${escapeHtml(getLanguage())}">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<style>
  body { font-family: system-ui, -apple-system, sans-serif; margin: 24px; line-height: 1.5; }
  .studio-css-demo { display: grid; gap: 16px; max-width: 720px; }
  .studio-css-card { padding: 16px; border: 1px solid #cbd5e1; border-radius: 8px; }
  .studio-css-row { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
</style>
<style>${safeCss}</style>
</head>
<body>
  <main class="studio-css-demo container">
    <header>
      <h1>${escapeHtml(t("preview.css.showcaseHeading"))}</h1>
      <p>${escapeHtml(t("preview.css.showcaseLead"))}</p>
    </header>
    <section class="card studio-css-card">
      <h2>${escapeHtml(t("preview.css.showcaseCardTitle"))}</h2>
      <p>${escapeHtml(t("preview.css.showcaseCardBody"))}</p>
      <div class="studio-css-row">
        <button type="button" class="btn btn-primary">${escapeHtml(t("preview.css.showcaseButton"))}</button>
        <a href="#">${escapeHtml(t("preview.css.showcaseLink"))}</a>
      </div>
    </section>
    <form class="studio-css-card">
      <label for="demo-input">${escapeHtml(t("preview.css.showcaseInputLabel"))}</label><br />
      <input id="demo-input" type="text" placeholder="${escapeHtml(t("preview.css.showcaseInputPlaceholder"))}" />
    </form>
  </main>
</body>
</html>`;
}

const BRIDGE_SANDBOX_MODES = new Set(["web", "sql", "python"]);

let sqlRunnerModPromise = null;
let sqlRunnerModCache = null;
function loadSqlRunner() {
  if (!sqlRunnerModPromise) {
    sqlRunnerModPromise = import("../preview/sqlRunner.js")
      .then((mod) => {
        sqlRunnerModCache = mod;
        return mod;
      })
      .catch((err) => {
        sqlRunnerModPromise = null;
        throw err;
      });
  }
  return sqlRunnerModPromise;
}

let cRunnerModPromise = null;
function loadCRunner() {
  if (!cRunnerModPromise) {
    cRunnerModPromise = import("../preview/cRunner.js").catch((err) => {
      cRunnerModPromise = null;
      throw err;
    });
  }
  return cRunnerModPromise;
}

let acornModule = null;

/** Carga (una sola vez, compartida con liveLinter) el analizador de JS usado para proteger bucles. */
async function loadAcorn() {
  if (acornModule) return acornModule;
  const mod = await loadAcornModule();
  if (mod && typeof mod.parse === "function") {
    acornModule = mod;
  }
  return acornModule;
}

/** Inserta el guardián de bucles si el analizador está disponible. */
function guardJs(code, isModule = false) {
  if (!acornModule) return code;
  return instrumentLoops(code, acornModule, { module: isModule }).code;
}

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
  getFileExtension,
  getParentFolder,
  buildWorkspaceAssetMap,
  extractReferencedAssetPaths,
  extractCssImportPaths,
  extractModuleDependencyPaths,
  extractTextAssetPaths,
  createProjectAssetHelpers,
  isSensitivePreviewAssetPath,
  getSavedPreviewHtml,
  savePreviewHtml,
  findBestHtmlEntrypoint,
  findTargetHtmlFile,
  bundleHtmlWithFolderAssets,
  buildStandaloneJsPreview,
  buildStandaloneTsPreview,
  buildStandalonePythonPreview,
  buildMarkdownPreview,
  IMAGE_EXTENSIONS,
  buildStandaloneImagePreview
} from "../preview/htmlBundler.js";

export * from "../preview/htmlBundler.js";

/**
 * Vista previa contextual según la pestaña activa:
 * - Si la pestaña es .html -> "Vista previa de HTML" (ensambla CSS y JS de su misma carpeta/subcarpetas).
 * - Si la pestaña es .js   -> "Vista previa de JS" (ejecuta el JS mostrando su salida en pantalla y consola,
 *                             o junto al HTML de su misma carpeta si forman un proyecto web conjunto).
 * - Si la pestaña es .py   -> "Vista previa de Python" (ejecuta Python 3 real en el navegador vía Pyodide WebAssembly,
 *                             incluyendo módulos .py vecinos de su misma carpeta, print() e input()).
 * - Si la pestaña es .css  -> "Vista previa de CSS" (aplica sobre el HTML de su misma carpeta si existe).
 * - Si la pestaña es .ts/.tsx, .md, .sql, .c/.cpp/.rs/.go/.java/.cs o imagen -> ejecuta el motor contextual correspondiente.
 * - Cualquier otro archivo no soportado -> informa claramente que la vista previa no está disponible.
 */
export function initLivePreviewModal({
  getWorkspaceSnapshot,
  onBeforePreview,
  onClosePreview,
  onErrorMarker,
  onClearErrorMarkers,
  onGoToLine,
  onOpenFileAtLine = null,
  onAskAiFix = null,
  onConsoleEvent = null,
  ensureFileLoaded,
  ensureFilesLoaded,
  bindOpenButton = true,
  generateBridgeNonce = defaultGenerateBridgeNonce
}) {
  const openBtn = document.getElementById("btn-live-preview");
  const dialog = document.getElementById("preview-dialog");
  const dockPanel = document.getElementById("preview-dock-panel");
  const dockResizer = document.getElementById("resizer-preview-dock");
  const dockBtn = document.getElementById("btn-preview-dock");
  const autoReloadBtn = document.getElementById("btn-preview-autoreload");
  const previewShell = dialog?.querySelector?.(".preview-dialog-shell") || null;
  const titleEl = document.getElementById("preview-dialog-title");
  const fileBadgeEl = document.getElementById("preview-file-badge");
  const jsModeBtn = document.getElementById("btn-preview-js-mode");
  const closeBtn = document.getElementById("btn-close-preview");
  const reloadBtn = document.getElementById("btn-preview-reload");
  const toggleConsoleBtn = document.getElementById("btn-preview-console");
  const clearConsoleBtn = document.getElementById("btn-preview-clear-console");
  const unavailableBox = document.getElementById("preview-unavailable-state");
  const unavailableTitleEl = document.getElementById("preview-unavailable-title");
  const unavailableDescEl = document.getElementById("preview-unavailable-desc");
  const consolePanel = document.getElementById("preview-console-panel");
  const consoleTitleEl = document.getElementById("preview-console-title");
  const consoleList = document.getElementById("preview-console-list");
  const replForm = document.getElementById("preview-repl-form");
  const replInput = document.getElementById("preview-repl-input");
  const iframeWrapper = document.getElementById("preview-iframe-wrapper");
  let iframe = document.getElementById("preview-iframe");
  const cRunnerContainer = document.getElementById("preview-c-runner");
  const pageSelect = document.getElementById("preview-page-select");
  const backBtn = document.getElementById("btn-preview-back");
  const forwardBtn = document.getElementById("btn-preview-forward");
  const navControls = dialog?.querySelector?.(".preview-nav-controls") || null;
  const deviceSwitcher = dialog?.querySelector?.(".preview-device-switcher") || null;

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  const passiveListenOpts = controller ? { passive: true, signal: controller.signal } : { passive: true };

  let hasControlledSrcdoc = false;
  let expectingControlledLoad = false;
  let expectingBlankUnload = false;
  let iframeNeedsReplacement = false;
  let previewRunSeq = 0;
  let renderSeq = 0;
  let destroyed = false;
  let previewSessionActive = false;
  let currentBridgeNonce = "";
  let activeChannelPort = null;
  let activeChannelConnected = false;
  let currentSandboxMode = "";
  let currentPreviewPath = null;
  let currentConsoleSource = "Vista previa";
  let activePreviewExt = "";
  let preferredDockMode = readStoredValue(PREVIEW_DOCK_MODE_KEY, "modal") === "dock" ? "dock" : "modal";
  let autoReloadEnabled = readStoredValue(PREVIEW_AUTORELOAD_KEY, "1") !== "0";
  let isDockedActive = false;
  let suppressDialogCloseCleanup = false;
  let autoReloadTimer = null;
  let dockDragRaf = 0;
  /** @type {"auto" | "standalone" | "folder"} */
  let jsRunOverride = "auto";
  /** @type {"auto" | "browser" | "compiler"} */
  let tsRunOverride = "auto";
  /** @type {"auto" | "standalone" | "folder"} */
  let imageRunOverride = "auto";
  let activeCRunnerDestroy = null;

  let historyStack = [];
  let historyIndex = -1;

  function closeActiveChannelPort() {
    activeChannelConnected = false;
    if (!activeChannelPort) return;
    try {
      activeChannelPort.onmessage = null;
      activeChannelPort.onmessageerror = null;
    } catch (_) {
      /* puerto ya cerrado */
    }
    try {
      if (typeof activeChannelPort.close === "function") {
        activeChannelPort.close();
      }
    } catch (_) {
      /* puerto ya cerrado */
    }
    activeChannelPort = null;
  }

  const consolePanelCtrl = createPreviewConsolePanel({
    consolePanel,
    consoleTitleEl,
    consoleList,
    toggleConsoleBtn,
    clearConsoleBtn,
    replForm,
    replInput,
    listenOpts,
    getWorkspaceSnapshot,
    getFallbackFilePath: () => currentPreviewPath || "",
    isIframeHidden: () => Boolean(iframe?.hidden),
    isDocked: () => isDockedActive,
    isDestroyed: () => destroyed,
    onCloseBeforeJump: () => closePreview(),
    onOpenFileAtLine,
    onGoToLine,
    onAskAiFix,
    onSubmitRepl(code) {
      if (!iframe?.contentWindow || !hasControlledSrcdoc) return false;
      const replMsg = { source: "studio-ide-repl", action: "eval", code };
      if (activeChannelConnected && activeChannelPort) {
        try {
          activeChannelPort.postMessage(replMsg);
          return true;
        } catch (_) {
          /* fallback a iframe.contentWindow */
        }
      }
      if (currentBridgeNonce) {
        replMsg.nonce = currentBridgeNonce;
      }
      iframe.contentWindow.postMessage(replMsg, "*");
      return true;
    }
  });
  function emitConsoleEvent(payload) {
    if (typeof onConsoleEvent !== "function" || !payload) return;
    try {
      onConsoleEvent(payload);
    } catch {
      /* el espejo hacia la consola inferior es opcional */
    }
  }

  const appendConsoleLine = (level, text) => {
    consolePanelCtrl.appendLine(level, text);
    emitConsoleEvent({
      type: "log",
      level: typeof level === "string" ? level : "log",
      text,
      source: currentConsoleSource,
      filePath: currentPreviewPath || ""
    });
  };
  const clearConsoleOutput = () => {
    consolePanelCtrl.clear();
    emitConsoleEvent({
      type: "clear",
      source: currentConsoleSource,
      filePath: currentPreviewPath || ""
    });
  };

  function updateNavButtons() {
    if (backBtn) backBtn.disabled = historyIndex <= 0;
    if (forwardBtn) forwardBtn.disabled = historyIndex >= historyStack.length - 1;
  }

  function hideWebNavigationControls() {
    if (pageSelect) pageSelect.hidden = true;
    if (navControls) navControls.hidden = true;
  }

  function syncPageSelect(allFiles, activeHtmlPath) {
    if (!pageSelect) return;
    const validHtmlFiles = (allFiles || []).filter((f) => {
      if (!f || !f.path) return false;
      if (isIgnoredPreviewPath(normalizePath(f.path))) return false;
      const ext = getFileExtension(f.path);
      return HTML_EXTENSIONS.has(ext);
    });

    const uniqueMap = new Map();
    for (const hf of validHtmlFiles) {
      const clean = normalizePath(hf.path);
      if (!uniqueMap.has(clean)) {
        uniqueMap.set(clean, hf);
      }
    }
    const htmlFiles = Array.from(uniqueMap.values());

    if (htmlFiles.length === 0) {
      hideWebNavigationControls();
      return;
    }

    const nameCount = new Map();
    for (const hf of htmlFiles) {
      const base = hf.path.split("/").pop();
      nameCount.set(base, (nameCount.get(base) || 0) + 1);
    }

    pageSelect.innerHTML = "";
    for (const hf of htmlFiles) {
      const opt = document.createElement("option");
      opt.value = hf.path;
      const base = hf.path.split("/").pop();
      opt.textContent = (nameCount.get(base) > 1 || hf.path.includes("/")) ? hf.path : base;
      if (normalizePath(hf.path) === normalizePath(activeHtmlPath)) {
        opt.selected = true;
      }
      pageSelect.appendChild(opt);
    }

    pageSelect.hidden = false;
    if (navControls) navControls.hidden = false;
  }

  pageSelect?.addEventListener("change", () => {
    if (pageSelect.value) {
      const snap = getWorkspaceSnapshot();
      savePreviewHtml(snap?.projectId, pageSelect.value);
      void navigateToHtml(pageSelect.value, true);
    }
  }, listenOpts);

  backBtn?.addEventListener("click", () => {
    if (historyIndex > 0) {
      historyIndex -= 1;
      void navigateToHtml(historyStack[historyIndex], false);
    }
  }, listenOpts);

  forwardBtn?.addEventListener("click", () => {
    if (historyIndex < historyStack.length - 1) {
      historyIndex += 1;
      void navigateToHtml(historyStack[historyIndex], false);
    }
  }, listenOpts);

  const MAX_TRANSITIVE_DEPS = 400;
  const MAX_PROJECT_IMAGE_PRELOADS_STATIC = 24;
  const MAX_PROJECT_IMAGE_PRELOADS_DYNAMIC_DESKTOP = 96;
  const MAX_PROJECT_IMAGE_PRELOADS_DYNAMIC_MOBILE = 64;

  function getProjectImagePreloadLimit(hasDynamicScripts = false) {
    if (!hasDynamicScripts) {
      return MAX_PROJECT_IMAGE_PRELOADS_STATIC;
    }
    return isTouchOrMobileDevice()
      ? MAX_PROJECT_IMAGE_PRELOADS_DYNAMIC_MOBILE
      : MAX_PROJECT_IMAGE_PRELOADS_DYNAMIC_DESKTOP;
  }

  function isFileContentUnloaded(file) {
    if (!file) return false;
    if (file.isLoaded === false || file.contentLoaded === false) return true;
    if (file.isBinary) {
      return !file.base64 && Boolean(file.blobSha);
    }
    if (file.contentLoaded === true || file.isLoaded === true) {
      return false;
    }
    return file.content === "" && Boolean(file.blobSha);
  }

  async function loadFilesBatch(list) {
    if (!list || list.length === 0) return;
    if (typeof ensureFilesLoaded === "function") {
      await ensureFilesLoaded(list);
    } else if (typeof ensureFileLoaded === "function") {
      await Promise.all(list.map((f) => ensureFileLoaded(f)));
    }
  }

  function resetPreviewHistory(files, htmlPath) {
    currentPreviewPath = htmlPath;
    historyStack = [htmlPath];
    historyIndex = 0;
    updateNavButtons();
    syncPageSelect(files, htmlPath);
  }

  function normalizeLookupNfc(str) {
    const s = String(str || "");
    return typeof s.normalize === "function" ? s.normalize("NFC") : s;
  }

  function buildFilesByNormPathMap(allFiles) {
    const exactMap = new Map();
    const lowerMap = new Map();
    const allNormEntries = [];
    const shortNameEntries = [];
    const shortNameCounts = new Map();
    for (const f of allFiles || []) {
      if (f && f.path) {
        const norm = normalizePath(f.path);
        const nfcNorm = normalizeLookupNfc(norm);
        exactMap.set(norm, f);
        if (nfcNorm !== norm && !exactMap.has(nfcNorm)) {
          exactMap.set(nfcNorm, f);
        }
        const lower = nfcNorm.toLowerCase();
        if (!lowerMap.has(lower)) {
          lowerMap.set(lower, f);
          allNormEntries.push({ lower, file: f });
        }
        const baseName = f.shortName || norm.split("/").pop();
        if (baseName) {
          const nfcBase = normalizeLookupNfc(baseName);
          const baseLower = nfcBase.toLowerCase();
          shortNameCounts.set(baseLower, (shortNameCounts.get(baseLower) || 0) + 1);
          shortNameEntries.push([nfcBase, baseLower, f]);
        }
      }
    }
    for (const [baseName, baseLower, f] of shortNameEntries) {
      if (shortNameCounts.get(baseLower) === 1) {
        if (!exactMap.has(baseName)) exactMap.set(baseName, f);
        if (!lowerMap.has(baseLower)) lowerMap.set(baseLower, f);
      }
    }
    return {
      get(normPath) {
        if (!normPath) return null;
        const nfc = normalizeLookupNfc(normPath);
        const direct = exactMap.get(normPath) || exactMap.get(nfc) || lowerMap.get(nfc.toLowerCase());
        if (direct) return direct;
        if (nfc.includes("/")) {
          const withoutFirst = nfc.slice(nfc.indexOf("/") + 1);
          if (withoutFirst) {
            const ghHit = exactMap.get(withoutFirst) || lowerMap.get(withoutFirst.toLowerCase());
            if (ghHit) return ghHit;
          }
        }
        const wantedLower = nfc.toLowerCase();
        const suffix = `/${wantedLower}`;
        const matches = allNormEntries.filter(
          (item) => item.lower === wantedLower || item.lower.endsWith(suffix)
        );
        return matches.length === 1 ? matches[0].file : null;
      }
    };
  }

  function extractInlineScriptBodies(htmlText) {
    if (!htmlText || typeof htmlText !== "string" || !/<script\b/i.test(htmlText)) return [];
    const bodies = [];
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(htmlText)) !== null) {
      const attrs = m[1] || "";
      if (/\bsrc\s*=/i.test(attrs)) continue;
      const body = m[2] || "";
      if (body.trim()) bodies.push(body);
    }
    return bodies;
  }

  function collectDirectDependencies(file, allFiles, htmlBaseDir = "") {
    if (!file || typeof file.content !== "string") return [];
    const ext = getFileExtension(file.path);
    if (HTML_EXTENSIONS.has(ext)) {
      const htmlDir = getParentFolder(file.path);
      const refs = new Set(extractReferencedAssetPaths(file.path, file.content, { includeMedia: true }));
      const inlineBodies = extractInlineScriptBodies(file.content);
      for (const body of inlineBodies) {
        for (const dep of extractModuleDependencyPaths(file.path, body, allFiles, { allowParentTraversal: true })) {
          refs.add(dep);
        }
        for (const dep of extractTextAssetPaths(file.path, body, allFiles, { htmlBaseDir: htmlDir })) {
          refs.add(dep);
        }
      }
      return Array.from(refs);
    }
    if (ext === "css") {
      return extractCssImportPaths(file.path, file.content, { includeMedia: true });
    }
    if (JS_EXTENSIONS.has(ext) || TS_EXTENSIONS.has(ext) || ext === "jsx") {
      const modDeps = extractModuleDependencyPaths(file.path, file.content, allFiles, {
        allowParentTraversal: true
      });
      const textDeps = extractTextAssetPaths(file.path, file.content, allFiles, { htmlBaseDir });
      return Array.from(new Set([...modDeps, ...textDeps]));
    }
    if (ext === "json") {
      return extractTextAssetPaths(file.path, file.content, allFiles, { htmlBaseDir });
    }
    return [];
  }

  async function loadTransitiveDependencies(seedFiles, allFiles, htmlBaseDir = "") {
    const filesByNormPath = buildFilesByNormPathMap(allFiles);
    const visited = new Set();
    const checkedLookups = new Set();
    let wave = [];

    for (const f of seedFiles || []) {
      if (!f || !f.path) continue;
      const norm = normalizePath(f.path);
      if (visited.has(norm)) continue;
      visited.add(norm);
      wave.push(f);
    }

    while (wave.length > 0) {
      const unloaded = wave.filter(isFileContentUnloaded);
      if (unloaded.length > 0) {
        try {
          await loadFilesBatch(unloaded);
        } catch (_) {
          /* continuar con el resto de assets aunque falle alguna descarga transitoria */
        }
      }

      const nextWave = [];
      for (const loadedFile of wave) {
        if (visited.size >= MAX_TRANSITIVE_DEPS) break;
        const depPaths = collectDirectDependencies(loadedFile, allFiles, htmlBaseDir);
        for (const depPath of depPaths) {
          const norm = normalizePath(depPath);
          if (!norm || checkedLookups.has(norm)) continue;
          checkedLookups.add(norm);
          const depFile = filesByNormPath.get(norm);
          if (!depFile) continue;
          const depNorm = normalizePath(depFile.path);
          if (visited.has(depNorm)) continue;
          visited.add(depNorm);
          nextWave.push(depFile);
          if (visited.size >= MAX_TRANSITIVE_DEPS) break;
        }
      }
      wave = nextWave;
    }
  }

  async function prepareHtmlForPreview(targetFile, allFiles) {
    if (!targetFile) return { html: "", assetMap: new Map() };

    // 1. Si el HTML está pendiente de descarga bajo demanda (lazy en GitHub), descargarlo primero
    if (isFileContentUnloaded(targetFile) && typeof ensureFileLoaded === "function") {
      await ensureFileLoaded(targetFile);
      if (destroyed) return { html: "", assetMap: new Map() };
    }

    const targetFolder = getParentFolder(targetFile.path);

    // 2. Descargar transitivamente todas las dependencias locales (HTML + scripts inline -> CSS -> @import / JS/TS/JSON)
    await loadTransitiveDependencies([targetFile], allFiles, targetFolder);
    if (destroyed) return { html: "", assetMap: new Map() };

    // 3. Precargar un lote acotado de imágenes restantes (priorizando misma carpeta y carpetas de assets) para catálogos dinámicos
    const targetFolderPrefix = targetFolder ? `${targetFolder}/` : "";
    const htmlSource = String(targetFile.content || "");
    const hasDynamicScripts = /<script\b/i.test(htmlSource) || /(^|[\s<])on[a-z]+\s*=/i.test(htmlSource);
    const unloadedCandidates = (allFiles || []).filter((f) => {
      if (!f || !f.path || !isFileContentUnloaded(f)) return false;
      const clean = normalizePath(f.path);
      if (isIgnoredPreviewPath(clean)) return false;
      return IMAGE_EXTENSIONS.has(getFileExtension(clean));
    });
    const sameFolderImgs = [];
    const assetDirImgs = [];
    const otherImgs = [];
    for (const imgFile of unloadedCandidates) {
      const clean = normalizePath(imgFile.path);
      if (!targetFolderPrefix || clean.startsWith(targetFolderPrefix)) {
        sameFolderImgs.push(imgFile);
      } else if (/^(?:public|static|assets|img|images|media)\//i.test(clean)) {
        assetDirImgs.push(imgFile);
      } else {
        otherImgs.push(imgFile);
      }
    }
    const unloadedProjectImages = [...sameFolderImgs, ...assetDirImgs, ...otherImgs].slice(
      0,
      getProjectImagePreloadLimit(hasDynamicScripts)
    );
    if (unloadedProjectImages.length > 0) {
      try {
        await loadFilesBatch(unloadedProjectImages);
      } catch (_) {
        /* Continuar con los assets ya disponibles si alguna imagen falla */
      }
      if (destroyed) return { html: "", assetMap: new Map() };
    }

    // 4. Construir mapa de assets del proyecto completo
    const assetMap = buildWorkspaceAssetMap(allFiles);
    return {
      html: targetFile.content || "",
      assetMap
    };
  }

  async function ensureStandaloneDepsLoaded(activeFile, allFiles) {
    if (!activeFile || destroyed) return;
    if (isFileContentUnloaded(activeFile) && typeof ensureFileLoaded === "function") {
      await ensureFileLoaded(activeFile);
      if (destroyed) return;
    }
    await loadTransitiveDependencies([activeFile], allFiles);
  }

  async function navigateToHtml(targetPath, pushHistory = true) {
    if (destroyed) return;
    const { files, projectId } = getWorkspaceSnapshot();
    const targetFile = files.find((f) => normalizePath(f.path) === normalizePath(targetPath));
    if (!targetFile) return;

    const seq = ++renderSeq;
    await loadAcorn().catch(() => {});
    const { html, assetMap } = await prepareHtmlForPreview(targetFile, files);
    if (destroyed || seq !== renderSeq) return;

    currentPreviewPath = targetFile.path;
    savePreviewHtml(projectId, targetFile.path);

    if (pushHistory) {
      if (historyIndex < historyStack.length - 1) {
        historyStack = historyStack.slice(0, historyIndex + 1);
      }
      historyStack.push(targetFile.path);
      historyIndex = historyStack.length - 1;
    }
    updateNavButtons();
    syncPageSelect(files, targetFile.path);

    const renderNonce = String(generateBridgeNonce() || "");
    const compiledHtml = bundleHtmlWithFolderAssets(targetFile.path, html, assetMap, null, guardJs, null, true, {
      bridgeNonce: renderNonce,
      strictOffline: getStrictOfflinePreviewMode()
    });

    showRunnableIframe({
      headerTitle: t("preview.title.html"),
      badgeText: targetFile.path,
      compiledHtml,
      siblingHtml: null,
      sandboxMode: "web",
      bridgeNonce: renderNonce
    });
  }

  const deviceButtons = dialog?.querySelectorAll?.(".preview-device-btn") || [];
  const deviceFrameCtrl = createDeviceFrameController({
    wrapperEl: iframeWrapper,
    stageEl: document.getElementById("preview-device-stage"),
    shellEl: document.getElementById("preview-device-shell"),
    screenEl: document.getElementById("preview-device-screen"),
    viewportEl: document.getElementById("preview-device-viewport"),
    statusBarEl: document.getElementById("preview-device-statusbar"),
    safariTopEl: document.getElementById("preview-safari-bar-top"),
    safariBottomEl: document.getElementById("preview-safari-bar-bottom"),
    safariUrlEls: dialog?.querySelectorAll?.(".preview-safari-url") || [],
    homeIndicatorEl: document.getElementById("preview-device-home-indicator"),
    homeBtnEl: document.getElementById("preview-device-home-btn"),
    switcherEl: deviceSwitcher,
    deviceButtons,
    modelSelectEl: document.getElementById("preview-device-model"),
    rotateBtnEl: document.getElementById("btn-preview-rotate"),
    safariBarBtnEl: document.getElementById("btn-preview-safari-bar"),
    metricsEl: document.getElementById("preview-device-metrics"),
    getIframe: () => iframe,
    listenOpts
  });

  toggleConsoleBtn?.addEventListener?.(
    "click",
    () => {
      if (!destroyed) {
        deviceFrameCtrl.updateScale();
      }
    },
    listenOpts
  );

  if (bindOpenButton) {
    openBtn?.addEventListener("click", async () => {
      if (destroyed) return;
      await openPreview();
    }, listenOpts);
  }

  function canDockInCurrentViewport() {
    if (!dockPanel || !previewShell) return false;
    if (typeof window === "undefined") return true;
    const vw = window.innerWidth;
    if (typeof vw !== "number" || !Number.isFinite(vw) || vw <= 0) return true;
    return vw >= DOCK_MIN_VIEWPORT_WIDTH;
  }

  const MIN_CENTER_EDITOR_WIDTH = 360;

  function getMaxDockWidth() {
    const vw =
      typeof window !== "undefined" && typeof window.innerWidth === "number" && Number.isFinite(window.innerWidth) && window.innerWidth > 0
        ? window.innerWidth
        : 1280;
    const baseMax = Math.min(760, Math.floor(vw * 0.56));
    let sidePanelsWidth = 0;
    if (typeof document !== "undefined" && vw >= DOCK_MIN_VIEWPORT_WIDTH) {
      const ds = document.body?.dataset || {};
      const measurePanel = (id, openFlag, fallbackW) => {
        if (openFlag === "false") return 0;
        const el = document.getElementById(id);
        if (!el || el.hidden || el.inert) return 0;
        const rectW = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect().width : 0;
        return rectW > 0 ? rectW : fallbackW;
      };
      sidePanelsWidth += measurePanel("panel-explorer", ds.leftOpen, 256);
      sidePanelsWidth += measurePanel("panel-assistant", ds.rightOpen, 340);
      const railEl = document.getElementById("ide-activity-rail");
      if (railEl && !railEl.hidden && !railEl.inert && ds.zenMode !== "true") {
        const railRectW = typeof railEl.getBoundingClientRect === "function" ? railEl.getBoundingClientRect().width : 0;
        sidePanelsWidth += railRectW > 0 ? railRectW : 46;
      }
    }
    const workspaceChromeGaps = 48;
    const budgetForDock = Math.floor(vw - sidePanelsWidth - MIN_CENTER_EDITOR_WIDTH - workspaceChromeGaps);
    if (sidePanelsWidth > 0 && budgetForDock > 0) {
      return Math.max(260, Math.min(baseMax, budgetForDock));
    }
    return Math.max(DOCK_MIN_WIDTH, baseMax);
  }

  function readSavedDockWidth() {
    const raw = Number(readStoredValue(PREVIEW_DOCK_WIDTH_KEY, ""));
    return Number.isFinite(raw) && raw > 0 ? raw : DOCK_DEFAULT_WIDTH;
  }

  function applyDockWidth(widthPx, { persist = false } = {}) {
    const maxW = getMaxDockWidth();
    const effectiveMin = Math.min(DOCK_MIN_WIDTH, maxW);
    const clamped = Math.max(effectiveMin, Math.min(maxW, Math.round(widthPx)));
    document?.documentElement?.style?.setProperty?.("--preview-dock-w", `${clamped}px`);
    if (dockPanel?.style) {
      dockPanel.style.width = `${clamped}px`;
    }
    if (dockResizer) {
      dockResizer.setAttribute?.("aria-valuemin", String(DOCK_MIN_WIDTH));
      dockResizer.setAttribute?.("aria-valuemax", String(maxW));
      dockResizer.setAttribute?.("aria-valuenow", String(clamped));
    }
    if (persist) {
      saveStoredValue(PREVIEW_DOCK_WIDTH_KEY, String(clamped));
    }
    if (isDockedActive && dockPanel && !dockPanel.hidden) {
      deviceFrameCtrl.updateScale();
    }
    return clamped;
  }

  function clearAutoReloadTimer() {
    if (autoReloadTimer !== null) {
      clearTimeout(autoReloadTimer);
      autoReloadTimer = null;
    }
  }

  function isAutoReloadableMode() {
    if (!previewSessionActive) return false;
    return currentSandboxMode === "web" || currentSandboxMode === "markdown";
  }

  function syncDockControls() {
    const viewportAllowsDock = canDockInCurrentViewport();
    if (dockBtn) {
      dockBtn.hidden = !isDockedActive && (!dockPanel || !previewShell || !viewportAllowsDock);
      dockBtn.setAttribute("aria-pressed", String(isDockedActive));
      dockBtn.classList?.toggle?.("is-active", isDockedActive);
      dockBtn.setAttribute(
        "title",
        isDockedActive
          ? t("preview.undock.title")
          : t("preview.dock.title")
      );
      const labelSpan = dockBtn.querySelector?.("span");
      if (labelSpan) {
        labelSpan.textContent = isDockedActive ? t("preview.undock") : t("preview.dock");
      } else {
        dockBtn.textContent = isDockedActive ? t("preview.undock") : t("preview.dock");
      }
    }
    if (autoReloadBtn) {
      const showAuto = Boolean(isDockedActive && isAutoReloadableMode());
      autoReloadBtn.hidden = !showAuto;
      autoReloadBtn.setAttribute("aria-pressed", String(autoReloadEnabled));
      autoReloadBtn.classList?.toggle?.("is-active", autoReloadEnabled);
      autoReloadBtn.setAttribute(
        "title",
        autoReloadEnabled
          ? "Recargar vista previa automáticamente al editar (activa)"
          : "Recarga automática pausada (tocá para activar)"
      );
    }
  }

  function reloadCurrentPreview() {
    if (destroyed) return;
    const { activeFileId } = getWorkspaceSnapshot();
    const navigatedHtml =
      currentPreviewPath &&
      HTML_EXTENSIONS.has(getFileExtension(currentPreviewPath)) &&
      (historyStack.length > 1 ||
        (HTML_EXTENSIONS.has(activePreviewExt) &&
          normalizePath(currentPreviewPath) !== normalizePath(activeFileId || "")));
    if (navigatedHtml) {
      void navigateToHtml(currentPreviewPath, false);
      return;
    }
    void renderActiveTabPreview();
  }

  function movePreviewShellTo(targetParent) {
    if (!previewShell || !targetParent || previewShell.parentElement === targetParent) return;
    const isRealIframe = typeof HTMLIFrameElement === "function" && iframe instanceof HTMLIFrameElement;
    if (isRealIframe) {
      closeActiveChannelPort();
      iframeNeedsReplacement = true;
      if (hasControlledSrcdoc) {
        expectingControlledLoad = true;
      }
    }
    if (previewShell.parentElement && typeof previewShell.parentElement.removeChild === "function") {
      previewShell.parentElement.removeChild(previewShell);
    }
    targetParent.appendChild(previewShell);
  }

  function mountShellIntoDock() {
    if (!dockPanel || !previewShell) return false;
    if (dialog?.open) {
      suppressDialogCloseCleanup = true;
      try {
        dialog.close();
      } finally {
        suppressDialogCloseCleanup = false;
      }
    }
    movePreviewShellTo(dockPanel);
    applyDockWidth(readSavedDockWidth(), { persist: false });
    dockPanel.hidden = false;
    if (dockResizer) dockResizer.hidden = false;
    isDockedActive = true;
    if (document?.body?.dataset) {
      document.body.dataset.previewDocked = "true";
    }
    return true;
  }

  function unmountDockShellToDialog() {
    clearAutoReloadTimer();
    if (dockPanel) dockPanel.hidden = true;
    if (dockResizer) dockResizer.hidden = true;
    if (dialog && previewShell) {
      movePreviewShellTo(dialog);
    }
    isDockedActive = false;
    if (document?.body?.dataset) {
      document.body.dataset.previewDocked = "false";
    }
  }

  function setDockMode(docked, { persist = true } = {}) {
    if (destroyed) return false;
    const wantDock = Boolean(docked);
    if (wantDock && !canDockInCurrentViewport()) {
      if (persist) {
        preferredDockMode = "modal";
        saveStoredValue(PREVIEW_DOCK_MODE_KEY, "modal");
      }
      syncDockControls();
      return false;
    }
    if (persist) {
      preferredDockMode = wantDock ? "dock" : "modal";
      saveStoredValue(PREVIEW_DOCK_MODE_KEY, preferredDockMode);
    }
    if (!previewSessionActive) {
      syncDockControls();
      return wantDock;
    }
    const wasDockedBefore = isDockedActive;
    const shouldRefreshReparentedIframe =
      hasControlledSrcdoc &&
      typeof HTMLIFrameElement === "function" &&
      iframe instanceof HTMLIFrameElement;
    if (wantDock) {
      mountShellIntoDock();
    } else {
      unmountDockShellToDialog();
      if (dialog && !dialog.open && typeof dialog.showModal === "function") {
        dialog.showModal();
      }
    }
    syncDockControls();
    deviceFrameCtrl.updateScale();
    if (wasDockedBefore !== isDockedActive && shouldRefreshReparentedIframe) {
      reloadCurrentPreview();
    }
    return isDockedActive;
  }

  function handlePreviewCloseCleanup() {
    if (!previewSessionActive) return;
    previewSessionActive = false;
    clearAutoReloadTimer();
    renderSeq += 1;
    stopIframe();
    consolePanelCtrl.resetSession();
    if (typeof onClosePreview === "function") {
      try {
        onClosePreview();
      } catch {
        // cancelar precarga opcional
      }
    }
  }

  function closePreview() {
    const wasModalOpen = Boolean(dialog?.open);
    clearAutoReloadTimer();
    if (isDockedActive) {
      unmountDockShellToDialog();
    }
    handlePreviewCloseCleanup();
    if (wasModalOpen) {
      suppressDialogCloseCleanup = true;
      try {
        dialog.close();
      } finally {
        suppressDialogCloseCleanup = false;
      }
    }
    syncDockControls();
  }

  closeBtn?.addEventListener("click", () => {
    closePreview();
  }, listenOpts);

  dialog?.addEventListener("close", () => {
    if (dialog.open || suppressDialogCloseCleanup || isDockedActive) return;
    handlePreviewCloseCleanup();
    syncDockControls();
  }, listenOpts);

  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) {
      closePreview();
    }
  }, listenOpts);

  dockBtn?.addEventListener("click", () => {
    if (destroyed) return;
    setDockMode(!isDockedActive, { persist: true });
  }, listenOpts);

  autoReloadBtn?.addEventListener("click", () => {
    if (destroyed) return;
    autoReloadEnabled = !autoReloadEnabled;
    saveStoredValue(PREVIEW_AUTORELOAD_KEY, autoReloadEnabled ? "1" : "0");
    if (!autoReloadEnabled) {
      clearAutoReloadTimer();
    }
    syncDockControls();
  }, listenOpts);

  // Drag-resize fluido del panel acoplado con Pointer Events y soporte de teclado
  if (dockResizer && dockPanel) {
    let activePointerId = null;
    let dragStartX = 0;
    let dragStartWidth = DOCK_DEFAULT_WIDTH;
    let pendingClientX = null;
    let lastAppliedWidth = null;

    const flushDockDragRaf = () => {
      dockDragRaf = 0;
      if (pendingClientX !== null) {
        const delta = dragStartX - pendingClientX;
        pendingClientX = null;
        lastAppliedWidth = applyDockWidth(dragStartWidth + delta, { persist: false });
      }
    };

    const endDockDrag = (event) => {
      if (activePointerId === null) return;
      if (event && typeof event.pointerId === "number" && event.pointerId !== activePointerId) return;
      if (dockDragRaf && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(dockDragRaf);
        dockDragRaf = 0;
      }
      if (pendingClientX !== null) {
        const delta = dragStartX - pendingClientX;
        pendingClientX = null;
        lastAppliedWidth = applyDockWidth(dragStartWidth + delta, { persist: true });
      } else if (lastAppliedWidth !== null) {
        saveStoredValue(PREVIEW_DOCK_WIDTH_KEY, String(lastAppliedWidth));
      }
      try {
        dockResizer.releasePointerCapture?.(activePointerId);
      } catch {
        /* captura ya liberada */
      }
      activePointerId = null;
      lastAppliedWidth = null;
      dockResizer.classList?.remove?.("is-dragging");
      document?.body?.classList?.remove?.("is-resizing-preview-dock");
    };

    dockResizer.addEventListener("pointerdown", (event) => {
      if (destroyed || !isDockedActive) return;
      if (typeof event.button === "number" && event.button !== 0) return;
      event.preventDefault?.();
      activePointerId = typeof event.pointerId === "number" ? event.pointerId : 1;
      dragStartX = Number(event.clientX) || 0;
      const rect = typeof dockPanel.getBoundingClientRect === "function" ? dockPanel.getBoundingClientRect() : null;
      dragStartWidth = rect && rect.width > 0 ? rect.width : readSavedDockWidth();
      lastAppliedWidth = dragStartWidth;
      dockResizer.classList?.add?.("is-dragging");
      document?.body?.classList?.add?.("is-resizing-preview-dock");
      try {
        dockResizer.setPointerCapture?.(activePointerId);
      } catch {
        /* captura opcional */
      }
    }, listenOpts);

    dockResizer.addEventListener("pointermove", (event) => {
      if (activePointerId === null || destroyed) return;
      if (typeof event.pointerId === "number" && event.pointerId !== activePointerId) return;
      pendingClientX = Number(event.clientX) || 0;
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        if (!dockDragRaf) {
          dockDragRaf = window.requestAnimationFrame(flushDockDragRaf);
        }
      } else {
        flushDockDragRaf();
      }
    }, passiveListenOpts);

    dockResizer.addEventListener("pointerup", endDockDrag, passiveListenOpts);
    dockResizer.addEventListener("pointercancel", endDockDrag, passiveListenOpts);
    dockResizer.addEventListener("lostpointercapture", endDockDrag, passiveListenOpts);

    dockResizer.addEventListener("keydown", (event) => {
      if (destroyed || !isDockedActive) return;
      const step = 24;
      const current = readSavedDockWidth();
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        applyDockWidth(current + step, { persist: true });
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        applyDockWidth(current - step, { persist: true });
      } else if (event.key === "Home") {
        event.preventDefault();
        applyDockWidth(DOCK_DEFAULT_WIDTH, { persist: true });
      } else if (event.key === "End") {
        event.preventDefault();
        applyDockWidth(getMaxDockWidth(), { persist: true });
      }
    }, listenOpts);
  }

  let lastFormattedJson = "";
  let jsonCopyResetTimer = null;

  window?.addEventListener?.("studio:language-change", () => {
    if (destroyed) return;
    if (iframe && typeof iframe.setAttribute === "function") {
      iframe.setAttribute("title", t("preview.iframe.title"));
    }
    if (previewSessionActive) {
      const snap = typeof getWorkspaceSnapshot === "function" ? getWorkspaceSnapshot() : null;
      const files = Array.isArray(snap?.files) ? snap.files : [];
      const activeFile = snap?.activeFileId
        ? files.find((f) => f && f.path && normalizePath(f.path) === normalizePath(snap.activeFileId)) || null
        : null;
      if (titleEl) {
        titleEl.textContent = resolvePreviewHeaderTitle(activeFile);
      }
      if (jsModeBtn && !jsModeBtn.hidden && JSON_EXTENSIONS.has(activePreviewExt)) {
        jsModeBtn.textContent = t("preview.json.copy");
      }
    }
  }, listenOpts);

  window?.addEventListener?.("resize", () => {
    if (destroyed) return;
    if (isDockedActive) {
      if (!canDockInCurrentViewport()) {
        const inZenMode = document?.body?.dataset?.zenMode === "true";
        const otherDialogOpen = Boolean(document?.querySelector?.("dialog[open]"));
        if (inZenMode || otherDialogOpen) {
          closePreview();
        } else {
          setDockMode(false, { persist: false });
        }
        return;
      }
      applyDockWidth(readSavedDockWidth(), { persist: false });
    }
    syncDockControls();
  }, passiveListenOpts);

  document?.addEventListener?.("visibilitychange", () => {
    if (document.hidden) {
      clearAutoReloadTimer();
    }
  }, listenOpts);

  window?.addEventListener?.("pagehide", () => {
    clearAutoReloadTimer();
  }, listenOpts);

  window?.addEventListener?.("studio:preview-settings-changed", () => {
    if (destroyed || !previewSessionActive || (!isDockedActive && !dialog?.open)) return;
    if (currentSandboxMode === "web" || currentSandboxMode === "markdown" || currentSandboxMode === "css") {
      reloadCurrentPreview();
    }
  }, listenOpts);

  syncDockControls();

  jsModeBtn?.addEventListener("click", () => {
    if (destroyed) return;
    if (JSON_EXTENSIONS.has(activePreviewExt)) {
      if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
        void navigator.clipboard.writeText(lastFormattedJson).then(
          () => {
            if (!jsModeBtn || destroyed) return;
            jsModeBtn.textContent = t("preview.json.copied");
            clearTimeout(jsonCopyResetTimer);
            jsonCopyResetTimer = setTimeout(() => {
              if (jsModeBtn && !destroyed && JSON_EXTENSIONS.has(activePreviewExt)) {
                jsModeBtn.textContent = t("preview.json.copy");
              }
            }, 1500);
          },
          () => {
            if (jsModeBtn && !destroyed) jsModeBtn.textContent = t("preview.json.copyError");
          }
        );
      }
      return;
    }
    if (activePreviewExt === "jsx" || TS_EXTENSIONS.has(activePreviewExt)) {
      tsRunOverride = tsRunOverride === "compiler" ? "browser" : "compiler";
    } else if (IMAGE_EXTENSIONS.has(activePreviewExt)) {
      imageRunOverride = imageRunOverride === "folder" ? "standalone" : "folder";
    } else {
      jsRunOverride = jsRunOverride === "folder" ? "standalone" : "folder";
    }
    void renderActiveTabPreview();
  }, listenOpts);

  reloadBtn?.addEventListener("click", () => {
    reloadCurrentPreview();
  }, listenOpts);

  let iframeLoadController = null;

  function bindIframeLoad(targetIframe) {
    iframeLoadController?.abort();
    iframeLoadController = typeof AbortController === "function" ? new AbortController() : null;
    const loadOpts = iframeLoadController ? { signal: iframeLoadController.signal } : listenOpts;
    targetIframe?.addEventListener?.("load", () => {
      if (targetIframe !== iframe) return;
      if (expectingControlledLoad) {
        expectingControlledLoad = false;
        expectingBlankUnload = false;
        closeActiveChannelPort();
        if (
          hasControlledSrcdoc &&
          BRIDGE_SANDBOX_MODES.has(currentSandboxMode) &&
          currentBridgeNonce &&
          iframe?.contentWindow &&
          typeof iframe.contentWindow.postMessage === "function" &&
          typeof MessageChannel === "function"
        ) {
          try {
            const channel = new MessageChannel();
            const port1 = channel.port1;
            activeChannelPort = port1;
            activeChannelConnected = false;
            port1.onmessage = (portEvent) => {
              if (activeChannelPort !== port1) return;
              handlePreviewMessageData(portEvent?.data, { fromChannel: true });
            };
            port1.onmessageerror = () => {
              if (activeChannelPort === port1) {
                closeActiveChannelPort();
              }
            };
            if (typeof port1.start === "function") {
              port1.start();
            }
            iframe.contentWindow.postMessage(
              {
                source: "studio-ide-host",
                action: "init-channel",
                nonce: currentBridgeNonce
              },
              "*",
              [channel.port2]
            );
          } catch (_) {
            closeActiveChannelPort();
          }
        }
        return;
      }
      if (expectingBlankUnload) {
        expectingBlankUnload = false;
        closeActiveChannelPort();
        hasControlledSrcdoc = false;
        currentBridgeNonce = "";
        currentSandboxMode = "";
        return;
      }
      // Navegación inesperada o document.open() dentro del sandbox: invalidar confianza y cerrar canal activo
      closeActiveChannelPort();
      hasControlledSrcdoc = false;
      currentBridgeNonce = "";
      currentSandboxMode = "";
    }, loadOpts);
  }

  bindIframeLoad(iframe);

  const ALLOWED_PREVIEW_DOWNLOAD_MIMES = new Set([
    "text/csv;charset=utf-8",
    "application/json;charset=utf-8",
    "text/plain;charset=utf-8"
  ]);

  function handlePreviewMessageData(data, { fromChannel = false } = {}) {
    if (destroyed || !iframe || !hasControlledSrcdoc) {
      return;
    }
    if (!data || data.source !== "studio-ide-preview") {
      return;
    }
    if (fromChannel) {
      activeChannelConnected = true;
      if (data.action === "channel-ready") {
        return;
      }
    } else if (!currentBridgeNonce || typeof data.nonce !== "string" || data.nonce !== currentBridgeNonce) {
      return;
    }
    if (data.action === "clear") {
      clearConsoleOutput();
      return;
    }
    if (data.action === "download") {
      const MAX_PREVIEW_DOWNLOAD_CHARS = 10 * 1024 * 1024;
      if (
        currentSandboxMode === "sql" &&
        typeof data.content === "string" &&
        data.content.length <= MAX_PREVIEW_DOWNLOAD_CHARS &&
        typeof data.filename === "string"
      ) {
        const normMime = String(data.mime || "text/plain;charset=utf-8").trim().toLowerCase();
        const safeMime = ALLOWED_PREVIEW_DOWNLOAD_MIMES.has(normMime) ? normMime : "text/plain;charset=utf-8";
        downloadBlob(new Blob([data.content], { type: safeMime }), data.filename);
      }
      return;
    }
    if (data.action === "reload") {
      if (currentPreviewPath) {
        void navigateToHtml(currentPreviewPath, false);
      } else {
        void renderActiveTabPreview();
      }
      return;
    }
    if (data.action === "history" && typeof data.delta === "number") {
      const targetIdx = historyIndex + Math.trunc(data.delta);
      if (targetIdx >= 0 && targetIdx < historyStack.length && targetIdx !== historyIndex) {
        historyIndex = targetIdx;
        void navigateToHtml(historyStack[historyIndex], false);
      }
      return;
    }
    if (data.action === "navigate" && typeof data.href === "string") {
      handlePreviewNavigation(data.href);
      return;
    }
    if (data.action === "resolve-asset" && typeof data.ref === "string" && typeof data.requestId === "string") {
      void handleResolvePreviewAsset(data, currentBridgeNonce);
      return;
    }
    if (data.action === "sql-history-push") {
      if (
        currentSandboxMode === "sql" &&
        typeof data.query === "string" &&
        data.query.trim().length > 0 &&
        data.query.length <= 4000
      ) {
        const snap = getWorkspaceSnapshot();
        const targetProjectId = snap?.projectId || "default";
        if (sqlRunnerModCache && typeof sqlRunnerModCache.saveSqlQueryHistoryEntry === "function") {
          sqlRunnerModCache.saveSqlQueryHistoryEntry(targetProjectId, data.query);
        } else {
          void loadSqlRunner()
            .then(({ saveSqlQueryHistoryEntry }) => {
              if (!destroyed && typeof saveSqlQueryHistoryEntry === "function") {
                saveSqlQueryHistoryEntry(targetProjectId, data.query);
              }
            })
            .catch(() => {});
        }
      }
      return;
    }
    const safeLevel = typeof data.level === "string" ? data.level : "log";
    const safeText =
      typeof data.text === "string"
        ? data.text
        : typeof data.text === "number" || typeof data.text === "boolean"
          ? String(data.text)
          : "";
    appendConsoleLine(safeLevel, safeText);
  }

  window.addEventListener("message", (event) => {
    if (event.origin !== "null") {
      return;
    }
    if (!iframe || !hasControlledSrcdoc || event.source !== iframe.contentWindow) {
      return;
    }
    handlePreviewMessageData(event.data, { fromChannel: false });
  }, listenOpts);

  async function handleResolvePreviewAsset(data, reqNonce) {
    if (currentSandboxMode !== "web") return;
    const rawRef = String(data.ref || "");
    const requestId = String(data.requestId || "");
    if (!rawRef || rawRef.length > 400 || !requestId) return;

    const baseDir =
      typeof data.baseDir === "string"
        ? normalizePath(data.baseDir)
        : getParentFolder(currentPreviewPath || "");
    const { files } = getWorkspaceSnapshot();
    const { resolveEntryFromDir } = createProjectAssetHelpers(baseDir, buildWorkspaceAssetMap(files), true);
    const entry = resolveEntryFromDir(rawRef, baseDir);

    let allowedEntry = null;
    if (
      entry &&
      !entry.isFolder &&
      !isSensitivePreviewAssetPath(entry.path, { forRuntimeBridge: true }) &&
      IMAGE_EXTENSIONS.has(getFileExtension(entry.path))
    ) {
      allowedEntry = entry;
      if (isFileContentUnloaded(entry)) {
        try {
          if (typeof ensureFileLoaded === "function") {
            await ensureFileLoaded(entry);
          } else if (typeof ensureFilesLoaded === "function") {
            await ensureFilesLoaded([entry]);
          }
        } catch (_) {
          /* continuar con estado en memoria */
        }
      }
    }

    if (destroyed || !hasControlledSrcdoc || currentBridgeNonce !== reqNonce || !iframe?.contentWindow) {
      return;
    }
    const built = allowedEntry ? buildSafeImageDataUrl(allowedEntry, allowedEntry.path) : null;
    const replyPayload = {
      source: "studio-ide-repl",
      action: "asset-resolved",
      nonce: reqNonce,
      requestId,
      ref: rawRef,
      canonicalPath: allowedEntry?.path || "",
      dataUrl: built?.src || null
    };
    if (activeChannelConnected && activeChannelPort) {
      try {
        activeChannelPort.postMessage(replyPayload);
        return;
      } catch (_) {
        /* fallback a iframe.contentWindow */
      }
    }
    iframe.contentWindow.postMessage(replyPayload, "*");
  }

  function handlePreviewNavigation(href) {
    if (isBlockedPreviewUrlScheme(href)) {
      appendConsoleLine("warn", "Navegación bloqueada por política de seguridad.");
      return;
    }
    const trimmedHref = href.trim();
    if ((trimmedHref.startsWith("?") || trimmedHref === "#") && currentPreviewPath) {
      navigateToHtml(currentPreviewPath, false);
      return;
    }
    const { files } = getWorkspaceSnapshot();
    const targetFile = findTargetHtmlFile(files, currentPreviewPath, href);
    if (!targetFile) {
      appendConsoleLine("warn", `No se encontró "${href}" en el proyecto (navegación desde "${currentPreviewPath || 'raíz'}").`);
      return;
    }

    navigateToHtml(targetFile.path, true);
  }

  function stopIframe({ resetSrcdoc = true } = {}) {
    if (hasControlledSrcdoc) {
      if (activeChannelConnected && activeChannelPort) {
        try {
          activeChannelPort.postMessage({ source: "studio-ide-repl", action: "dispose" });
        } catch (_) {
          /* canal ya cerrado */
        }
      } else if (iframe?.contentWindow && currentBridgeNonce) {
        try {
          iframe.contentWindow.postMessage(
            { source: "studio-ide-repl", action: "dispose", nonce: currentBridgeNonce },
            "*"
          );
        } catch (_) {
          /* iframe ya desmontado */
        }
      }
    }
    closeActiveChannelPort();
    hasControlledSrcdoc = false;
    currentBridgeNonce = "";
    currentSandboxMode = "";
    if (resetSrcdoc && iframe) {
      expectingControlledLoad = false;
      if (typeof HTMLIFrameElement === "function" && iframe instanceof HTMLIFrameElement) {
        iframeNeedsReplacement = true;
      }
      if (iframe.getAttribute("srcdoc")) {
        expectingBlankUnload = true;
        iframe.srcdoc = "";
      }
    }
    if (activeCRunnerDestroy && typeof activeCRunnerDestroy === "function") {
      activeCRunnerDestroy();
      activeCRunnerDestroy = null;
    }
  }

  function resolvePreviewHeaderTitle(activeFile) {
    if (!activeFile || !activeFile.path) return t("preview.title.generic");
    const ext = getFileExtension(activeFile.path);
    if (HTML_EXTENSIONS.has(ext)) return t("preview.title.html");
    if (JS_EXTENSIONS.has(ext)) return t("preview.title.js");
    if (CSS_EXTENSIONS.has(ext)) return t("preview.title.css");
    if (PYTHON_EXTENSIONS.has(ext)) return t("preview.title.python");
    if (MARKDOWN_EXTENSIONS.has(ext)) return t("preview.title.markdown");
    if (JSON_EXTENSIONS.has(ext)) return t("preview.title.json");
    if (SQL_EXTENSIONS.has(ext)) return t("preview.title.sql");
    if (ext === "jsx" || TS_EXTENSIONS.has(ext)) {
      if (tsRunOverride === "compiler") return t("preview.title.tsCompiler");
      return ext === "tsx" || ext === "jsx" ? t("preview.title.tsxOffline") : t("preview.title.tsOffline");
    }
    if (ext === "rs") return t("preview.title.rust");
    if (ext === "go") return t("preview.title.go");
    if (JAVA_EXTENSIONS.has(ext)) return t("preview.title.java");
    if (CSHARP_EXTENSIONS.has(ext)) return t("preview.title.csharp");
    if (ext === "h" || ext === "hpp") return ext === "h" ? t("preview.title.headerC") : t("preview.title.headerCpp");
    if (C_EXTENSIONS.has(ext)) return t("preview.title.c");
    if (CPP_EXTENSIONS.has(ext)) return t("preview.title.cpp");
    if (IMAGE_EXTENSIONS.has(ext)) return t("preview.title.image");
    return t("preview.title.generic");
  }

  function primePreviewHeaderForOpen() {
    const snap = typeof getWorkspaceSnapshot === "function" ? getWorkspaceSnapshot() : null;
    const files = Array.isArray(snap?.files) ? snap.files : [];
    const activeId = snap?.activeFileId || null;
    const activeFile = activeId
      ? files.find((f) => f && f.path && normalizePath(f.path) === normalizePath(activeId)) || null
      : null;

    if (titleEl) {
      titleEl.textContent = resolvePreviewHeaderTitle(activeFile);
    }
    if (fileBadgeEl) {
      const badge = activeFile?.path || "";
      fileBadgeEl.textContent = badge;
      fileBadgeEl.hidden = !badge;
    }
    if (unavailableBox) unavailableBox.hidden = true;
    if (cRunnerContainer) cRunnerContainer.hidden = true;
    consolePanelCtrl.hidePanel();
    if (jsModeBtn) jsModeBtn.hidden = true;
    hideWebNavigationControls();
  }

  async function openPreview() {
    if (!dialog || destroyed) return;
    const openSeq = ++renderSeq;
    previewSessionActive = true;
    consolePanelCtrl.primeSecretsCache();
    jsRunOverride = "auto";
    tsRunOverride = "auto";
    imageRunOverride = "auto";
    const acornPromise = loadAcorn().catch(() => {});
    if (typeof onBeforePreview === "function") {
      try {
        await onBeforePreview();
      } catch (_) {
        /* guardado previo opcional antes de previsualizar */
      }
      if (destroyed || openSeq !== renderSeq) return;
    }
    // No bloquear apertura para modos no-JS/HTML (Markdown, JSON, CSS, Imágenes, Python, SQL, C/C++/Rust/Go/Java/C#)
    const preSnap = typeof getWorkspaceSnapshot === "function" ? getWorkspaceSnapshot() : null;
    const preFiles = Array.isArray(preSnap?.files) ? preSnap.files : [];
    const preActiveFile = preSnap?.activeFileId
      ? preFiles.find((f) => f && f.path && normalizePath(f.path) === normalizePath(preSnap.activeFileId)) || null
      : null;
    const preExt = getFileExtension(preActiveFile?.path || "");
    const needsAcornUpfront =
      HTML_EXTENSIONS.has(preExt) ||
      JS_EXTENSIONS.has(preExt) ||
      TS_EXTENSIONS.has(preExt) ||
      preExt === "jsx";
    if (needsAcornUpfront) {
      await acornPromise;
      if (destroyed || openSeq !== renderSeq) return;
    }
    primePreviewHeaderForOpen();
    if (preferredDockMode === "dock" && canDockInCurrentViewport()) {
      mountShellIntoDock();
    } else {
      if (isDockedActive) {
        unmountDockShellToDialog();
      }
      if (!dialog.open) {
        dialog.showModal();
      }
    }
    syncDockControls();
    deviceFrameCtrl.updateScale();
    await renderActiveTabPreview();
  }

  function showUnavailableState({ headerTitle, badgeText, messageTitle, messageDesc }) {
    stopIframe();
    clearConsoleOutput();
    hideWebNavigationControls();
    deviceFrameCtrl.setFrameEnabled(false);

    if (titleEl) titleEl.textContent = headerTitle;
    if (fileBadgeEl) {
      fileBadgeEl.textContent = badgeText || "";
      fileBadgeEl.hidden = !badgeText;
    }
    if (jsModeBtn) jsModeBtn.hidden = true;
    if (reloadBtn) reloadBtn.hidden = true;
    if (iframe) iframe.hidden = true;
    if (iframeWrapper) iframeWrapper.hidden = true;
    if (cRunnerContainer) cRunnerContainer.hidden = true;
    consolePanelCtrl.hidePanel({ hideToggleButton: true });

    if (unavailableTitleEl) unavailableTitleEl.textContent = messageTitle;
    if (unavailableDescEl) unavailableDescEl.textContent = messageDesc;
    if (unavailableBox) unavailableBox.hidden = false;
    syncDockControls();
  }

  function showRunnableIframe({
    headerTitle,
    badgeText,
    compiledHtml,
    siblingHtml,
    consoleTitle = t("preview.console.js"),
    hasConsole = true,
    hasRepl = true,
    modeLabel = null,
    sandboxMode = "web",
    bridgeNonce = ""
  }) {
    previewSessionActive = true;
    currentConsoleSource = headerTitle || consoleTitle || t("preview.console.generic");
    stopIframe({ resetSrcdoc: false });
    clearConsoleOutput();
    emitConsoleEvent({
      type: "meta",
      source: currentConsoleSource,
      filePath: currentPreviewPath || badgeText || "",
      text: badgeText ? `${headerTitle} · ${badgeText}` : headerTitle
    });
    if (cRunnerContainer) cRunnerContainer.hidden = true;
    const wasWrapperHidden = Boolean(iframeWrapper?.hidden);
    if (iframeWrapper) iframeWrapper.hidden = false;
    const frameEnabled = sandboxMode === "web" || sandboxMode === "markdown";
    deviceFrameCtrl.setFrameEnabled(frameEnabled);
    deviceFrameCtrl.setActiveUrlLabel(currentPreviewPath || headerTitle);

    if (titleEl) titleEl.textContent = headerTitle;
    if (fileBadgeEl) {
      fileBadgeEl.textContent = badgeText || "";
      fileBadgeEl.hidden = !badgeText;
    }

    if (unavailableBox) unavailableBox.hidden = true;
    if (reloadBtn) reloadBtn.hidden = false;
    if (iframe) {
      const sandboxValue = Object.prototype.hasOwnProperty.call(PREVIEW_SANDBOX_BY_MODE, sandboxMode)
        ? PREVIEW_SANDBOX_BY_MODE[sandboxMode]
        : PREVIEW_SANDBOX_BY_MODE.web;
      const prevSandbox = typeof iframe.getAttribute === "function" ? iframe.getAttribute("sandbox") : null;
      const wasIframeHidden = Boolean(iframe.hidden);
      const sandboxChanged = prevSandbox !== sandboxValue;

      if (
        (wasWrapperHidden || wasIframeHidden || sandboxChanged || iframeNeedsReplacement) &&
        typeof HTMLIFrameElement === "function" &&
        iframe instanceof HTMLIFrameElement &&
        iframe.parentNode &&
        typeof document.createElement === "function"
      ) {
        const freshIframe = document.createElement("iframe");
        freshIframe.id = iframe.id || "preview-iframe";
        freshIframe.className = iframe.className || "preview-iframe device-desktop";
        freshIframe.setAttribute("sandbox", sandboxValue);
        freshIframe.setAttribute("referrerpolicy", iframe.getAttribute("referrerpolicy") || "no-referrer");
        const allowAttr = iframe.getAttribute("allow");
        if (allowAttr) freshIframe.setAttribute("allow", allowAttr);
        freshIframe.title = iframe.title || t("preview.iframe.title");
        freshIframe.hidden = false;
        iframeLoadController?.abort();
        iframe.parentNode.replaceChild(freshIframe, iframe);
        iframe = freshIframe;
        iframeNeedsReplacement = false;
        bindIframeLoad(iframe);
        deviceFrameCtrl.syncIframeClass(freshIframe);
      } else {
        if (typeof iframe.setAttribute === "function") {
          iframe.setAttribute("sandbox", sandboxValue);
        }
        iframe.hidden = false;
        iframeNeedsReplacement = false;
        deviceFrameCtrl.syncIframeClass(iframe);
      }

      if (typeof iframe.getBoundingClientRect === "function") {
        iframe.getBoundingClientRect();
      }
      previewRunSeq += 1;
      expectingControlledLoad = true;
      hasControlledSrcdoc = true;
      currentBridgeNonce = typeof bridgeNonce === "string" ? bridgeNonce : "";
      currentSandboxMode = sandboxMode;
      iframe.srcdoc = `${compiledHtml}\n<!-- studio-run:${previewRunSeq} -->`;
    }
    consolePanelCtrl.configure({ consoleTitle, hasConsole, hasRepl });

    if (jsModeBtn) {
      if (modeLabel) {
        jsModeBtn.hidden = false;
        jsModeBtn.textContent = modeLabel;
      } else if (siblingHtml) {
        jsModeBtn.hidden = false;
        jsModeBtn.textContent =
          jsRunOverride === "folder"
            ? t("preview.runOnlyJs")
            : t("preview.runSiblingHtml", { name: siblingHtml.shortName });
      } else {
        jsModeBtn.hidden = true;
      }
    }
    syncDockControls();
    deviceFrameCtrl.updateScale();
  }

  async function showCRunnerView(activeFile, companionFiles = [], expectedSeq = renderSeq, projectId = "") {
    previewSessionActive = true;
    const ext = getFileExtension(activeFile.path);
    const runnerTitle = resolvePreviewHeaderTitle(activeFile);
    currentConsoleSource = runnerTitle;
    stopIframe();
    clearConsoleOutput();
    emitConsoleEvent({
      type: "meta",
      source: runnerTitle,
      filePath: activeFile?.path || "",
      text: activeFile?.path ? `${runnerTitle} · ${activeFile.path}` : runnerTitle
    });
    hideWebNavigationControls();
    deviceFrameCtrl.setFrameEnabled(false);

    if (titleEl) {
      titleEl.textContent = runnerTitle;
    }
    if (fileBadgeEl) {
      fileBadgeEl.textContent = activeFile.path;
      fileBadgeEl.hidden = false;
    }

    if (unavailableBox) unavailableBox.hidden = true;
    if (iframe) iframe.hidden = true;
    if (iframeWrapper) iframeWrapper.hidden = true;
    consolePanelCtrl.hidePanel({ hideToggleButton: true });
    if (jsModeBtn) {
      if (ext === "jsx" || TS_EXTENSIONS.has(ext)) {
        jsModeBtn.hidden = false;
        jsModeBtn.textContent = t("preview.runTsOffline");
      } else {
        jsModeBtn.hidden = true;
      }
    }
    if (reloadBtn) reloadBtn.hidden = false;

    if (cRunnerContainer) {
      cRunnerContainer.hidden = false;
      const { mountCRunnerView } = await loadCRunner();
      if (destroyed || expectedSeq !== renderSeq) return;
      const runnerInstance = mountCRunnerView(cRunnerContainer, {
        activeFile,
        companionFiles,
        projectId,
        onOutputEvent: typeof onConsoleEvent === "function" ? onConsoleEvent : null,
        onCompilerResult({ success, errors }) {
          if (!success && errors && errors.length > 0) {
            if (typeof onClearErrorMarkers === "function") {
              onClearErrorMarkers();
            }
            // Deduplicar a 1 diagnóstico primario por línea (priorizando error sobre warning)
            // y acotar a los primeros 8 puntos para evitar inundar el editor con cascadas GCC/Clang.
            const primaryByLine = new Map();
            for (const err of errors) {
              if (!err || !(err.line > 0)) continue;
              const prev = primaryByLine.get(err.line);
              const isWarning = /warning/i.test(String(err.severity || err.message || ""));
              if (!prev || (prev.isWarning && !isWarning)) {
                primaryByLine.set(err.line, { err, isWarning });
              }
            }
            let emitted = 0;
            for (const { err } of primaryByLine.values()) {
              if (emitted >= 8) break;
              if (typeof onErrorMarker === "function") {
                onErrorMarker(err.line, err.message, {
                  severity: err.severity,
                  column: err.column
                });
                emitted += 1;
              }
            }
          } else if (success) {
            if (typeof onClearErrorMarkers === "function") {
              onClearErrorMarkers();
            }
          }
        },
        onGoToLine(lineNum, targetFilePath = null) {
          if (!isDockedActive) {
            closePreview();
          }
          const resolvedPath =
            (typeof targetFilePath === "string" && targetFilePath.trim()) || activeFile?.path || "";
          if (typeof onOpenFileAtLine === "function" && resolvedPath) {
            onOpenFileAtLine(resolvedPath, lineNum, 1);
          } else if (typeof onGoToLine === "function") {
            onGoToLine(lineNum);
          }
        },
        onConfirmWasmDownload: () =>
          confirmDialogAsync({
            title: t("preview.wasm.confirmTitle"),
            message: t("preview.wasm.confirmMessage"),
            confirmText: t("preview.wasm.confirmBtn")
          }),
        onAskAiFix:
          typeof onAskAiFix === "function"
            ? (payload) => {
                if (!isDockedActive) {
                  closePreview();
                }
                onAskAiFix(payload);
              }
            : undefined
      });
      activeCRunnerDestroy = runnerInstance?.destroy || null;
    }
    syncDockControls();
  }

  async function renderActiveTabPreview() {
    const seq = ++renderSeq;
    const isStale = () => destroyed || seq !== renderSeq;
    const { files, activeFileId, projectId } = getWorkspaceSnapshot();
    const activeFile = activeFileId
      ? files.find((f) => normalizePath(f.path) === normalizePath(activeFileId)) || null
      : null;

    if (!activeFile) {
      showUnavailableState({
        headerTitle: t("preview.title.generic"),
        badgeText: "",
        messageTitle: t("preview.noActiveTab.title"),
        messageDesc: t("preview.noActiveTab.desc")
      });
      return;
    }

    currentPreviewPath = activeFile.path;

    const ext = getFileExtension(activeFile.path);
    activePreviewExt = ext;
    const extLabel = ext ? `.${ext}` : t("preview.unsupported.noExt");
    const folder = getParentFolder(activeFile.path);

    // 1. Pestaña HTML: ensambla recursos relativos de todo el proyecto web
    if (HTML_EXTENSIONS.has(ext)) {
      await loadAcorn().catch(() => {});
      if (isStale()) return;
      savePreviewHtml(projectId, activeFile.path);
      resetPreviewHistory(files, activeFile.path);

      const { html, assetMap } = await prepareHtmlForPreview(activeFile, files);
      if (isStale()) return;
      const renderNonce = String(generateBridgeNonce() || "");
      const compiledHtml = bundleHtmlWithFolderAssets(activeFile.path, html, assetMap, null, guardJs, null, true, {
        bridgeNonce: renderNonce,
        strictOffline: getStrictOfflinePreviewMode()
      });
      showRunnableIframe({
        headerTitle: t("preview.title.html"),
        badgeText: activeFile.path,
        compiledHtml,
        siblingHtml: null,
        sandboxMode: "web",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 2. TypeScript / TSX / JSX (.ts / .tsx / .jsx) antes de JS_EXTENSIONS para garantizar transpilación JSX
    if (ext === "jsx" || TS_EXTENSIONS.has(ext)) {
      await loadAcorn().catch(() => {});
      if (isStale()) return;
      if (tsRunOverride === "compiler") {
        await showCRunnerView(activeFile, files, seq, projectId);
        return;
      }
      const savedHtml = getSavedPreviewHtml(projectId);
      const bestHtml = findBestHtmlEntrypoint(files, activeFile, savedHtml);
      if (bestHtml) {
        resetPreviewHistory(files, bestHtml.path);

        const { html, assetMap } = await prepareHtmlForPreview(bestHtml, files);
        if (isStale()) return;
        assetMap.set(normalizePath(activeFile.path), activeFile);
        const renderNonce = String(generateBridgeNonce() || "");
        const compiledHtml = bundleHtmlWithFolderAssets(
          bestHtml.path,
          html,
          assetMap,
          activeFile,
          guardJs,
          null,
          true,
          { bridgeNonce: renderNonce, strictOffline: getStrictOfflinePreviewMode() }
        );
        showRunnableIframe({
          headerTitle: ext === "tsx" || ext === "jsx" ? t("preview.title.tsxOffline") : t("preview.title.tsOffline"),
          badgeText: `${activeFile.path} (${bestHtml.shortName || bestHtml.path})`,
          compiledHtml,
          siblingHtml: bestHtml,
          modeLabel: t("preview.useRemoteCompiler"),
          sandboxMode: "web",
          bridgeNonce: renderNonce
        });
        return;
      }
      hideWebNavigationControls();
      await ensureStandaloneDepsLoaded(activeFile, files);
      if (isStale()) return;
      const renderNonce = String(generateBridgeNonce() || "");
      const compiledTsHtml = buildStandaloneTsPreview(activeFile, guardJs, {
        assetMap: buildWorkspaceAssetMap(files),
        bridgeNonce: renderNonce,
        strictOffline: getStrictOfflinePreviewMode()
      });
      showRunnableIframe({
        headerTitle: ext === "tsx" || ext === "jsx" ? t("preview.title.tsxOffline") : t("preview.title.tsOffline"),
        badgeText: activeFile.path,
        compiledHtml: compiledTsHtml,
        siblingHtml: null,
        modeLabel: t("preview.useRemoteCompiler"),
        sandboxMode: "web",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 3. Pestaña JS: ejecuta el archivo .js (asociado al HTML del proyecto o en sandbox aislado)
    if (JS_EXTENSIONS.has(ext)) {
      await loadAcorn().catch(() => {});
      if (isStale()) return;
      const savedHtml = getSavedPreviewHtml(projectId);
      const bestHtml = findBestHtmlEntrypoint(files, activeFile, savedHtml);

      if (jsRunOverride === "auto") {
        jsRunOverride = bestHtml ? "folder" : "standalone";
      }

      if (jsRunOverride === "folder" && bestHtml) {
        resetPreviewHistory(files, bestHtml.path);

        const { html, assetMap } = await prepareHtmlForPreview(bestHtml, files);
        if (isStale()) return;
        assetMap.set(normalizePath(activeFile.path), activeFile);

        const renderNonce = String(generateBridgeNonce() || "");
        const compiledHtml = bundleHtmlWithFolderAssets(
          bestHtml.path,
          html,
          assetMap,
          activeFile,
          guardJs,
          null,
          true,
          { bridgeNonce: renderNonce, strictOffline: getStrictOfflinePreviewMode() }
        );
        showRunnableIframe({
          headerTitle: t("preview.title.js"),
          badgeText: `${activeFile.path} (${bestHtml.shortName || bestHtml.path})`,
          compiledHtml,
          siblingHtml: bestHtml,
          sandboxMode: "web",
          bridgeNonce: renderNonce
        });
        return;
      }

      hideWebNavigationControls();
      await ensureStandaloneDepsLoaded(activeFile, files);
      if (isStale()) return;
      const renderNonce = String(generateBridgeNonce() || "");
      const compiledJsHtml = buildStandaloneJsPreview(activeFile, guardJs, {
        assetMap: buildWorkspaceAssetMap(files),
        bridgeNonce: renderNonce,
        strictOffline: getStrictOfflinePreviewMode()
      });
      showRunnableIframe({
        headerTitle: t("preview.title.js"),
        badgeText: activeFile.path,
        compiledHtml: compiledJsHtml,
        siblingHtml: bestHtml,
        sandboxMode: "web",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 4. Pestaña CSS: sobre HTML del proyecto o muestrario HTML sandbox independiente
    if (CSS_EXTENSIONS.has(ext)) {
      const savedHtml = getSavedPreviewHtml(projectId);
      const bestHtml = findBestHtmlEntrypoint(files, activeFile, savedHtml);
      if (bestHtml) {
        resetPreviewHistory(files, bestHtml.path);

        const { html, assetMap } = await prepareHtmlForPreview(bestHtml, files);
        if (isStale()) return;
        assetMap.set(normalizePath(activeFile.path), activeFile);

        const renderNonce = String(generateBridgeNonce() || "");
        const compiledHtml = bundleHtmlWithFolderAssets(
          bestHtml.path,
          html,
          assetMap,
          null,
          guardJs,
          activeFile,
          true,
          { bridgeNonce: renderNonce, strictOffline: getStrictOfflinePreviewMode() }
        );
        showRunnableIframe({
          headerTitle: t("preview.title.css"),
          badgeText: `${activeFile.path} (${bestHtml.shortName || bestHtml.path})`,
          compiledHtml,
          siblingHtml: null,
          sandboxMode: "web",
          bridgeNonce: renderNonce
        });
      } else {
        hideWebNavigationControls();
        if (isFileContentUnloaded(activeFile) && typeof ensureFileLoaded === "function") {
          await ensureFileLoaded(activeFile);
          if (isStale()) return;
        }
        const compiledCssHtml = buildStandaloneCssPreview(activeFile, {
          strictOffline: getStrictOfflinePreviewMode()
        });
        showRunnableIframe({
          headerTitle: t("preview.title.css"),
          badgeText: t("preview.css.standaloneBadge", { path: activeFile.path }),
          compiledHtml: compiledCssHtml,
          siblingHtml: null,
          hasConsole: false,
          hasRepl: false,
          sandboxMode: "css",
          bridgeNonce: ""
        });
      }
      return;
    }

    // Asegurar carga de activeFile y archivos compañeros si provienen de GitHub lazy
    if (isFileContentUnloaded(activeFile) && typeof ensureFileLoaded === "function") {
      await ensureFileLoaded(activeFile);
      if (isStale()) return;
    }

    // 4b. Pestaña JSON (.json): árbol colapsable formateado + validación + copiar (sin scripts)
    if (JSON_EXTENSIONS.has(ext)) {
      hideWebNavigationControls();
      const { html: compiledJsonHtml, formatted } = buildStandaloneJsonPreview(activeFile);
      lastFormattedJson = formatted;
      showRunnableIframe({
        headerTitle: t("preview.title.json"),
        badgeText: activeFile.path,
        compiledHtml: compiledJsonHtml,
        siblingHtml: null,
        modeLabel: t("preview.json.copy"),
        hasConsole: false,
        hasRepl: false,
        sandboxMode: "json",
        bridgeNonce: ""
      });
      return;
    }

    const folderPrefix = folder ? `${folder}/` : "";
    let unloadedFolderCompanions = [];
    if (PYTHON_EXTENSIONS.has(ext)) {
      const pySameFolder = [];
      const pyOtherFolder = [];
      for (const f of files || []) {
        if (!f || !f.path || f.isFolder || f.isBinary || !isFileContentUnloaded(f)) continue;
        const clean = normalizePath(f.path);
        if (isIgnoredPreviewPath(clean) || isSensitivePreviewAssetPath(clean)) continue;
        if (!PYTHON_FS_SAFE_EXTENSIONS.has(getFileExtension(clean))) continue;
        if (!folderPrefix || clean.startsWith(folderPrefix)) {
          pySameFolder.push(f);
        } else {
          pyOtherFolder.push(f);
        }
      }
      unloadedFolderCompanions = [...pySameFolder, ...pyOtherFolder].slice(0, MAX_PYTHON_FS_FILES);
    } else {
      const isCompiledLang =
        C_EXTENSIONS.has(ext) ||
        CPP_EXTENSIONS.has(ext) ||
        RUST_EXTENSIONS.has(ext) ||
        GO_EXTENSIONS.has(ext) ||
        JAVA_EXTENSIONS.has(ext) ||
        CSHARP_EXTENSIONS.has(ext);
      unloadedFolderCompanions = (files || []).filter((f) => {
        if (!f || !f.path || !isFileContentUnloaded(f)) return false;
        const clean = normalizePath(f.path);
        if (isIgnoredPreviewPath(clean)) return false;
        if (MARKDOWN_EXTENSIONS.has(ext)) {
          return IMAGE_EXTENSIONS.has(getFileExtension(clean));
        }
        if (isCompiledLang) {
          const fExt = getFileExtension(clean);
          return (
            C_EXTENSIONS.has(fExt) ||
            CPP_EXTENSIONS.has(fExt) ||
            RUST_EXTENSIONS.has(fExt) ||
            GO_EXTENSIONS.has(fExt) ||
            JAVA_EXTENSIONS.has(fExt) ||
            CSHARP_EXTENSIONS.has(fExt)
          );
        }
        return !folderPrefix || clean.startsWith(folderPrefix);
      }).slice(0, MAX_PROJECT_IMAGE_PRELOADS_DYNAMIC_DESKTOP);
    }
    if (unloadedFolderCompanions.length > 0) {
      await loadFilesBatch(unloadedFolderCompanions);
      if (isStale()) return;
    }

    // 5. Pestaña Python: ejecuta Python 3 real en el navegador (Pyodide WebAssembly) con entrada inline sin popups
    if (PYTHON_EXTENSIONS.has(ext)) {
      ensureOriginPreconnect("https://cdn.jsdelivr.net");
      hideWebNavigationControls();
      const renderNonce = String(generateBridgeNonce() || "");
      const compiledPyHtml = buildStandalonePythonPreview(activeFile, files, folder, {
        bridgeNonce: renderNonce
      });
      showRunnableIframe({
        headerTitle: t("preview.title.python"),
        badgeText: activeFile.path,
        compiledHtml: compiledPyHtml,
        siblingHtml: null,
        consoleTitle: t("preview.console.python"),
        hasConsole: true,
        sandboxMode: "python",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 6. Pestaña Markdown (.md / README.md): documento formateado limpio (sandbox estricto sin scripts)
    if (MARKDOWN_EXTENSIONS.has(ext)) {
      hideWebNavigationControls();
      const compiledMdHtml = buildMarkdownPreview(activeFile, buildWorkspaceAssetMap(files), {
        strictOffline: getStrictOfflinePreviewMode()
      });
      showRunnableIframe({
        headerTitle: t("preview.title.markdown"),
        badgeText: activeFile.path,
        compiledHtml: compiledMdHtml,
        siblingHtml: null,
        hasConsole: false,
        sandboxMode: "markdown",
        bridgeNonce: ""
      });
      return;
    }

    // 7. Pestaña SQL (.sql): base de datos SQLite interactiva en WebAssembly
    if (SQL_EXTENSIONS.has(ext)) {
      ensureOriginPreconnect("https://cdn.jsdelivr.net");
      hideWebNavigationControls();
      if (titleEl) titleEl.textContent = t("preview.title.sql");
      if (fileBadgeEl) {
        fileBadgeEl.textContent = activeFile.path;
        fileBadgeEl.hidden = false;
      }
      const { buildSqlRunnerPreview, loadSqlQueryHistory } = await loadSqlRunner();
      if (isStale()) return;
      const renderNonce = String(generateBridgeNonce() || "");
      const recentQueries = typeof loadSqlQueryHistory === "function" ? loadSqlQueryHistory(projectId) : [];
      const compiledSqlHtml = buildSqlRunnerPreview(activeFile, {
        bridgeNonce: renderNonce,
        recentQueries
      });
      showRunnableIframe({
        headerTitle: t("preview.title.sql"),
        badgeText: activeFile.path,
        compiledHtml: compiledSqlHtml,
        siblingHtml: null,
        consoleTitle: t("preview.console.sql"),
        hasConsole: true,
        hasRepl: false,
        sandboxMode: "sql",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 8. Pestaña C / C++ / Rust / Go / Java / C#: Runner nativo sin iframe con árbol completo del proyecto
    if (
      C_EXTENSIONS.has(ext) ||
      CPP_EXTENSIONS.has(ext) ||
      RUST_EXTENSIONS.has(ext) ||
      GO_EXTENSIONS.has(ext) ||
      JAVA_EXTENSIONS.has(ext) ||
      CSHARP_EXTENSIONS.has(ext)
    ) {
      await showCRunnerView(activeFile, files, seq, projectId);
      return;
    }

    // 9. Pestaña Imagen (.png, .jpg, .jpeg, .gif, .webp, .avif, .ico, .bmp, .svg)
    if (IMAGE_EXTENSIONS.has(ext)) {
      const savedHtml = getSavedPreviewHtml(projectId);
      const bestHtml = findBestHtmlEntrypoint(files, activeFile, savedHtml);

      if (imageRunOverride === "auto") {
        imageRunOverride = bestHtml ? "folder" : "standalone";
      }

      if (imageRunOverride === "folder" && bestHtml) {
        resetPreviewHistory(files, bestHtml.path);

        const { html, assetMap } = await prepareHtmlForPreview(bestHtml, files);
        if (isStale()) return;
        assetMap.set(normalizePath(activeFile.path), activeFile);

        const renderNonce = String(generateBridgeNonce() || "");
        const compiledHtml = bundleHtmlWithFolderAssets(
          bestHtml.path,
          html,
          assetMap,
          null,
          guardJs,
          null,
          true,
          { bridgeNonce: renderNonce, strictOffline: getStrictOfflinePreviewMode() }
        );
        showRunnableIframe({
          headerTitle: t("preview.title.imageInHtml"),
          badgeText: `${activeFile.path} (${bestHtml.shortName || bestHtml.path})`,
          compiledHtml,
          siblingHtml: bestHtml,
          modeLabel: t("preview.viewSingleImage"),
          sandboxMode: "web",
          bridgeNonce: renderNonce
        });
        return;
      }

      hideWebNavigationControls();
      const compiledImgHtml = buildStandaloneImagePreview(activeFile);
      showRunnableIframe({
        headerTitle: t("preview.title.image"),
        badgeText: activeFile.path,
        compiledHtml: compiledImgHtml,
        siblingHtml: bestHtml,
        modeLabel: bestHtml ? t("preview.viewImageInHtml") : "",
        hasConsole: false,
        hasRepl: false,
        sandboxMode: "image",
        bridgeNonce: ""
      });
      return;
    }

    // 10. Extensiones no soportadas
    hideWebNavigationControls();
    showUnavailableState({
      headerTitle: t("preview.title.generic"),
      badgeText: activeFile.path,
      messageTitle: t("preview.unsupported.title", { ext: extLabel }),
      messageDesc: t("preview.unsupported.desc")
    });
  }

  function notifyDocumentChanged(_filePath) {
    if (destroyed || !previewSessionActive || !isDockedActive || !autoReloadEnabled) return;
    if (typeof document !== "undefined" && document.hidden) {
      clearAutoReloadTimer();
      return;
    }
    if (!isAutoReloadableMode()) return;
    clearAutoReloadTimer();
    autoReloadTimer = setTimeout(() => {
      autoReloadTimer = null;
      if (destroyed || !previewSessionActive || !isDockedActive || !autoReloadEnabled) return;
      if (typeof document !== "undefined" && document.hidden) return;
      if (!isAutoReloadableMode()) return;
      reloadCurrentPreview();
    }, AUTO_RELOAD_DEBOUNCE_MS);
  }

  return {
    openPreview,
    closePreview,
    isOpen: () => Boolean(previewSessionActive && (isDockedActive || dialog?.open)),
    isDocked: () => Boolean(previewSessionActive && isDockedActive),
    setDockMode,
    notifyDocumentChanged,
    destroy() {
      destroyed = true;
      clearAutoReloadTimer();
      clearTimeout(jsonCopyResetTimer);
      jsonCopyResetTimer = null;
      if (dockDragRaf && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(dockDragRaf);
        dockDragRaf = 0;
      }
      document?.body?.classList?.remove?.("is-resizing-preview-dock");
      if (isDockedActive) {
        unmountDockShellToDialog();
      }
      if (previewSessionActive) {
        handlePreviewCloseCleanup();
      } else {
        stopIframe();
        consolePanelCtrl.resetSession();
      }
      iframeLoadController?.abort();
      iframeLoadController = null;
      closeActiveChannelPort();
      deviceFrameCtrl.destroy();
      controller?.abort();
    }
  };
}
