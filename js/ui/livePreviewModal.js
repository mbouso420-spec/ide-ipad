import { loadAcornModule } from "../editor/liveLinter.js";
import { normalizePath } from "../storage/workspaceDb.js";
import {
  CREDENTIALS_UPDATED_EVENT,
  GITHUB_TOKEN_STORAGE_KEY,
  redactSensitiveTokens
} from "../security/credentialGuard.js";
import { instrumentLoops } from "../preview/loopGuard.js";
import {
  isBlockedPreviewUrlScheme,
  isIgnoredPreviewPath,
  buildSafeImageDataUrl,
  ensureOriginPreconnect,
  getStrictOfflinePreviewMode
} from "../preview/previewUtils.js";
import { PYTHON_FS_SAFE_EXTENSIONS, MAX_PYTHON_FS_FILES } from "../preview/pythonRunner.js";
import { parseConsoleErrorLocation, resolveErrorTargetFile } from "../preview/consoleErrorParser.js";
import { downloadBlob, isTouchOrMobileDevice } from "../utils/dom.js";
import { readStoredValue, saveStoredValue } from "../utils/storage.js";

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
  image: "allow-scripts",
  python: "allow-scripts",
  sql: "allow-scripts",
  web: "allow-scripts allow-forms allow-popups"
});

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
  filterFolderScopeFiles,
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
  const navControls = dialog?.querySelector(".preview-nav-controls");
  const deviceSwitcher = dialog?.querySelector(".preview-device-switcher");

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  const passiveListenOpts = controller ? { passive: true, signal: controller.signal } : { passive: true };

  let consoleVisible = true;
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
  let activePreviewExt = "";
  let preferredDockMode = readStoredValue(PREVIEW_DOCK_MODE_KEY, "modal") === "dock" ? "dock" : "modal";
  let autoReloadEnabled = readStoredValue(PREVIEW_AUTORELOAD_KEY, "1") !== "0";
  let isDockedActive = false;
  let suppressDialogCloseCleanup = false;
  let autoReloadTimer = null;
  let dockDragRaf = 0;
  const consoleActionMeta = new WeakMap();
  /** @type {"auto" | "standalone" | "folder"} */
  let jsRunOverride = "auto";
  /** @type {"auto" | "browser" | "compiler"} */
  let tsRunOverride = "auto";
  /** @type {"auto" | "standalone" | "folder"} */
  let imageRunOverride = "auto";
  let activeCRunnerDestroy = null;
  const replHistory = [];
  let replHistoryIdx = -1;

  let historyStack = [];
  let historyIndex = -1;

  function closeActiveChannelPort() {
    activeChannelConnected = false;
    if (!activeChannelPort) return;
    try {
      activeChannelPort.onmessage = null;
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
      headerTitle: "Vista previa de HTML",
      badgeText: targetFile.path,
      compiledHtml,
      siblingHtml: null,
      sandboxMode: "web",
      bridgeNonce: renderNonce
    });
  }

  const deviceButtons = dialog?.querySelectorAll(".preview-device-btn") || [];
  deviceButtons.forEach((btn) => {
    btn.setAttribute("aria-checked", String(btn.classList.contains("is-active")));
    btn.addEventListener("click", () => {
      const device = btn.getAttribute("data-device") || "desktop";
      deviceButtons.forEach((b) => {
        const isSelected = b === btn;
        b.classList.toggle("is-active", isSelected);
        b.setAttribute("aria-checked", String(isSelected));
      });
      if (iframe) {
        iframe.className = `preview-iframe device-${device}`;
      }
    }, listenOpts);
  });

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
      sidePanelsWidth += measurePanel("panel-ai", ds.rightOpen, 340);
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
          ? "Desacoplar vista previa a ventana modal"
          : "Acoplar vista previa junto al editor (pantallas anchas / iPad horizontal)"
      );
      const labelSpan = dockBtn.querySelector?.("span");
      if (labelSpan) {
        labelSpan.textContent = isDockedActive ? "Desacoplar" : "Acoplar";
      } else {
        dockBtn.textContent = isDockedActive ? "Desacoplar" : "Acoplar";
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
    clearConsoleOutput();
    cachedKnownSecrets = null;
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
      }
    }, listenOpts);
  }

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
    if (currentSandboxMode === "web" || currentSandboxMode === "markdown") {
      reloadCurrentPreview();
    }
  }, listenOpts);

  syncDockControls();

  jsModeBtn?.addEventListener("click", () => {
    if (destroyed) return;
    if (TS_EXTENSIONS.has(activePreviewExt)) {
      tsRunOverride = tsRunOverride === "compiler" ? "browser" : "compiler";
    } else if (IMAGE_EXTENSIONS.has(activePreviewExt)) {
      imageRunOverride = imageRunOverride === "folder" ? "standalone" : "folder";
    } else {
      jsRunOverride = jsRunOverride === "folder" ? "standalone" : "folder";
    }
    void renderActiveTabPreview();
  }, listenOpts);

  replForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    const code = String(replInput?.value || "").trim();
    if (!code || !iframe?.contentWindow || !hasControlledSrcdoc) return;
    if (replHistory[replHistory.length - 1] !== code) {
      replHistory.push(code);
      if (replHistory.length > 50) replHistory.shift();
    }
    replHistoryIdx = replHistory.length;
    const replMsg = { source: "studio-ide-repl", action: "eval", code };
    if (activeChannelConnected && activeChannelPort) {
      try {
        activeChannelPort.postMessage(replMsg);
        if (replInput) replInput.value = "";
        return;
      } catch (_) {
        /* fallback a iframe.contentWindow */
      }
    }
    if (currentBridgeNonce) {
      replMsg.nonce = currentBridgeNonce;
    }
    iframe.contentWindow.postMessage(replMsg, "*");
    if (replInput) replInput.value = "";
  }, listenOpts);

  replInput?.addEventListener("keydown", (event) => {
    if (replHistory.length === 0) return;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (replHistoryIdx < 0 || replHistoryIdx > replHistory.length) {
        replHistoryIdx = replHistory.length;
      }
      replHistoryIdx = Math.max(0, replHistoryIdx - 1);
      replInput.value = replHistory[replHistoryIdx] || "";
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      replHistoryIdx = Math.min(replHistory.length, replHistoryIdx + 1);
      replInput.value = replHistoryIdx < replHistory.length ? replHistory[replHistoryIdx] : "";
    }
  }, listenOpts);

  reloadBtn?.addEventListener("click", () => {
    reloadCurrentPreview();
  }, listenOpts);

  toggleConsoleBtn?.addEventListener("click", () => {
    consoleVisible = !consoleVisible;
    if (consolePanel && !iframe?.hidden) {
      consolePanel.hidden = !consoleVisible;
    }
    toggleConsoleBtn.setAttribute("aria-pressed", String(consoleVisible));
  }, listenOpts);

  clearConsoleBtn?.addEventListener("click", () => {
    clearConsoleOutput();
  }, listenOpts);

  consoleList?.addEventListener("click", (event) => {
    if (destroyed) return;
    const jumpBtn = event.target?.closest?.(".preview-log-jump-btn");
    if (jumpBtn) {
      const meta = consoleActionMeta.get(jumpBtn);
      if (!meta) return;
      if (!isDockedActive) {
        closePreview();
      }
      if (typeof onOpenFileAtLine === "function") {
        onOpenFileAtLine(meta.filePath, meta.line, meta.column || 1);
      } else if (typeof onGoToLine === "function" && meta.line > 0) {
        onGoToLine(meta.line);
      }
      return;
    }
    const aiBtn = event.target?.closest?.(".preview-log-ai-btn");
    if (aiBtn) {
      const meta = consoleActionMeta.get(aiBtn);
      if (!meta || typeof onAskAiFix !== "function") return;
      if (!isDockedActive) {
        closePreview();
      }
      onAskAiFix({
        filePath: meta.filePath,
        line: meta.line,
        column: meta.column,
        message: meta.message
      });
    }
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
        return;
      }
      // Navegación inesperada dentro del sandbox: invalidar confianza en el documento activo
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

  let consoleScrollRaf = 0;

  function clearConsoleOutput() {
    if (consoleScrollRaf && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(consoleScrollRaf);
      consoleScrollRaf = 0;
    }
    if (!consoleList) return;
    consoleList.innerHTML = "";
  }

  function scheduleConsoleScrollBottom() {
    if (!consoleList || consoleScrollRaf) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      consoleScrollRaf = window.requestAnimationFrame(() => {
        consoleScrollRaf = 0;
        if (consoleList && !destroyed && (!document || !document.hidden)) {
          consoleList.scrollTop = consoleList.scrollHeight;
        }
      });
    } else {
      consoleList.scrollTop = consoleList.scrollHeight;
    }
  }

  const MAX_CONSOLE_LINES = 500;
  const MAX_CONSOLE_LINE_CHARS = 10000;
  let cachedKnownSecrets = null;

  function collectActiveKnownSecrets() {
    const secrets = [];
    if (typeof window === "undefined") return secrets;
    const keyNames = [
      GITHUB_TOKEN_STORAGE_KEY,
      "ide.ai.key.gemini",
      "ide.ai.key.groq",
      "ide.ai.key.openrouter",
      "ide.ai.key.mistral"
    ];
    for (const storeName of ["localStorage", "sessionStorage"]) {
      try {
        const store = window[storeName];
        if (!store || typeof store.getItem !== "function") continue;
        for (const k of keyNames) {
          const val = store.getItem(k);
          if (typeof val === "string" && val.trim().length >= 8) {
            secrets.push(val.trim());
          }
        }
      } catch {
        // storage no disponible
      }
    }
    return secrets;
  }

  function getCachedKnownSecrets() {
    if (cachedKnownSecrets === null) {
      cachedKnownSecrets = collectActiveKnownSecrets();
    }
    return cachedKnownSecrets;
  }

  const refreshCachedKnownSecrets = () => {
    if (!destroyed && cachedKnownSecrets !== null) {
      cachedKnownSecrets = collectActiveKnownSecrets();
    }
  };
  window?.addEventListener?.(CREDENTIALS_UPDATED_EVENT, refreshCachedKnownSecrets, listenOpts);
  window?.addEventListener?.("storage", refreshCachedKnownSecrets, listenOpts);

  function appendConsoleLine(level, text) {
    if (!consoleList) return;
    while (consoleList.children.length >= MAX_CONSOLE_LINES && consoleList.firstElementChild) {
      consoleList.removeChild(consoleList.firstElementChild);
    }
    let rawStr = "";
    try {
      rawStr = typeof text === "string" ? text : String(text ?? "");
    } catch {
      rawStr = "[valor no serializable]";
    }
    const preSlice = rawStr.length > MAX_CONSOLE_LINE_CHARS + 512
      ? rawStr.slice(0, MAX_CONSOLE_LINE_CHARS + 512)
      : rawStr;
    let redacted = "";
    try {
      redacted = redactSensitiveTokens(preSlice, getCachedKnownSecrets());
    } catch {
      redacted = "[salida omitida por error de redacción]";
    }
    const safeText =
      rawStr.length > MAX_CONSOLE_LINE_CHARS || redacted.length > MAX_CONSOLE_LINE_CHARS
        ? `${redacted.slice(0, MAX_CONSOLE_LINE_CHARS)}… [truncado]`
        : redacted;
    const item = document.createElement("div");
    item.className =
      level === "error"
        ? "preview-log-item is-error"
        : level === "warn"
          ? "preview-log-item is-warn"
          : "preview-log-item";

    const textSpan = document.createElement("span");
    textSpan.className = "preview-log-text";
    textSpan.textContent = safeText;
    if (!(typeof Node === "function" && item instanceof Node)) {
      item.textContent = safeText;
    }
    item.appendChild(textSpan);

    if (level === "error" || level === "warn") {
      const snap = typeof getWorkspaceSnapshot === "function" ? getWorkspaceSnapshot() : null;
      const files = Array.isArray(snap?.files) ? snap.files : [];
      const activeFilePath = snap?.activeFileId || "";
      const fallbackPath = currentPreviewPath || activeFilePath;
      const parsed = parseConsoleErrorLocation(safeText, fallbackPath);
      const targetFile = resolveErrorTargetFile(files, parsed?.filePath || "", fallbackPath);
      const resolvedPath = targetFile?.path || parsed?.filePath || fallbackPath || "";
      const line = parsed && Number.isFinite(parsed.line) && parsed.line >= 1 ? parsed.line : null;
      const column = parsed && Number.isFinite(parsed.column) && parsed.column >= 1 ? parsed.column : null;

      const canJump = Boolean(line && (typeof onOpenFileAtLine === "function" || typeof onGoToLine === "function"));
      const canAskAi = level === "error" && typeof onAskAiFix === "function";

      if (canJump || canAskAi) {
        const actionsEl = document.createElement("div");
        actionsEl.className = "preview-log-actions";

        if (canJump) {
          const jumpBtn = document.createElement("button");
          jumpBtn.type = "button";
          jumpBtn.className = "preview-log-jump-btn";
          const shortName = resolvedPath ? resolvedPath.split("/").pop() : "";
          jumpBtn.textContent = shortName ? `Ir a ${shortName}:L${line}` : `Ir a L${line}`;
          jumpBtn.setAttribute(
            "title",
            resolvedPath
              ? `Ir a ${resolvedPath} línea ${line}${column ? `, columna ${column}` : ""}`
              : `Ir a la línea ${line}`
          );
          consoleActionMeta.set(jumpBtn, { filePath: resolvedPath, line, column: column || 1 });
          actionsEl.appendChild(jumpBtn);
        }

        if (canAskAi) {
          const aiBtn = document.createElement("button");
          aiBtn.type = "button";
          aiBtn.className = "preview-log-ai-btn";
          aiBtn.textContent = "Corregir con IA";
          aiBtn.setAttribute("title", "Enviar este error al asistente IA para analizar y corregir");
          consoleActionMeta.set(aiBtn, {
            filePath: resolvedPath,
            line: line || undefined,
            column: column || undefined,
            message: safeText
          });
          actionsEl.appendChild(aiBtn);
        }

        item.appendChild(actionsEl);
      }
    }

    consoleList.appendChild(item);
    scheduleConsoleScrollBottom();
  }

  function resolvePreviewHeaderTitle(activeFile) {
    if (!activeFile || !activeFile.path) return "Vista previa";
    const ext = getFileExtension(activeFile.path);
    if (HTML_EXTENSIONS.has(ext)) return "Vista previa de HTML";
    if (JS_EXTENSIONS.has(ext)) return "Vista previa de JS";
    if (CSS_EXTENSIONS.has(ext)) return "Vista previa de CSS";
    if (PYTHON_EXTENSIONS.has(ext)) return "Vista previa de Python";
    if (MARKDOWN_EXTENSIONS.has(ext)) return "Vista previa de Markdown";
    if (SQL_EXTENSIONS.has(ext)) return "Vista previa de SQL (SQLite)";
    if (TS_EXTENSIONS.has(ext)) {
      if (tsRunOverride === "compiler") return "Compilador TypeScript";
      return ext === "tsx" ? "Vista previa de TSX (Offline)" : "Vista previa de TypeScript (Offline)";
    }
    if (ext === "rs") return "Compilador Rust (rustc)";
    if (ext === "go") return "Compilador Go (golang)";
    if (JAVA_EXTENSIONS.has(ext)) return "Compilador Java (OpenJDK)";
    if (CSHARP_EXTENSIONS.has(ext)) return "Compilador C# (.NET)";
    if (ext === "h" || ext === "hpp") return ext === "h" ? "Cabecera C (.h)" : "Cabecera C++ (.hpp)";
    if (C_EXTENSIONS.has(ext)) return "Compilador C (GCC)";
    if (CPP_EXTENSIONS.has(ext)) return "Compilador C++ (G++)";
    if (IMAGE_EXTENSIONS.has(ext)) return "Vista previa de Imagen";
    return "Vista previa";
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
    if (consolePanel) consolePanel.hidden = true;
    if (replForm) replForm.hidden = true;
    if (jsModeBtn) jsModeBtn.hidden = true;
    hideWebNavigationControls();
  }

  async function openPreview() {
    if (!dialog || destroyed) return;
    const openSeq = ++renderSeq;
    previewSessionActive = true;
    cachedKnownSecrets = collectActiveKnownSecrets();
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
    await acornPromise;
    if (destroyed || openSeq !== renderSeq) return;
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
    await renderActiveTabPreview();
  }

  function showUnavailableState({ headerTitle, badgeText, messageTitle, messageDesc }) {
    stopIframe();
    clearConsoleOutput();
    hideWebNavigationControls();
    if (deviceSwitcher) deviceSwitcher.hidden = true;

    if (titleEl) titleEl.textContent = headerTitle;
    if (fileBadgeEl) {
      fileBadgeEl.textContent = badgeText || "";
      fileBadgeEl.hidden = !badgeText;
    }
    if (jsModeBtn) jsModeBtn.hidden = true;
    if (reloadBtn) reloadBtn.hidden = true;
    if (toggleConsoleBtn) toggleConsoleBtn.hidden = true;
    if (iframe) iframe.hidden = true;
    if (iframeWrapper) iframeWrapper.hidden = true;
    if (cRunnerContainer) cRunnerContainer.hidden = true;
    if (consolePanel) consolePanel.hidden = true;
    if (replForm) replForm.hidden = true;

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
    consoleTitle = "Consola JS",
    hasConsole = true,
    hasRepl = true,
    modeLabel = null,
    sandboxMode = "web",
    bridgeNonce = ""
  }) {
    previewSessionActive = true;
    stopIframe({ resetSrcdoc: false });
    clearConsoleOutput();
    if (cRunnerContainer) cRunnerContainer.hidden = true;
    const wasWrapperHidden = Boolean(iframeWrapper?.hidden);
    if (iframeWrapper) iframeWrapper.hidden = false;
    if (deviceSwitcher) deviceSwitcher.hidden = false;

    if (titleEl) titleEl.textContent = headerTitle;
    if (consoleTitleEl) consoleTitleEl.textContent = consoleTitle;
    if (fileBadgeEl) {
      fileBadgeEl.textContent = badgeText || "";
      fileBadgeEl.hidden = !badgeText;
    }

    if (unavailableBox) unavailableBox.hidden = true;
    if (reloadBtn) reloadBtn.hidden = false;
    if (toggleConsoleBtn) {
      toggleConsoleBtn.hidden = !hasConsole;
      toggleConsoleBtn.setAttribute("aria-pressed", String(consoleVisible));
    }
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
        freshIframe.title = iframe.title || "Vista previa web en vivo";
        freshIframe.hidden = false;
        iframeLoadController?.abort();
        iframe.parentNode.replaceChild(freshIframe, iframe);
        iframe = freshIframe;
        iframeNeedsReplacement = false;
        bindIframeLoad(iframe);
      } else {
        if (typeof iframe.setAttribute === "function") {
          iframe.setAttribute("sandbox", sandboxValue);
        }
        iframe.hidden = false;
        iframeNeedsReplacement = false;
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
    if (consolePanel) {
      consolePanel.hidden = !hasConsole || !consoleVisible;
    }
    if (replForm) {
      replForm.hidden = !(hasConsole && hasRepl);
    }

    if (jsModeBtn) {
      if (modeLabel) {
        jsModeBtn.hidden = false;
        jsModeBtn.textContent = modeLabel;
      } else if (siblingHtml) {
        jsModeBtn.hidden = false;
        jsModeBtn.textContent =
          jsRunOverride === "folder"
            ? "Ejecutar solo este .js"
            : `Ver junto a ${siblingHtml.shortName}`;
      } else {
        jsModeBtn.hidden = true;
      }
    }
    syncDockControls();
  }

  async function showCRunnerView(activeFile, companionFiles = [], expectedSeq = renderSeq, projectId = "") {
    previewSessionActive = true;
    stopIframe();
    clearConsoleOutput();
    hideWebNavigationControls();
    if (deviceSwitcher) deviceSwitcher.hidden = true;

    const ext = getFileExtension(activeFile.path);
    const isC = C_EXTENSIONS.has(ext);
    if (titleEl) {
      if (ext === "rs") {
        titleEl.textContent = "Compilador Rust (rustc)";
      } else if (ext === "go") {
        titleEl.textContent = "Compilador Go (golang)";
      } else if (JAVA_EXTENSIONS.has(ext)) {
        titleEl.textContent = "Compilador Java (OpenJDK)";
      } else if (CSHARP_EXTENSIONS.has(ext)) {
        titleEl.textContent = "Compilador C# (.NET)";
      } else if (TS_EXTENSIONS.has(ext)) {
        titleEl.textContent = "Compilador TypeScript";
      } else if (ext === "h" || ext === "hpp") {
        titleEl.textContent = ext === "h" ? "Cabecera C (.h)" : "Cabecera C++ (.hpp)";
      } else {
        titleEl.textContent = isC ? "Compilador C (GCC)" : "Compilador C++ (G++)";
      }
    }
    if (fileBadgeEl) {
      fileBadgeEl.textContent = activeFile.path;
      fileBadgeEl.hidden = false;
    }

    if (unavailableBox) unavailableBox.hidden = true;
    if (iframe) iframe.hidden = true;
    if (iframeWrapper) iframeWrapper.hidden = true;
    if (consolePanel) consolePanel.hidden = true;
    if (replForm) replForm.hidden = true;
    if (jsModeBtn) {
      if (TS_EXTENSIONS.has(ext)) {
        jsModeBtn.hidden = false;
        jsModeBtn.textContent = "Ejecutar offline (TS/JSX)";
      } else {
        jsModeBtn.hidden = true;
      }
    }
    if (reloadBtn) reloadBtn.hidden = false;
    if (toggleConsoleBtn) toggleConsoleBtn.hidden = true;

    if (cRunnerContainer) {
      cRunnerContainer.hidden = false;
      const { mountCRunnerView } = await loadCRunner();
      if (destroyed || expectedSeq !== renderSeq) return;
      const runnerInstance = mountCRunnerView(cRunnerContainer, {
        activeFile,
        companionFiles,
        projectId,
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
        onGoToLine(lineNum) {
          if (!isDockedActive) {
            closePreview();
          }
          if (typeof onOpenFileAtLine === "function" && activeFile?.path) {
            onOpenFileAtLine(activeFile.path, lineNum, 1);
          } else if (typeof onGoToLine === "function") {
            onGoToLine(lineNum);
          }
        },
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
        headerTitle: "Vista previa",
        badgeText: "",
        messageTitle: "No hay ninguna pestaña activa",
        messageDesc: "Abrí un archivo en el editor central para ver su vista previa."
      });
      return;
    }

    currentPreviewPath = activeFile.path;

    const ext = getFileExtension(activeFile.path);
    activePreviewExt = ext;
    const extLabel = ext ? `.${ext}` : "sin extensión";
    const folder = getParentFolder(activeFile.path);

    // 1. Pestaña HTML: ensambla recursos relativos de todo el proyecto web
    if (HTML_EXTENSIONS.has(ext)) {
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
        headerTitle: "Vista previa de HTML",
        badgeText: activeFile.path,
        compiledHtml,
        siblingHtml: null,
        sandboxMode: "web",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 2. Pestaña JS: ejecuta el archivo .js (asociado al HTML del proyecto o en sandbox aislado)
    if (JS_EXTENSIONS.has(ext)) {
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
          headerTitle: "Vista previa de JS",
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
        bridgeNonce: renderNonce
      });
      showRunnableIframe({
        headerTitle: "Vista previa de JS",
        badgeText: activeFile.path,
        compiledHtml: compiledJsHtml,
        siblingHtml: bestHtml,
        sandboxMode: "web",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 3. Pestaña CSS: se previsualiza resolviendo de forma inteligente el HTML principal del proyecto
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
          headerTitle: "Vista previa de CSS",
          badgeText: `${activeFile.path} (${bestHtml.shortName || bestHtml.path})`,
          compiledHtml,
          siblingHtml: null,
          sandboxMode: "web",
          bridgeNonce: renderNonce
        });
      } else {
        hideWebNavigationControls();
        showUnavailableState({
          headerTitle: "Vista previa de CSS",
          badgeText: activeFile.path,
          messageTitle: `No hay ningún archivo .html en el proyecto para ${activeFile.shortName}`,
          messageDesc: "Creá un archivo .html en el proyecto para ver estos estilos aplicados en vivo."
        });
      }
      return;
    }

    // Asegurar carga de activeFile y archivos compañeros de la carpeta si provienen de GitHub lazy
    if (isFileContentUnloaded(activeFile) && typeof ensureFileLoaded === "function") {
      await ensureFileLoaded(activeFile);
      if (isStale()) return;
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
      unloadedFolderCompanions = (files || []).filter((f) => {
        if (!f || !f.path || !isFileContentUnloaded(f)) return false;
        const clean = normalizePath(f.path);
        if (isIgnoredPreviewPath(clean)) return false;
        if (MARKDOWN_EXTENSIONS.has(ext)) {
          return IMAGE_EXTENSIONS.has(getFileExtension(clean));
        }
        return !folderPrefix || clean.startsWith(folderPrefix);
      }).slice(0, MAX_PROJECT_IMAGE_PRELOADS_DYNAMIC_DESKTOP);
    }
    if (unloadedFolderCompanions.length > 0) {
      await loadFilesBatch(unloadedFolderCompanions);
      if (isStale()) return;
    }
    const hydratedSameFolderFiles = filterFolderScopeFiles(files, folder);

    // 4. Pestaña Python: ejecuta Python 3 real en el navegador (Pyodide WebAssembly) con entrada inline sin popups
    if (PYTHON_EXTENSIONS.has(ext)) {
      ensureOriginPreconnect("https://cdn.jsdelivr.net");
      hideWebNavigationControls();
      const renderNonce = String(generateBridgeNonce() || "");
      const compiledPyHtml = buildStandalonePythonPreview(activeFile, files, folder, {
        bridgeNonce: renderNonce
      });
      showRunnableIframe({
        headerTitle: "Vista previa de Python",
        badgeText: activeFile.path,
        compiledHtml: compiledPyHtml,
        siblingHtml: null,
        consoleTitle: "Consola Python",
        hasConsole: true,
        sandboxMode: "python",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 5. Pestaña Markdown (.md / README.md): documento formateado limpio (sandbox estricto sin scripts)
    if (MARKDOWN_EXTENSIONS.has(ext)) {
      hideWebNavigationControls();
      const compiledMdHtml = buildMarkdownPreview(activeFile, buildWorkspaceAssetMap(files), {
        strictOffline: getStrictOfflinePreviewMode()
      });
      showRunnableIframe({
        headerTitle: "Vista previa de Markdown",
        badgeText: activeFile.path,
        compiledHtml: compiledMdHtml,
        siblingHtml: null,
        hasConsole: false,
        sandboxMode: "markdown",
        bridgeNonce: ""
      });
      return;
    }

    // 6. Pestaña SQL (.sql): base de datos SQLite interactiva en WebAssembly
    if (SQL_EXTENSIONS.has(ext)) {
      ensureOriginPreconnect("https://cdn.jsdelivr.net");
      hideWebNavigationControls();
      if (titleEl) titleEl.textContent = "Vista previa de SQL (SQLite)";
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
        headerTitle: "Vista previa de SQL (SQLite)",
        badgeText: activeFile.path,
        compiledHtml: compiledSqlHtml,
        siblingHtml: null,
        consoleTitle: "Consola SQL",
        hasConsole: true,
        hasRepl: false,
        sandboxMode: "sql",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 7. TypeScript / TSX (.ts / .tsx): ejecución offline en navegador o compilador remoto
    if (TS_EXTENSIONS.has(ext)) {
      if (tsRunOverride === "compiler") {
        await showCRunnerView(activeFile, hydratedSameFolderFiles, seq, projectId);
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
          headerTitle: ext === "tsx" ? "Vista previa de TSX (Offline)" : "Vista previa de TypeScript (Offline)",
          badgeText: `${activeFile.path} (${bestHtml.shortName || bestHtml.path})`,
          compiledHtml,
          siblingHtml: bestHtml,
          modeLabel: "Usar compilador remoto (tsc)",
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
        bridgeNonce: renderNonce
      });
      showRunnableIframe({
        headerTitle: ext === "tsx" ? "Vista previa de TSX (Offline)" : "Vista previa de TypeScript (Offline)",
        badgeText: activeFile.path,
        compiledHtml: compiledTsHtml,
        siblingHtml: null,
        modeLabel: "Usar compilador remoto (tsc)",
        sandboxMode: "web",
        bridgeNonce: renderNonce
      });
      return;
    }

    // 8. Pestaña C / C++ / Rust / Go / Java / C#: Runner nativo sin iframe
    if (
      C_EXTENSIONS.has(ext) ||
      CPP_EXTENSIONS.has(ext) ||
      RUST_EXTENSIONS.has(ext) ||
      GO_EXTENSIONS.has(ext) ||
      JAVA_EXTENSIONS.has(ext) ||
      CSHARP_EXTENSIONS.has(ext)
    ) {
      await showCRunnerView(activeFile, hydratedSameFolderFiles, seq, projectId);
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
          headerTitle: "Vista previa de Imagen en HTML",
          badgeText: `${activeFile.path} (${bestHtml.shortName || bestHtml.path})`,
          compiledHtml,
          siblingHtml: bestHtml,
          modeLabel: "Ver imagen individual",
          sandboxMode: "web",
          bridgeNonce: renderNonce
        });
        return;
      }

      hideWebNavigationControls();
      if (isFileContentUnloaded(activeFile) && typeof ensureFileLoaded === "function") {
        await ensureFileLoaded(activeFile);
        if (isStale()) return;
      }
      const compiledImgHtml = buildStandaloneImagePreview(activeFile);
      showRunnableIframe({
        headerTitle: "Vista previa de Imagen",
        badgeText: activeFile.path,
        compiledHtml: compiledImgHtml,
        siblingHtml: bestHtml,
        modeLabel: bestHtml ? "Ver en HTML del proyecto" : "",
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
      headerTitle: "Vista previa",
      badgeText: activeFile.path,
      messageTitle: `La vista previa no está disponible para este archivo ${extLabel}`,
      messageDesc: "La vista previa en vivo ejecuta archivos .html, .js, .ts, .css (en conjunto con el proyecto web), imágenes (.png, .jpg, .webp, .svg…), scripts .py de Python, bases de datos .sql de SQLite, código C/C++, Java, C# y documentos .md."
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
        clearConsoleOutput();
        cachedKnownSecrets = null;
      }
      iframeLoadController?.abort();
      iframeLoadController = null;
      closeActiveChannelPort();
      controller?.abort();
    }
  };
}
