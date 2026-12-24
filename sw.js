const SHELL_CACHE = "studio-ide-shell-v60";
const RUNTIME_CACHE = "studio-ide-runtime-v2";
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
  "cdn.jsdelivr.net",
  "fonts.googleapis.com",
  "fonts.gstatic.com"
]);

const CDN_WARM_CONCURRENCY = 5;
const APP_SHELL_FETCH_TIMEOUT_MS = 3500;
const RUNTIME_CACHE_MAX_ENTRIES = 180;
const RUNTIME_CACHE_MAX_BYTES = 45 * 1024 * 1024;
const DEFAULT_HEAVY_ASSET_ESTIMATE_BYTES = 4 * 1024 * 1024;
const DEFAULT_MEDIUM_ASSET_ESTIMATE_BYTES = 2 * 1024 * 1024;
const DEFAULT_SMALL_ASSET_ESTIMATE_BYTES = 64 * 1024;
const RUNTIME_PRUNE_MIN_INTERVAL_MS = 15000;
const RUNTIME_PRUNE_PUT_THRESHOLD = 5;

const pinnedRuntimeUrls = new Set([ACORN_CDN_URL, ...IMPORTMAP_CDN_URLS]);

let runtimeLruTick = 0;
const runtimeLruOrder = new Map();
const runtimeEntryBytes = new Map();
let runtimePruneInFlight = null;
let lastRuntimePruneAt = 0;
let runtimePutsSincePrune = 0;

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

function isImmutableVersionedCdnUrl(parsedUrl) {
  if (!isCacheableCdnUrl(parsedUrl)) {
    return false;
  }
  if (parsedUrl.hostname === "fonts.gstatic.com") {
    return true;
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

function touchRuntimeLru(key, response = null) {
  const url = normalizeCacheKeyUrl(key);
  if (!url) {
    return;
  }
  runtimeLruTick += 1;
  runtimeLruOrder.delete(url);
  runtimeLruOrder.set(url, runtimeLruTick);
  if (response) {
    runtimeEntryBytes.set(url, estimateResponseBytes(url, response));
  }
  if (runtimeLruOrder.size > RUNTIME_CACHE_MAX_ENTRIES * 2) {
    const oldestKey = runtimeLruOrder.keys().next().value;
    if (oldestKey) {
      runtimeLruOrder.delete(oldestKey);
      runtimeEntryBytes.delete(oldestKey);
    }
  }
}

async function pruneRuntimeCache(
  cache,
  { maxEntries = RUNTIME_CACHE_MAX_ENTRIES, maxBytes = RUNTIME_CACHE_MAX_BYTES } = {}
) {
  if (!cache || typeof cache.keys !== "function" || typeof cache.delete !== "function") {
    return;
  }
  if (runtimePruneInFlight) {
    return runtimePruneInFlight;
  }
  runtimePruneInFlight = (async () => {
    lastRuntimePruneAt = Date.now();
    runtimePutsSincePrune = 0;
    const requests = await cache.keys().catch(() => []);
    if (!Array.isArray(requests) || requests.length === 0) {
      return;
    }

    const entries = [];
    let totalBytes = 0;

    for (let i = 0; i < requests.length; i += 1) {
      const req = requests[i];
      const url = normalizeCacheKeyUrl(req);
      let bytes = runtimeEntryBytes.get(url);
      if (bytes === undefined) {
        const matched =
          typeof cache.match === "function"
            ? await cache.match(req).catch(() => undefined)
            : undefined;
        bytes = estimateResponseBytes(url, matched);
        if (url) {
          runtimeEntryBytes.set(url, bytes);
        }
      }
      totalBytes += bytes;
      const lruScore = runtimeLruOrder.has(url)
        ? requests.length + runtimeLruOrder.get(url)
        : i;
      entries.push({ req, url, bytes, lruScore, pinned: isPinnedRuntimeUrl(url) });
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
      if (remainingEntries <= maxEntries && totalBytes <= maxBytes) {
        break;
      }
      if (entry.pinned) {
        continue;
      }
      const deleted = await cache.delete(entry.req).catch(() => false);
      if (deleted !== false) {
        remainingEntries -= 1;
        totalBytes = Math.max(0, totalBytes - entry.bytes);
        if (entry.url) {
          runtimeLruOrder.delete(entry.url);
          runtimeEntryBytes.delete(entry.url);
        }
      }
    }
  })().finally(() => {
    runtimePruneInFlight = null;
  });
  return runtimePruneInFlight;
}

function scheduleThrottledRuntimePrune(cache) {
  runtimePutsSincePrune += 1;
  const now = Date.now();
  if (
    runtimePutsSincePrune < RUNTIME_PRUNE_PUT_THRESHOLD &&
    now - lastRuntimePruneAt < RUNTIME_PRUNE_MIN_INTERVAL_MS
  ) {
    return Promise.resolve();
  }
  return pruneRuntimeCache(cache).catch(() => undefined);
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
  const isIndexPath = pathname === "/" || pathname.endsWith("/") || pathname.endsWith("/index.html");
  if (!isIndexPath) return false;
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
      const staleKeys = keys.filter((k) => k !== SHELL_CACHE && k !== RUNTIME_CACHE);
      await Promise.all(staleKeys.map((k) => caches.delete(k)));
      await self.clients.claim();
      await warmCoreCdnBundles().catch(() => undefined);
    })()
  );
});

self.addEventListener("message", (event) => {
  if (event?.data?.type === "SKIP_WAITING") {
    self.skipWaiting();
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

  // Cachear módulos ESM (CodeMirror 6, Acorn) y binarios WASM bajo demanda en caché runtime con poda LRU
  if (isCacheableCdnUrl(url)) {
    const isImmutable = isImmutableVersionedCdnUrl(url);
    const isHeavyWasmAsset =
      /\.(?:wasm|tar|data|zip|whl|bin)(?:$|\?)/i.test(url.pathname) || url.hostname === "cdn.jsdelivr.net";
    const cdnTimeoutMs = isHeavyWasmAsset ? 60000 : 15000;

    event.respondWith(
      caches.open(RUNTIME_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        if (isImmutable && cached) {
          touchRuntimeLru(request, cached);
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
              await safeCachePut(cache, request, response);
              touchRuntimeLru(request, response);
              const pruneTask = scheduleThrottledRuntimePrune(cache);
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
          touchRuntimeLru(request, cached);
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
        const matchCachedShell = async () =>
          (await cache.match(request, { ignoreSearch: true })) ||
          (url.pathname.endsWith("/")
            ? (await cache.match("./index.html", { ignoreSearch: true })) ||
              (await cache.match("./", { ignoreSearch: true }))
            : undefined);

        const matchNavigateFallback = async () =>
          (await cache.match("./index.html", { ignoreSearch: true })) ||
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
                await Promise.all([
                  safeCachePut(cache, "./", fresh),
                  safeCachePut(cache, "./index.html", fresh)
                ]);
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
