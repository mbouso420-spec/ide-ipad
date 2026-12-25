const SHELL_CACHE = "studio-ide-shell-v61";
const RUNTIME_CACHE = "studio-ide-runtime-v2";
const WASM_RUNTIME_CACHE = "studio-ide-wasm-v1";
const CORE_SHELL_URLS = new Set(["./", "./index.html", "./manifest.json", "./js/app.js"]);
const ACORN_CDN_URL = "https://esm.sh/acorn@8.14.0";

const IMPORTMAP_CDN_URLS = [
  "https://esm.sh/@codemirror/state@6.4.1",
  "https://esm.sh/@codemirror/view@6.26.3?deps=@codemirror/state@6.4.1",
  "https://esm.sh/@codemirror/language@6.10.1?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@codemirror/commands@6.5.0?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1",
  "https://esm.sh/@codemirror/search@6.5.6?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3",
  "https://esm.sh/@codemirror/autocomplete@6.15.0?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@lezer/common@1.2.1",
  "https://esm.sh/@codemirror/lang-cpp@6.0.2?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@codemirror/lang-html@6.4.8?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@codemirror/autocomplete@6.15.0,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@codemirror/lang-css@6.2.1?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@codemirror/autocomplete@6.15.0,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@codemirror/lang-javascript@6.2.2?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@codemirror/autocomplete@6.15.0,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@codemirror/lang-python@6.1.6?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@codemirror/autocomplete@6.15.0,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@codemirror/lang-markdown@6.2.5?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@codemirror/autocomplete@6.15.0,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@codemirror/lang-json@6.0.1?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@codemirror/lang-sql@6.6.2?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@codemirror/autocomplete@6.15.0,@lezer/common@1.2.1,@lezer/highlight@1.2.0",
  "https://esm.sh/@lezer/highlight@1.2.0?deps=@lezer/common@1.2.1"
];

const APP_SHELL_URLS = [
  "./",
  "./index.html",
  "./legal.html",
  "./llms.txt",
  "./manifest.json",
  "./assets/apple-touch-icon.png",
  "./assets/icon-512.png",
  "./assets/icon.svg",
  "./css/app.css",
  "./css/base.css",
  "./css/chat.css",
  "./css/device-frames.css",
  "./css/editor.css",
  "./css/layout.css",
  "./css/tokens.css",
  "./css/workspace.css",
  "./js/ai/chatController.js",
  "./js/ai/chatMessageView.js",
  "./js/ai/chatPromptContext.js",
  "./js/ai/chatSettingsPanel.js",
  "./js/ai/markdownRenderer.js",
  "./js/ai/mentionPopover.js",
  "./js/ai/projectContextGraph.js",
  "./js/ai/providers.js",
  "./js/ai/providers/credentialsStore.js",
  "./js/ai/providers/quotaTracker.js",
  "./js/app.js",
  "./js/editor/autocompleteCatalog.js",
  "./js/editor/codeFormatter.js",
  "./js/editor/editorManager.js",
  "./js/editor/errorMarkersController.js",
  "./js/editor/fallbackEditor.js",
  "./js/editor/languageConfig.js",
  "./js/editor/liveLinter.js",
  "./js/editor/minimap.js",
  "./js/editor/smartReplace.js",
  "./js/editor/splitEditorController.js",
  "./js/github/githubController.js",
  "./js/github/controller/githubSyncUi.js",
  "./js/github/githubHistoryPanel.js",
  "./js/github/githubLocalBackupPanel.js",
  "./js/github/githubMerge.js",
  "./js/github/githubService.js",
  "./js/github/service/githubGistService.js",
  "./js/github/service/githubSecurityAndAuth.js",
  "./js/i18n/i18n.js",
  "./js/i18n/locales/de.js",
  "./js/i18n/locales/en.js",
  "./js/i18n/locales/es.js",
  "./js/i18n/locales/fr.js",
  "./js/i18n/locales/it.js",
  "./js/i18n/locales/pt.js",
  "./js/net/networkErrors.js",
  "./js/preview/bundler/liveBindingsRewriter.js",
  "./js/preview/bundler/moduleAstScanner.js",
  "./js/preview/bundler/modulePathResolver.js",
  "./js/preview/bundler/virtualRuntime.js",
  "./js/preview/c/cCompilerClient.js",
  "./js/preview/c/cInputGuard.js",
  "./js/preview/clangWorker.js",
  "./js/preview/consoleErrorParser.js",
  "./js/preview/cRunner.js",
  "./js/preview/html/assetResolver.js",
  "./js/preview/html/consoleBridge.js",
  "./js/preview/html/entrypointResolver.js",
  "./js/preview/html/standalonePreviews.js",
  "./js/preview/htmlBundler.js",
  "./js/preview/jsTokenUtils.js",
  "./js/preview/loopGuard.js",
  "./js/preview/markdownPreview.js",
  "./js/preview/moduleBundler.js",
  "./js/preview/previewUtils.js",
  "./js/preview/pythonRunner.js",
  "./js/preview/sql/sqlQueryUtils.js",
  "./js/preview/sqlRunner.js",
  "./js/preview/ts/jsxExpander.js",
  "./js/preview/ts/tsTokenizer.js",
  "./js/preview/ts/typeStripper.js",
  "./js/preview/tsTranspiler.js",
  "./js/preview/wasiRunner.js",
  "./js/search/projectSearch.js",
  "./js/security/credentialGuard.js",
  "./js/security/keyVaultCrypto.js",
  "./js/storage/db/dbCore.js",
  "./js/storage/db/projectTemplates.js",
  "./js/storage/db/workspaceEntries.js",
  "./js/storage/db/workspaceGithubSync.js",
  "./js/storage/db/workspaceProjects.js",
  "./js/storage/emergencyBackup.js",
  "./js/storage/fileImport.js",
  "./js/storage/storageQuota.js",
  "./js/storage/workspaceDb.js",
  "./js/storage/zipExporter.js",
  "./js/ui/binaryPreview.js",
  "./js/ui/bottomDrawer.js",
  "./js/ui/confirmDialog.js",
  "./js/ui/diagnosticsPanel.js",
  "./js/ui/diffModal.js",
  "./js/ui/explorerController.js",
  "./js/ui/globalSearchModal.js",
  "./js/ui/icons.js",
  "./js/ui/keyboardRouter.js",
  "./js/ui/layout.js",
  "./js/ui/livePreviewModal.js",
  "./js/ui/preview/deviceFrameController.js",
  "./js/ui/preview/previewConsolePanel.js",
  "./js/ui/projectModal.js",
  "./js/ui/quickOpenModal.js",
  "./js/ui/settingsModal.js",
  "./js/ui/statusBarController.js",
  "./js/ui/symbolBar.js",
  "./js/ui/themeManager.js",
  "./js/ui/tooltipController.js",
  "./js/utils/dom.js",
  "./js/utils/encoding.js",
  "./js/utils/storage.js",
  "./js/workspace/aiApplyBridge.js",
  "./js/workspace/autosaveManager.js",
  "./js/workspace/broadcastSync.js",
  "./js/workspace/commandPaletteRegistry.js",
  "./js/workspace/explorerActions.js",
  "./js/workspace/githubBlobCache.js",
  "./js/workspace/githubLazySync.js",
  "./js/workspace/projectLifecycle.js",
  "./js/workspace/pwaBootstrap.js",
  "./js/workspace/tabManager.js"
];

const CACHEABLE_CDN_HOSTS = new Set([
  "esm.sh",
  "cdn.jsdelivr.net"
]);

const CDN_WARM_CONCURRENCY = 5;
const APP_SHELL_FETCH_TIMEOUT_MS = 3500;
const RUNTIME_CACHE_MAX_ENTRIES = 180;
const RUNTIME_CACHE_MAX_BYTES = 45 * 1024 * 1024;
const WASM_CACHE_MAX_ENTRIES = 60;
const WASM_CACHE_MAX_BYTES = 250 * 1024 * 1024;
const WASM_FETCH_TIMEOUT_MS = 180000;
const LRU_COLD_MATCH_BATCH_SIZE = 6;
const LRU_COLD_MATCH_MAX_PER_PRUNE = 48;
const DEFAULT_HEAVY_ASSET_ESTIMATE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MEDIUM_ASSET_ESTIMATE_BYTES = 2 * 1024 * 1024;
const DEFAULT_SMALL_ASSET_ESTIMATE_BYTES = 64 * 1024;
const RUNTIME_PRUNE_MIN_INTERVAL_MS = 15000;
const RUNTIME_PRUNE_PUT_THRESHOLD = 5;

const pinnedRuntimeUrls = new Set([ACORN_CDN_URL, ...IMPORTMAP_CDN_URLS]);

function createCacheLruState({ maxEntries, maxBytes, protectPinned }) {
  return {
    tick: 0,
    generation: 0,
    order: new Map(),
    entryBytes: new Map(),
    pruneInFlight: null,
    lastPruneAt: 0,
    putsSincePrune: 0,
    maxEntries,
    maxBytes,
    protectPinned
  };
}

const runtimeLruState = createCacheLruState({
  maxEntries: RUNTIME_CACHE_MAX_ENTRIES,
  maxBytes: RUNTIME_CACHE_MAX_BYTES,
  protectPinned: true
});
const wasmLruState = createCacheLruState({
  maxEntries: WASM_CACHE_MAX_ENTRIES,
  maxBytes: WASM_CACHE_MAX_BYTES,
  protectPinned: false
});

let warmCoreCdnStarted = false;
let warmCoreCdnTimer = null;

function isPinnedRuntimeUrl(url) {
  return Boolean(url && pinnedRuntimeUrls.has(url));
}

function isCacheableCdnUrl(parsedUrl) {
  return Boolean(
    parsedUrl &&
      parsedUrl.protocol === "https:" &&
      CACHEABLE_CDN_HOSTS.has(parsedUrl.hostname)
  );
}

function isWasmRuntimeUrl(parsedUrl) {
  if (!parsedUrl || !isCacheableCdnUrl(parsedUrl)) {
    return false;
  }
  const pathname = String(parsedUrl.pathname || "");
  if (/\/npm\/@yowasp\//i.test(pathname)) {
    return true;
  }
  if (/\/pyodide\//i.test(pathname)) {
    return true;
  }
  if (/\/npm\/sql\.js(?:@|\/)/i.test(pathname)) {
    return true;
  }
  if (/\.(?:wasm|tar|data|whl)(?:$|\?)/i.test(pathname)) {
    return true;
  }
  if (parsedUrl.hostname === "cdn.jsdelivr.net" && /\.(?:zip|bin|so)(?:$|\?)/i.test(pathname)) {
    return true;
  }
  return false;
}

function isWasmContentType(response) {
  const ctype =
    response && response.headers && typeof response.headers.get === "function"
      ? String(response.headers.get("content-type") || "").toLowerCase()
      : "";
  return ctype.includes("application/wasm");
}

function isImmutableVersionedCdnUrl(parsedUrl) {
  if (!isCacheableCdnUrl(parsedUrl)) {
    return false;
  }
  if (parsedUrl.hostname === "esm.sh") {
    return /@\d+\.\d+\.\d+(?:[-+][^/?#]+)?(?:\/|$)/.test(parsedUrl.pathname);
  }
  if (parsedUrl.hostname === "cdn.jsdelivr.net") {
    return (
      /\/pyodide\/v\d+\.\d+\.\d+\//.test(parsedUrl.pathname) ||
      /@\d+\.\d+\.\d+(?:[-+][^/?#]+)?(?:\/|$)/.test(parsedUrl.pathname)
    );
  }
  return false;
}

function createConcurrencyLimiter(maxConcurrent = CDN_WARM_CONCURRENCY) {
  let activeCount = 0;
  const queue = [];
  const pump = () => {
    if (activeCount >= maxConcurrent || queue.length === 0) {
      return;
    }
    activeCount += 1;
    const { task, resolve, reject } = queue.shift();
    Promise.resolve()
      .then(task)
      .then(resolve, reject)
      .finally(() => {
        activeCount -= 1;
        pump();
      });
  };
  return (task) =>
    new Promise((resolve, reject) => {
      queue.push({ task, resolve, reject });
      pump();
    });
}

function isEssentialShellUrl(url) {
  return CORE_SHELL_URLS.has(url) || url.endsWith(".css") || url.endsWith(".js");
}

function isCacheableResponse(response) {
  return Boolean(response && response.ok && response.type !== "opaque");
}

function normalizeCacheKeyUrl(key) {
  if (typeof key === "string") {
    return key;
  }
  if (key && typeof key.url === "string") {
    return key.url;
  }
  return "";
}

function estimateResponseBytes(url, response) {
  const rawLength =
    response && response.headers && typeof response.headers.get === "function"
      ? response.headers.get("content-length")
      : null;
  if (rawLength !== null && rawLength !== undefined && rawLength !== "") {
    const parsedLength = Number(rawLength);
    if (Number.isFinite(parsedLength) && parsedLength >= 0) {
      return parsedLength;
    }
  }
  if (/\.(?:wasm|tar|data)(?:$|\?)/i.test(url)) {
    return DEFAULT_HEAVY_ASSET_ESTIMATE_BYTES;
  }
  if (/\.(?:zip|whl|bin|so|br|gz)(?:$|\?)/i.test(url)) {
    return DEFAULT_MEDIUM_ASSET_ESTIMATE_BYTES;
  }
  return DEFAULT_SMALL_ASSET_ESTIMATE_BYTES;
}

function touchCacheLru(state, key, response = null) {
  const url = normalizeCacheKeyUrl(key);
  if (!url) {
    return;
  }
  state.tick += 1;
  state.order.delete(url);
  state.order.set(url, state.tick);
  if (response) {
    state.entryBytes.set(url, estimateResponseBytes(url, response));
  }
  const maxTracked = Math.max(20, state.maxEntries * 2);
  if (state.order.size > maxTracked) {
    const oldestKey = state.order.keys().next().value;
    if (oldestKey) {
      state.order.delete(oldestKey);
      state.entryBytes.delete(oldestKey);
    }
  }
}

function touchRuntimeLru(key, response = null) {
  touchCacheLru(runtimeLruState, key, response);
}

function touchWasmLru(key, response = null) {
  touchCacheLru(wasmLruState, key, response);
}

async function resolveMissingEntryBytesBatch(cache, pendingItems, state, expectedGen) {
  for (let start = 0; start < pendingItems.length; start += LRU_COLD_MATCH_BATCH_SIZE) {
    if (state.generation !== expectedGen) {
      return false;
    }
    const batch = pendingItems.slice(start, start + LRU_COLD_MATCH_BATCH_SIZE);
    await Promise.all(
      batch.map(async (item) => {
        const matched = await cache.match(item.req).catch(() => undefined);
        if (state.generation !== expectedGen) {
          return;
        }
        const bytes = estimateResponseBytes(item.url, matched);
        item.bytes = bytes;
        if (item.url && matched) {
          state.entryBytes.set(item.url, bytes);
        }
      })
    );
  }
  return state.generation === expectedGen;
}

async function pruneCacheBucket(
  cache,
  state,
  {
    maxEntries = state.maxEntries,
    maxBytes = state.maxBytes,
    protectPinned = state.protectPinned
  } = {}
) {
  if (!cache || typeof cache.keys !== "function" || typeof cache.delete !== "function") {
    return;
  }
  if (state.pruneInFlight) {
    return state.pruneInFlight;
  }
  const startGen = state.generation;
  state.pruneInFlight = (async () => {
    state.lastPruneAt = Date.now();
    state.putsSincePrune = 0;
    const requests = await cache.keys().catch(() => []);
    if (state.generation !== startGen) {
      return;
    }
    if (!Array.isArray(requests) || requests.length === 0) {
      state.order.clear();
      state.entryBytes.clear();
      return;
    }

    const presentUrls = new Set();
    const entries = [];
    const pendingColdMatch = [];

    for (let i = 0; i < requests.length; i += 1) {
      const req = requests[i];
      const url = normalizeCacheKeyUrl(req);
      if (url) {
        presentUrls.add(url);
      }
      const knownBytes = state.entryBytes.get(url);
      const lruScore = state.order.has(url)
        ? requests.length + state.order.get(url)
        : i;
      const entry = {
        req,
        url,
        bytes: knownBytes !== undefined ? knownBytes : estimateResponseBytes(url, null),
        lruScore,
        pinned: protectPinned ? isPinnedRuntimeUrl(url) : false
      };
      entries.push(entry);
      if (
        knownBytes === undefined &&
        typeof cache.match === "function" &&
        pendingColdMatch.length < LRU_COLD_MATCH_MAX_PER_PRUNE
      ) {
        pendingColdMatch.push(entry);
      }
    }

    if (pendingColdMatch.length > 0) {
      const stillValid = await resolveMissingEntryBytesBatch(cache, pendingColdMatch, state, startGen);
      if (!stillValid) {
        return;
      }
    }
    if (state.generation !== startGen) {
      return;
    }

    // Limpiar metadatos huérfanos en memoria cuando iPadOS o una poda externa borró entradas.
    for (const trackedUrl of state.order.keys()) {
      if (!presentUrls.has(trackedUrl)) {
        state.order.delete(trackedUrl);
      }
    }
    for (const trackedUrl of state.entryBytes.keys()) {
      if (!presentUrls.has(trackedUrl)) {
        state.entryBytes.delete(trackedUrl);
      }
    }

    let totalBytes = 0;
    for (const entry of entries) {
      totalBytes += entry.bytes;
    }

    if (entries.length <= maxEntries && totalBytes <= maxBytes) {
      return;
    }

    entries.sort((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? 1 : -1;
      }
      return a.lruScore - b.lruScore;
    });

    let remainingEntries = entries.length;
    for (const entry of entries) {
      if (state.generation !== startGen) {
        return;
      }
      if (remainingEntries <= maxEntries && totalBytes <= maxBytes) {
        break;
      }
      if (entry.pinned) {
        continue;
      }
      const deleted = await cache.delete(entry.req).catch(() => false);
      if (state.generation !== startGen) {
        return;
      }
      if (deleted !== false) {
        remainingEntries -= 1;
        totalBytes = Math.max(0, totalBytes - entry.bytes);
        if (entry.url) {
          state.order.delete(entry.url);
          state.entryBytes.delete(entry.url);
        }
      }
    }
  })().finally(() => {
    state.pruneInFlight = null;
  });
  return state.pruneInFlight;
}

async function pruneRuntimeCache(
  cache,
  { maxEntries = RUNTIME_CACHE_MAX_ENTRIES, maxBytes = RUNTIME_CACHE_MAX_BYTES } = {}
) {
  return pruneCacheBucket(cache, runtimeLruState, {
    maxEntries,
    maxBytes,
    protectPinned: true
  });
}

function scheduleThrottledCachePrune(cache, state, { maxEntries, maxBytes, protectPinned }) {
  state.putsSincePrune += 1;
  const now = Date.now();
  if (
    state.putsSincePrune < RUNTIME_PRUNE_PUT_THRESHOLD &&
    now - state.lastPruneAt < RUNTIME_PRUNE_MIN_INTERVAL_MS
  ) {
    return Promise.resolve();
  }
  return pruneCacheBucket(cache, state, { maxEntries, maxBytes, protectPinned }).catch(() => undefined);
}

function scheduleThrottledRuntimePrune(cache) {
  return scheduleThrottledCachePrune(cache, runtimeLruState, {
    maxEntries: RUNTIME_CACHE_MAX_ENTRIES,
    maxBytes: RUNTIME_CACHE_MAX_BYTES,
    protectPinned: true
  });
}

function scheduleThrottledWasmPrune(cache) {
  return scheduleThrottledCachePrune(cache, wasmLruState, {
    maxEntries: WASM_CACHE_MAX_ENTRIES,
    maxBytes: WASM_CACHE_MAX_BYTES,
    protectPinned: false
  });
}

function safeCachePut(cache, key, response) {
  if (!isCacheableResponse(response)) {
    return Promise.resolve();
  }
  try {
    return Promise.resolve(cache.put(key, response.clone())).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

async function fetchWithTimeout(request, timeoutMs = 12000, fetchInit = undefined) {
  const AbortCtrl =
    typeof self !== "undefined" && typeof self.AbortController === "function"
      ? self.AbortController
      : null;
  if (!AbortCtrl) {
    return fetchInit ? fetch(request, fetchInit) : fetch(request);
  }
  const controller = new AbortCtrl();
  const externalSignal = fetchInit?.signal || (request && typeof request === "object" ? request.signal : null);
  let onExternalAbort = null;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else if (typeof externalSignal.addEventListener === "function") {
      onExternalAbort = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const init = fetchInit ? { ...fetchInit, signal: controller.signal } : { signal: controller.signal };
    return await fetch(request, init);
  } finally {
    if (typeof clearTimeout === "function") {
      clearTimeout(timer);
    }
    if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === "function") {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

function hasSafeRedirectOrigin(response, originalUrl) {
  if (!response || !response.url || response.url === originalUrl) {
    return true;
  }
  try {
    return isCacheableCdnUrl(new URL(response.url));
  } catch {
    return false;
  }
}

function isSafeSameOriginNavigateShellResponse(response, requestUrl) {
  if (!isCacheableResponse(response)) return false;
  if (response.type === "opaqueredirect" || response.type === "error") return false;
  let effectiveUrl = requestUrl;
  if (response.url) {
    try {
      const parsedFinal = new URL(response.url, self.location.href);
      if (parsedFinal.origin !== self.location.origin) {
        return false;
      }
      effectiveUrl = parsedFinal;
    } catch {
      return false;
    }
  }
  const pathname = effectiveUrl?.pathname || "";
  const isAllowedShellPath =
    pathname === "/" ||
    pathname.endsWith("/") ||
    pathname.endsWith("/index.html") ||
    pathname.endsWith("/legal.html");
  if (!isAllowedShellPath) return false;
  const contentType =
    response.headers && typeof response.headers.get === "function"
      ? String(response.headers.get("content-type") || "").toLowerCase()
      : "";
  if (contentType && !contentType.includes("text/html")) {
    return false;
  }
  return true;
}

async function precacheShellUrl(cache, url, limitFetch = (fn) => fn()) {
  let lastError = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, attempt === 1 ? 180 : 450));
    }
    try {
      const res = await limitFetch(() =>
        fetchWithTimeout(new Request(url, { cache: "reload" }), 12000)
      );
      if (isCacheableResponse(res)) {
        await safeCachePut(cache, url, res);
        return;
      }
      lastError = new Error(`HTTP ${res ? res.status : "sin respuesta"}`);
    } catch (err) {
      lastError = err;
    }
  }

  const existing = await cache.match(url, { ignoreSearch: true }).catch(() => undefined);
  if (existing) {
    console.warn("PWA prefetch fallback a caché existente:", url, lastError);
    return;
  }

  if (isEssentialShellUrl(url)) {
    throw new Error(`No se pudo precachear recurso crítico: ${url}`, { cause: lastError });
  }
  console.warn("PWA prefetch skip:", url, lastError);
}

async function warmExternalScriptUrl(cache, targetUrl, state, depth = 0, limitFetch = (fn) => fn(), pinEntry = false) {
  if (!targetUrl || state.visited.has(targetUrl) || state.visited.size >= 160 || depth > 2) {
    return;
  }
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return;
  }
  if (!isCacheableCdnUrl(parsed)) {
    return;
  }
  state.visited.add(targetUrl);
  if (pinEntry) {
    pinnedRuntimeUrls.add(targetUrl);
  }

  const cached = await cache.match(targetUrl).catch(() => undefined);
  if (cached) {
    touchRuntimeLru(targetUrl, cached);
    return;
  }

  let res = null;
  let cloneForText = null;
  let baseForRel = targetUrl;

  try {
    res = await limitFetch(() => fetchWithTimeout(new Request(targetUrl, { mode: "cors" }), 12000));
  } catch {
    return;
  }
  if (!isCacheableResponse(res) || !hasSafeRedirectOrigin(res, targetUrl)) {
    return;
  }

  let cloneForFinal = null;
  try {
    cloneForFinal = res.url && res.url !== targetUrl ? res.clone() : null;
    cloneForText = res.clone();
  } catch {
    return;
  }

  await safeCachePut(cache, targetUrl, res);
  touchRuntimeLru(targetUrl, res);
  if (cloneForFinal) {
    state.visited.add(res.url);
    if (pinEntry) {
      pinnedRuntimeUrls.add(res.url);
    }
    baseForRel = res.url;
    await safeCachePut(cache, res.url, cloneForFinal);
    touchRuntimeLru(res.url, cloneForFinal);
  }

  if (parsed.hostname !== "esm.sh" || depth >= 2) {
    return;
  }
  const ctype = (res.headers && typeof res.headers.get === "function" ? res.headers.get("content-type") || "" : "").toLowerCase();
  if (!ctype.includes("javascript") && !ctype.includes("ecmascript") && !targetUrl.endsWith(".js") && !targetUrl.endsWith(".mjs")) {
    return;
  }

  let bodyText = "";
  try {
    bodyText = await cloneForText.text();
  } catch {
    return;
  }

  const specifiers = new Set();
  const reStatic = /(?:from|import)\s*["']([^"']+)["']/g;
  const reDynamic = /import\s*\(\s*["']([^"']+)["']\s*\)/g;
  let m;
  while ((m = reStatic.exec(bodyText)) !== null) specifiers.add(m[1]);
  while ((m = reDynamic.exec(bodyText)) !== null) specifiers.add(m[1]);

  const childTasks = [];
  for (const spec of specifiers) {
    if (state.visited.size >= 160) break;
    if (spec.startsWith("/") || spec.startsWith("./") || spec.startsWith("../") || spec.startsWith("https://")) {
      try {
        const resolved = new URL(spec, baseForRel).href;
        childTasks.push(warmExternalScriptUrl(cache, resolved, state, depth + 1, limitFetch, pinEntry));
      } catch {
        // Ignorar especificador malformado
      }
    }
  }
  await Promise.all(childTasks.map((p) => p.catch(() => undefined)));
}

async function warmCoreCdnBundles() {
  const cache = await caches.open(RUNTIME_CACHE).catch(() => null);
  if (!cache) return;
  const state = { visited: new Set() };
  const limitFetch = createConcurrencyLimiter(CDN_WARM_CONCURRENCY);
  const warmTasks = [
    warmExternalScriptUrl(cache, ACORN_CDN_URL, state, 0, limitFetch, true),
    ...IMPORTMAP_CDN_URLS.map((cdnUrl) => warmExternalScriptUrl(cache, cdnUrl, state, 0, limitFetch, true))
  ];
  await Promise.all(warmTasks.map((p) => p.catch(() => undefined)));
  await pruneRuntimeCache(cache).catch(() => undefined);
}

function scheduleDeferredWarmCoreCdnBundles() {
  if (warmCoreCdnStarted || warmCoreCdnTimer !== null) {
    return;
  }
  warmCoreCdnStarted = true;
  if (typeof setTimeout === "function") {
    warmCoreCdnTimer = setTimeout(() => {
      warmCoreCdnTimer = null;
      warmCoreCdnBundles().catch(() => undefined);
    }, 0);
    if (warmCoreCdnTimer && typeof warmCoreCdnTimer.unref === "function") {
      warmCoreCdnTimer.unref();
    }
  } else {
    Promise.resolve()
      .then(() => warmCoreCdnBundles())
      .catch(() => undefined);
  }
}

function isSameOriginMessageEvent(event, { allowMissingSource = false } = {}) {
  const selfOrigin = self?.location?.origin || "";
  if (!selfOrigin) {
    return false;
  }
  if (typeof event?.origin === "string" && event.origin !== "") {
    if (event.origin !== selfOrigin) {
      return false;
    }
  }
  const source = event?.source;
  if (!source) {
    return allowMissingSource;
  }
  if (typeof source.url === "string" && source.url !== "") {
    try {
      return new URL(source.url, self.location.href || selfOrigin).origin === selfOrigin;
    } catch {
      return false;
    }
  }
  return typeof event?.origin === "string" && event.origin === selfOrigin;
}

function postMessageReply(event, payload) {
  const port = event?.ports?.[0];
  if (port && typeof port.postMessage === "function") {
    try {
      port.postMessage(payload);
    } catch {
      // Puerto cerrado antes de responder
    }
  }
}

async function hasCacheBucket(cacheName) {
  if (typeof caches.has === "function") {
    return caches.has(cacheName).catch(() => false);
  }
  if (typeof caches.keys === "function") {
    const keys = await caches.keys().catch(() => []);
    return Array.isArray(keys) && keys.includes(cacheName);
  }
  return false;
}

async function computeWasmCacheStats() {
  const startGen = wasmLruState.generation;
  const exists = await hasCacheBucket(WASM_RUNTIME_CACHE);
  if (!exists) {
    return { ok: true, cacheName: WASM_RUNTIME_CACHE, entries: 0, totalBytes: 0 };
  }
  const cache = await caches.open(WASM_RUNTIME_CACHE).catch(() => null);
  if (!cache || typeof cache.keys !== "function") {
    return { ok: true, cacheName: WASM_RUNTIME_CACHE, entries: 0, totalBytes: 0 };
  }
  const requests = await cache.keys().catch(() => []);
  if (!Array.isArray(requests) || requests.length === 0) {
    return { ok: true, cacheName: WASM_RUNTIME_CACHE, entries: 0, totalBytes: 0 };
  }
  let totalBytes = 0;
  for (let start = 0; start < requests.length; start += LRU_COLD_MATCH_BATCH_SIZE) {
    const batch = requests.slice(start, start + LRU_COLD_MATCH_BATCH_SIZE);
    const sizes = await Promise.all(
      batch.map(async (req) => {
        const url = normalizeCacheKeyUrl(req);
        const cachedSize = wasmLruState.entryBytes.get(url);
        if (cachedSize !== undefined) {
          return cachedSize;
        }
        const matched =
          typeof cache.match === "function"
            ? await cache.match(req).catch(() => undefined)
            : undefined;
        const size = estimateResponseBytes(url, matched);
        if (url && matched && wasmLruState.generation === startGen) {
          wasmLruState.entryBytes.set(url, size);
        }
        return size;
      })
    );
    for (const s of sizes) {
      totalBytes += s;
    }
  }
  return {
    ok: true,
    cacheName: WASM_RUNTIME_CACHE,
    entries: requests.length,
    totalBytes
  };
}

async function clearWasmCacheBucket() {
  wasmLruState.generation += 1;
  const inFlight = wasmLruState.pruneInFlight;
  if (inFlight) {
    await inFlight.catch(() => undefined);
  }
  await caches.delete(WASM_RUNTIME_CACHE);
  wasmLruState.order.clear();
  wasmLruState.entryBytes.clear();
  wasmLruState.putsSincePrune = 0;
  wasmLruState.lastPruneAt = 0;
  return { ok: true };
}

self.addEventListener("install", (event) => {
  const limitShellFetch = createConcurrencyLimiter(8);
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => Promise.all(APP_SHELL_URLS.map((url) => precacheShellUrl(cache, url, limitShellFetch))))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      const staleKeys = keys.filter(
        (k) => k !== SHELL_CACHE && k !== RUNTIME_CACHE && k !== WASM_RUNTIME_CACHE
      );
      await Promise.all(staleKeys.map((k) => caches.delete(k)));
      await self.clients.claim();
      // Precalentar bundles CDN de forma diferida para no bloquear eventos fetch post-update.
      scheduleDeferredWarmCoreCdnBundles();
    })()
  );
});

self.addEventListener("message", (event) => {
  const msgType = event?.data?.type;
  if (msgType === "SKIP_WAITING") {
    if (!isSameOriginMessageEvent(event, { allowMissingSource: true })) {
      return;
    }
    self.skipWaiting();
    return;
  }
  if (msgType === "GET_WASM_CACHE_STATS") {
    if (!isSameOriginMessageEvent(event, { allowMissingSource: false })) {
      return;
    }
    const task = computeWasmCacheStats()
      .then((stats) => postMessageReply(event, stats))
      .catch((err) =>
        postMessageReply(event, {
          ok: false,
          error: err?.message || "No se pudo consultar la caché WASM."
        })
      );
    if (typeof event.waitUntil === "function") {
      event.waitUntil(task);
    }
    return;
  }
  if (msgType === "CLEAR_WASM_CACHE") {
    if (!isSameOriginMessageEvent(event, { allowMissingSource: false })) {
      return;
    }
    const task = clearWasmCacheBucket()
      .then((res) => postMessageReply(event, res))
      .catch((err) =>
        postMessageReply(event, {
          ok: false,
          error: err?.message || "No se pudo limpiar la caché WASM."
        })
      );
    if (typeof event.waitUntil === "function") {
      event.waitUntil(task);
    }
  }
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") {
    return;
  }
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") {
    return;
  }

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Cachear módulos ESM (CodeMirror 6, Acorn) en RUNTIME_CACHE y runtimes WASM pesados en WASM_RUNTIME_CACHE
  if (isCacheableCdnUrl(url)) {
    const isImmutable = isImmutableVersionedCdnUrl(url);
    const isWasmReq = isWasmRuntimeUrl(url);
    const isHeavyAsset =
      isWasmReq ||
      /\.(?:wasm|tar|data|zip|whl|bin)(?:$|\?)/i.test(url.pathname) ||
      url.hostname === "cdn.jsdelivr.net";
    const cdnTimeoutMs = isWasmReq ? WASM_FETCH_TIMEOUT_MS : isHeavyAsset ? 60000 : 15000;
    const initialCacheName = isWasmReq ? WASM_RUNTIME_CACHE : RUNTIME_CACHE;

    event.respondWith(
      caches.open(initialCacheName).then(async (cache) => {
        let cached = await cache.match(request);
        let effectiveCache = cache;
        let isWasmBucket = isWasmReq;
        if (!cached && !isWasmReq) {
          const hasWasmBucket = await hasCacheBucket(WASM_RUNTIME_CACHE);
          if (hasWasmBucket) {
            const wasmCache = await caches.open(WASM_RUNTIME_CACHE).catch(() => null);
            const wasmCached = wasmCache ? await wasmCache.match(request).catch(() => undefined) : undefined;
            if (wasmCached) {
              cached = wasmCached;
              effectiveCache = wasmCache;
              isWasmBucket = true;
            }
          }
        }
        const touchHit = (res) => (isWasmBucket ? touchWasmLru(request, res) : touchRuntimeLru(request, res));
        if (isImmutable && cached) {
          touchHit(cached);
          return cached;
        }

        const fetchCdnWithRetry = async () => {
          let lastErr = null;
          const attempts = cached ? 1 : 2;
          for (let i = 0; i < attempts; i += 1) {
            try {
              const res = await fetchWithTimeout(request, cdnTimeoutMs);
              if (res && res.status >= 500 && i + 1 < attempts) {
                continue;
              }
              return res;
            } catch (err) {
              lastErr = err;
            }
          }
          throw lastErr || new Error("Fallo de red CDN");
        };

        const networkPromise = fetchCdnWithRetry()
          .then(async (response) => {
            if (response && !hasSafeRedirectOrigin(response, request.url)) {
              return (
                cached ||
                new Response("Redirección CDN bloqueada por origen no confiable.", {
                  status: 502,
                  statusText: "Bad Gateway",
                  headers: { "Content-Type": "text/plain; charset=utf-8" }
                })
              );
            }
            if (isCacheableResponse(response) && hasSafeRedirectOrigin(response, request.url)) {
              let putCache = effectiveCache;
              let putIsWasm = isWasmBucket;
              if (!putIsWasm && isWasmContentType(response)) {
                const wasmCache = await caches.open(WASM_RUNTIME_CACHE).catch(() => null);
                if (wasmCache) {
                  putCache = wasmCache;
                  putIsWasm = true;
                }
              }
              await safeCachePut(putCache, request, response);
              if (putIsWasm) {
                touchWasmLru(request, response);
              } else {
                touchRuntimeLru(request, response);
              }
              const pruneTask = putIsWasm
                ? scheduleThrottledWasmPrune(putCache)
                : scheduleThrottledRuntimePrune(putCache);
              if (typeof event.waitUntil === "function") {
                event.waitUntil(pruneTask);
              } else {
                await pruneTask;
              }
              return response;
            }
            if (cached && response && response.status >= 500) {
              return cached;
            }
            return response;
          })
          .catch(
            () =>
              cached ||
              new Response("Recurso CDN no disponible sin conexión.", {
                status: 503,
                statusText: "Service Unavailable",
                headers: { "Content-Type": "text/plain; charset=utf-8" }
              })
          );

        if (cached) {
          touchHit(cached);
          if (typeof event.waitUntil === "function") {
            event.waitUntil(networkPromise.catch(() => undefined));
          }
          return cached;
        }
        return networkPromise;
      })
    );
    return;
  }

  // Estrategia Network-First con timeout acotado para el App Shell propio: siempre trae los últimos cambios
  // con internet y cae automáticamente a la caché local si el iPad está sin conexión o en red lenta.
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const isLegalPage = url.pathname.endsWith("/legal.html");
        const matchCachedShell = async () =>
          isLegalPage
            ? (await cache.match("./legal.html", { ignoreSearch: true })) ||
              (await cache.match(request, { ignoreSearch: true }))
            : (await cache.match(request, { ignoreSearch: true })) ||
              (url.pathname.endsWith("/")
                ? (await cache.match("./index.html", { ignoreSearch: true })) ||
                  (await cache.match("./", { ignoreSearch: true }))
                : undefined);

        const matchNavigateFallback = async () =>
          isLegalPage
            ? cache.match("./legal.html", { ignoreSearch: true })
            : (await cache.match("./index.html", { ignoreSearch: true })) ||
              (await cache.match("./", { ignoreSearch: true }));

        try {
          const isNavigate = request.mode === "navigate";
          const fresh = isNavigate
            ? await fetchWithTimeout(request.url, APP_SHELL_FETCH_TIMEOUT_MS, {
                cache: "no-cache",
                credentials: "same-origin",
                redirect: "follow"
              })
            : await fetchWithTimeout(request, APP_SHELL_FETCH_TIMEOUT_MS, { cache: "no-cache" });
          if (isCacheableResponse(fresh)) {
            if (isNavigate) {
              if (isSafeSameOriginNavigateShellResponse(fresh, url)) {
                let finalPathname = url.pathname || "";
                if (fresh.url) {
                  try {
                    finalPathname = new URL(fresh.url, self.location.href).pathname;
                  } catch {
                    // Conservar pathname original validado
                  }
                }
                if (finalPathname.endsWith("/legal.html")) {
                  await safeCachePut(cache, "./legal.html", fresh);
                } else {
                  await Promise.all([
                    safeCachePut(cache, "./", fresh),
                    safeCachePut(cache, "./index.html", fresh)
                  ]);
                }
              }
            } else {
              await safeCachePut(cache, request, fresh);
            }
            return fresh;
          }
          if (fresh && fresh.status >= 500) {
            const cachedFallback = await matchCachedShell();
            if (cachedFallback) {
              return cachedFallback;
            }
            if (isNavigate) {
              const navFallback = await matchNavigateFallback();
              if (navFallback) {
                return navFallback;
              }
            }
          }
          return fresh;
        } catch {
          const cached = await matchCachedShell();
          if (cached) {
            return cached;
          }
          if (request.mode === "navigate") {
            const shellFallback = await matchNavigateFallback();
            if (shellFallback) {
              return shellFallback;
            }
          }
          return new Response("Sin conexión y recurso no disponible en caché.", {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "text/plain; charset=utf-8" }
          });
        }
      })
    );
  }
});
