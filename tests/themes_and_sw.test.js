import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  THEME_STORAGE_KEY,
  THEME_CATALOG,
  VALID_THEME_IDS,
  normalizeThemeId,
  getThemeMeta,
  getSavedTheme,
  applyTheme,
  toggleLightDarkTheme
} from "../js/ui/themeManager.js";
import { initSavedTheme, registerPwaServiceWorker } from "../js/workspace/pwaBootstrap.js";
import { createCommandPaletteCommands } from "../js/workspace/commandPaletteRegistry.js";
import { initBroadcastSync } from "../js/workspace/broadcastSync.js";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseOklch(raw) {
  const m = /oklch\(\s*([\d.]+)%\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/i.exec(raw);
  assert.ok(m, `Token OKLCH inválido: ${raw}`);
  return {
    L: Number(m[1]) / 100,
    C: Number(m[2]),
    h: (Number(m[3]) * Math.PI) / 180,
    a: m[4] !== undefined ? Number(m[4]) : 1
  };
}

function oklchToLinearSrgb({ L, C, h }) {
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  return {
    r: clamp01(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    g: clamp01(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    b: clamp01(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  };
}

function relativeLuminance({ r, g, b }) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssBlockVars(cssText, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(cssText);
  assert.ok(match, `Debe existir bloque CSS para ${selector}`);
  const vars = {};
  for (const line of match[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    vars[line[1]] = line[2].trim();
  }
  return vars;
}

function installDomEnv() {
  const dataset = {};
  let themeColorContent = "#10131a";
  const metaThemeEl = {
    setAttribute(name, val) {
      if (name === "content") themeColorContent = String(val);
    },
    getAttribute(name) {
      return name === "content" ? themeColorContent : null;
    }
  };
  const docListeners = new Map();
  const winListeners = new Map();
  const dispatchedEvents = [];

  globalThis.document = {
    hidden: false,
    readyState: "complete",
    documentElement: { dataset },
    querySelector(sel) {
      if (sel === 'meta[name="theme-color"]') return metaThemeEl;
      return null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const arr = docListeners.get(type);
      if (arr) {
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      }
    }
  };

  globalThis.CustomEvent = class MockCustomEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.detail = init.detail;
    }
  };

  globalThis.window = {
    location: { protocol: "https:", hostname: "studio.example.com", search: "" },
    dispatchEvent(ev) {
      dispatchedEvents.push(ev);
      for (const fn of winListeners.get(ev.type) || []) fn(ev);
      return true;
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    }
  };

  return {
    dataset,
    metaThemeEl,
    dispatchedEvents,
    triggerDocEvent(type) {
      for (const fn of docListeners.get(type) || []) fn();
    }
  };
}

describe("ThemeManager, Palette, BroadcastSync & WCAG Tokens", () => {
  let prevDocument;
  let prevWindow;
  let prevCustomEvent;
  let prevNavigator;
  let env;

  beforeEach(() => {
    prevDocument = globalThis.document;
    prevWindow = globalThis.window;
    prevCustomEvent = globalThis.CustomEvent;
    prevNavigator = globalThis.navigator;
    env = installDomEnv();
  });

  afterEach(() => {
    globalThis.document = prevDocument;
    globalThis.window = prevWindow;
    globalThis.CustomEvent = prevCustomEvent;
    if (prevNavigator === undefined) {
      delete globalThis.navigator;
    } else {
      Object.defineProperty(globalThis, "navigator", { value: prevNavigator, configurable: true, writable: true });
    }
  });

  test("THEME_CATALOG es inmutable, define los 10 temas esperados y mantiene paridad 1:1 con tokens.css y commandPaletteRegistry", () => {
    assert.equal(THEME_STORAGE_KEY, "studio_theme");
    assert.equal(Object.isFrozen(THEME_CATALOG), true);
    assert.equal(THEME_CATALOG.length, 10);
    assert.equal(VALID_THEME_IDS.size, 10);

    const expectedIds = [
      "default",
      "dracula",
      "nord",
      "monokai",
      "tokyo-night",
      "catppuccin-mocha",
      "gruvbox-dark",
      "oled-midnight",
      "studio-light",
      "solarized-light"
    ];
    assert.deepEqual(THEME_CATALOG.map((t) => t.id), expectedIds);

    for (const t of THEME_CATALOG) {
      assert.equal(Object.isFrozen(t), true);
      assert.equal(Object.isFrozen(t.swatches), true);
      assert.equal(t.swatches.length, 4, `Swatches faltantes en ${t.id}`);
      assert.ok(t.group === "dark" || t.group === "light");
      assert.equal(t.isLight, t.group === "light");
      assert.match(t.metaThemeColor, /^#[0-9a-f]{6}$/i);
    }

    const tokensCss = fs.readFileSync(path.join(ROOT_DIR, "css/tokens.css"), "utf8");
    for (const id of expectedIds) {
      if (id === "default") {
        assert.ok(tokensCss.includes(":root {"));
      } else {
        assert.ok(tokensCss.includes(`[data-theme="${id}"]`), `Falta bloque [data-theme="${id}"] en tokens.css`);
      }
    }

    const commands = createCommandPaletteCommands({
      layout: {
        isZenMode: () => false,
        toggleZenMode: () => {},
        isLeftPanelOpen: () => true,
        toggleLeftPanel: () => {},
        isRightPanelOpen: () => true,
        toggleRightPanel: () => {}
      },
      formatActiveDocument: () => {},
      getGlobalSearchModal: () => null,
      getSettingsModal: () => null,
      removeStoredValue: () => {},
      saveStoredValue: () => {}
    });
    const themeCmds = commands.filter((c) => c.category === "Tema");
    assert.deepEqual(
      themeCmds.map((c) => c.id),
      expectedIds.map((id) => `theme-${id}`)
    );
  });

  test("normalizeThemeId, getThemeMeta y getSavedTheme sanean entradas inválidas a 'default'", () => {
    assert.equal(normalizeThemeId("tokyo-night"), "tokyo-night");
    assert.equal(normalizeThemeId("  solarized-light  "), "solarized-light");
    assert.equal(normalizeThemeId("inexistente"), "default");
    assert.equal(normalizeThemeId(""), "default");
    assert.equal(normalizeThemeId(null), "default");
    assert.equal(normalizeThemeId(42), "default");

    assert.equal(getThemeMeta("oled-midnight").metaThemeColor, "#000000");
    assert.equal(getThemeMeta("invalid").id, "default");

    assert.equal(getSavedTheme(() => "catppuccin-mocha"), "catppuccin-mocha");
    assert.equal(getSavedTheme(() => "corrupto"), "default");
  });

  test("applyTheme actualiza dataset, <meta name='theme-color'>, persistencia, broadcast, CustomEvent y callback para los 10 temas", () => {
    const saved = new Map();
    const broadcasts = [];
    const callbacks = [];

    for (const entry of THEME_CATALOG) {
      const meta = applyTheme(entry.id, {
        persist: true,
        broadcast: true,
        saveStoredValue: (k, v) => saved.set(k, v),
        removeStoredValue: (k) => saved.delete(k),
        broadcastWorkspaceChange: (msg) => broadcasts.push(msg),
        onThemeChange: (id, m) => callbacks.push({ id, meta: m })
      });

      assert.equal(meta.id, entry.id);
      if (entry.id === "default") {
        assert.equal(env.dataset.theme, undefined);
        assert.equal(saved.has(THEME_STORAGE_KEY), false);
      } else {
        assert.equal(env.dataset.theme, entry.id);
        assert.equal(saved.get(THEME_STORAGE_KEY), entry.id);
      }
      assert.equal(env.metaThemeEl.getAttribute("content"), entry.metaThemeColor);
    }

    assert.equal(broadcasts.length, 10);
    assert.deepEqual(broadcasts[7], { type: "THEME_CHANGED", theme: "oled-midnight" });
    assert.equal(env.dispatchedEvents.length, 10);
    assert.equal(env.dispatchedEvents[8].type, "studio-theme-changed");
    assert.equal(env.dispatchedEvents[8].detail.id, "studio-light");
    assert.equal(callbacks.length, 10);
    assert.equal(callbacks[9].id, "solarized-light");
  });

  test("toggleLightDarkTheme alterna recordando el último tema oscuro y el último tema claro", () => {
    const store = new Map();
    const opts = {
      persist: true,
      readStoredValue: (k, fb) => store.get(k) ?? fb,
      saveStoredValue: (k, v) => store.set(k, v),
      removeStoredValue: (k) => store.delete(k)
    };

    applyTheme("tokyo-night", opts);
    assert.equal(env.dataset.theme, "tokyo-night");

    const toLight = toggleLightDarkTheme(opts);
    assert.equal(toLight.id, "studio-light");
    assert.equal(env.dataset.theme, "studio-light");
    assert.equal(env.metaThemeEl.getAttribute("content"), "#f2f4f8");

    const backToDark = toggleLightDarkTheme(opts);
    assert.equal(backToDark.id, "tokyo-night");
    assert.equal(env.dataset.theme, "tokyo-night");

    applyTheme("solarized-light", opts);
    const backDarkAgain = toggleLightDarkTheme(opts);
    assert.equal(backDarkAgain.id, "tokyo-night");

    const backToSolarized = toggleLightDarkTheme(opts);
    assert.equal(backToSolarized.id, "solarized-light");
    assert.equal(env.metaThemeEl.getAttribute("content"), "#f5eedc");
  });

  test("initSavedTheme y broadcastSync aplican y sincronizan THEME_CHANGED entre pestañas sin re-emitir", () => {
    const selectEl = { value: "default" };
    initSavedTheme({
      selectThemeEl: selectEl,
      readStoredValue: () => "gruvbox-dark"
    });
    assert.equal(env.dataset.theme, "gruvbox-dark");
    assert.equal(selectEl.value, "gruvbox-dark");
    assert.equal(env.metaThemeEl.getAttribute("content"), "#1d1a15");

    // Valor inválido vuelve a default y limpia dataset
    initSavedTheme({
      selectThemeEl: selectEl,
      readStoredValue: () => "tema-roto"
    });
    assert.equal(env.dataset.theme, undefined);
    assert.equal(selectEl.value, "default");

    let broadcastListener = null;
    const sync = initBroadcastSync({
      onWorkspaceBroadcast: (cb) => {
        broadcastListener = cb;
        return () => {
          broadcastListener = null;
        };
      },
      getActiveProject: () => null,
      autosaveManager: { hasPendingTimer: () => false, flushPendingSaves: async () => {}, clearTimersForProject: () => {} },
      reloadProjectEntries: async () => {},
      getFilesOnly: () => [],
      getOpenTabIds: () => [],
      setOpenTabIds: () => {},
      getActiveFileId: () => null,
      setActiveFileId: () => {},
      persistTabsState: async () => {},
      editor: { dropFileState: () => {}, openFile: () => {}, renameFileStates: () => {} },
      editorMountEl: null,
      binaryPreview: { render: () => {}, hide: () => {} },
      symbolBar: { setLanguage: () => {} },
      statusBar: { setEditorToolbarDisabled: () => {}, updateStatusBar: () => {} },
      tabManager: { renderTabs: () => {} },
      renderWorkspaceView: () => {},
      openOrFocusFile: async () => {},
      getSplitController: () => null,
      github: { refreshTopbarBadge: async () => {} },
      onKeyStorageModeBroadcast: () => {}
    });

    broadcastListener({ type: "THEME_CHANGED", theme: "studio-light" });
    return new Promise((resolve) => setTimeout(resolve, 15)).then(() => {
      assert.equal(env.dataset.theme, "studio-light");
      assert.equal(env.metaThemeEl.getAttribute("content"), "#f2f4f8");
      sync.destroy();
    });
  });

  test("registerPwaServiceWorker programa reg.update() con throttle >= 60s al volver visible", async () => {
    let updateCalls = 0;
    const fakeReg = {
      update: () => {
        updateCalls += 1;
        return Promise.resolve();
      }
    };
    Object.defineProperty(globalThis, "navigator", {
      value: {
        serviceWorker: {
          controller: null,
          addEventListener: () => {},
          register: () => Promise.resolve(fakeReg)
        }
      },
      configurable: true,
      writable: true
    });

    const realDateNow = Date.now;
    let fakeNow = 1_000_000;
    Date.now = () => fakeNow;
    try {
      registerPwaServiceWorker();
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(updateCalls, 1, "Debe ejecutar reg.update() tras registrar");

      // Antes de 60s debe quedar throttled
      fakeNow += 30_000;
      globalThis.document.hidden = false;
      env.triggerDocEvent("visibilitychange");
      assert.equal(updateCalls, 1, "No debe re-disparar reg.update() antes de 60s");

      // Si el documento está oculto no debe actualizar
      fakeNow += 65_000;
      globalThis.document.hidden = true;
      env.triggerDocEvent("visibilitychange");
      assert.equal(updateCalls, 1);

      // Al volver visible pasado >= 60s debe actualizar
      globalThis.document.hidden = false;
      env.triggerDocEvent("visibilitychange");
      assert.equal(updateCalls, 2, "Debe ejecutar reg.update() al volver visible tras >= 60s");
    } finally {
      Date.now = realDateNow;
    }
  });

  test("WCAG 2.1 AA: --color-highlight-ink vs --color-highlight-bg >= 4.5:1 y --color-warning-soft presentes en los 10 temas; CSS y layout saneados", () => {
    const tokensCss = fs.readFileSync(path.join(ROOT_DIR, "css/tokens.css"), "utf8");
    const workspaceCss = fs.readFileSync(path.join(ROOT_DIR, "css/workspace.css"), "utf8");
    const chatCss = fs.readFileSync(path.join(ROOT_DIR, "css/chat.css"), "utf8");
    const layoutJs = fs.readFileSync(path.join(ROOT_DIR, "js/ui/layout.js"), "utf8");

    const rootVars = extractCssBlockVars(tokensCss, ":root");
    for (const entry of THEME_CATALOG) {
      const vars =
        entry.id === "default"
          ? rootVars
          : { ...rootVars, ...extractCssBlockVars(tokensCss, `[data-theme="${entry.id}"]`) };

      assert.ok(vars["--color-warning-soft"], `Falta --color-warning-soft en ${entry.id}`);
      assert.ok(vars["--color-highlight-bg"], `Falta --color-highlight-bg en ${entry.id}`);
      assert.ok(vars["--color-highlight-ink"], `Falta --color-highlight-ink en ${entry.id}`);

      const bg = oklchToLinearSrgb(parseOklch(vars["--color-highlight-bg"]));
      const fg = oklchToLinearSrgb(parseOklch(vars["--color-highlight-ink"]));
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `Contraste insuficiente --color-highlight-ink vs --color-highlight-bg en ${entry.id}: ${ratio.toFixed(2)}:1`
      );
    }

    assert.equal(workspaceCss.includes("#38bdf8"), false, "workspace.css no debe hardcodear #38bdf8");
    assert.equal(chatCss.includes("oklch(0% 0 0 / 0.28)"), false);
    assert.equal(chatCss.includes("oklch(0% 0 0 / 0.35)"), false);
    assert.equal(chatCss.includes("oklch(0% 0 0 / 0.45)"), false);
    assert.equal(layoutJs.includes(".tabs-strip"), false, "layout.js no debe usar el selector obsoleto .tabs-strip");
    assert.ok(layoutJs.includes(".editor-tabs-scroll, .chat-extra-tabs, .settings-tabs-bar"));
  });

  test("index.html mantiene paridad 10/10 entre #select-theme y THEME_CATALOG e incluye los ganchos DOM de Wave 2", () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, "index.html"), "utf8");
    const selectMatch = /<select[^>]*id="select-theme"[^>]*>([\s\S]*?)<\/select>/i.exec(html);
    assert.ok(selectMatch, "index.html debe incluir <select id='select-theme'>");

    const optionValues = [...selectMatch[1].matchAll(/<option[^>]*value="([^"]+)"/gi)].map((m) => m[1]);
    assert.deepEqual(
      optionValues,
      THEME_CATALOG.map((t) => t.id),
      "#select-theme debe coincidir 10/10 con THEME_CATALOG"
    );

    assert.ok(html.includes('id="settings-theme-grid"'), "Falta #settings-theme-grid en #settings-panel-appearance");
    assert.ok(html.includes('id="btn-quick-theme"'), "Falta #btn-quick-theme en #editor-status-bar");
    assert.ok(html.includes('id="btn-models-sim-toggle"'), "Falta #btn-models-sim-toggle en #settings-panel-models");
    assert.ok(html.includes('id="models-sim-bar"'), "Falta #models-sim-bar en #settings-panel-models");
  });
});

describe("Service Worker v35 — Navigate Fix, Pinned Core Bundles & LRU Hardening", () => {
  function createSwTestHarness() {
    const swCode = fs.readFileSync(path.join(ROOT_DIR, "sw.js"), "utf8");
    const listeners = new Map();
    const cacheBuckets = new Map();
    const fetchCalls = [];

    const makeMockRes = (url, { status = 200, body = "ok", contentLength = null, contentType = "text/html" } = {}) => ({
      ok: status >= 200 && status < 300,
      status,
      type: "basic",
      url,
      headers: {
        get(name) {
          const lower = String(name).toLowerCase();
          if (lower === "content-length") return contentLength !== null ? String(contentLength) : null;
          if (lower === "content-type") return contentType;
          return null;
        }
      },
      clone() {
        return makeMockRes(url, { status, body, contentLength, contentType });
      },
      async text() {
        return body;
      }
    });

    const getBucket = (name) => {
      if (!cacheBuckets.has(name)) {
        const store = new Map();
        cacheBuckets.set(name, {
          store,
          async keys() {
            return Array.from(store.keys()).map((u) => ({ url: u }));
          },
          async match(req) {
            const key = typeof req === "string" ? req : req.url;
            return store.get(key);
          },
          async put(req, res) {
            const key = typeof req === "string" ? req : req.url;
            store.set(key, res);
          },
          async delete(req) {
            const key = typeof req === "string" ? req : req.url;
            return store.delete(key);
          }
        });
      }
      return cacheBuckets.get(name);
    };

    const sandbox = {
      URL,
      Request: class MockRequest {
        constructor(u, init = {}) {
          this.url = typeof u === "string" ? u : u.url;
          this.method = init.method || "GET";
          this.mode = init.mode || "cors";
          this.cache = init.cache || "default";
        }
      },
      Response: class MockResponse {
        constructor(body, init = {}) {
          this._body = String(body ?? "");
          this.status = init.status || 200;
          this.ok = this.status >= 200 && this.status < 300;
          this.type = "basic";
          this.headers = { get: () => null };
        }
        clone() {
          return new sandbox.Response(this._body, { status: this.status });
        }
        async text() {
          return this._body;
        }
      },
      Set,
      Map,
      Promise,
      Number,
      Math,
      Array,
      Date,
      AbortController,
      setTimeout,
      clearTimeout,
      console,
      fetch: async (input, init) => {
        // Simular especificación Fetch / WebKit: fetch(Request{mode:"navigate"}, nonEmptyInit) lanza TypeError
        if (input && typeof input === "object" && input.mode === "navigate" && init && Object.keys(init).length > 0) {
          throw new TypeError("Cannot construct a Request with mode 'navigate' and non-empty init");
        }
        const url = typeof input === "string" ? input : input.url;
        fetchCalls.push({ inputType: typeof input, url, init });
        return makeMockRes(url, { status: 200, body: "<html>fresh-v35</html>" });
      },
      caches: {
        open: async (name) => getBucket(name),
        keys: async () => Array.from(cacheBuckets.keys()),
        delete: async (name) => cacheBuckets.delete(name)
      },
      self: {
        location: { origin: "https://ide.local" },
        AbortController,
        addEventListener(type, fn) {
          listeners.set(type, fn);
        },
        skipWaiting: async () => {},
        clients: { claim: async () => {} }
      }
    };

    vm.runInNewContext(
      `${swCode}
      globalThis.__pruneRuntimeCache = pruneRuntimeCache;
      globalThis.__estimateResponseBytes = estimateResponseBytes;
      globalThis.__ACORN_CDN_URL = ACORN_CDN_URL;
      globalThis.__IMPORTMAP_CDN_URLS = IMPORTMAP_CDN_URLS;`,
      sandbox
    );

    return { sandbox, listeners, getBucket, fetchCalls, makeMockRes };
  }

  test("sw.js fetch maneja mode:'navigate' con request.url string sin TypeError y cachea fresh 200 en './' y './index.html'", async () => {
    const { listeners, getBucket, fetchCalls } = createSwTestHarness();
    const fetchFn = listeners.get("fetch");
    assert.equal(typeof fetchFn, "function");

    // 1. only-if-cached + mode !== same-origin debe hacer early-return sin respondWith
    let responded = false;
    fetchFn({
      request: { method: "GET", mode: "no-cors", cache: "only-if-cached", url: "https://ide.local/index.html" },
      respondWith: () => {
        responded = true;
      }
    });
    assert.equal(responded, false, "Debe ignorar requests only-if-cached con mode !== same-origin");

    // 2. Navegación real pasa request.url string (evitando TypeError en Safari/WebKit) y actualiza './' y './index.html'
    let navPromise = null;
    fetchFn({
      request: { method: "GET", mode: "navigate", cache: "default", url: "https://ide.local/" },
      respondWith: (p) => {
        navPromise = p;
      }
    });
    const res = await navPromise;
    assert.equal(res.status, 200);
    assert.equal(await res.text(), "<html>fresh-v35</html>");
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].inputType, "string", "navigate debe invocar fetch con request.url string");
    assert.equal(fetchCalls[0].init.cache, "no-cache");
    assert.equal(fetchCalls[0].init.credentials, "same-origin");
    assert.equal(fetchCalls[0].init.redirect, "follow");

    const shellBucket = getBucket("studio-ide-shell-v35");
    assert.ok(shellBucket.store.has("./"), "Debe cachear navegación fresca bajo './'");
    assert.ok(shellBucket.store.has("./index.html"), "Debe cachear navegación fresca bajo './index.html'");
  });

  test("pruneRuntimeCache protege entradas pineadas de CodeMirror/Acorn y estima .zip/.whl/.bin en 2 MB", async () => {
    const { sandbox, getBucket, makeMockRes } = createSwTestHarness();
    const runtimeBucket = getBucket("studio-ide-runtime-v2");

    // Verificar estimación realista para .zip / .whl / .bin sin content-length
    const zipBytes = sandbox.__estimateResponseBytes("https://cdn.jsdelivr.net/pyodide/v0.27.3/full/python_stdlib.zip", null);
    const whlBytes = sandbox.__estimateResponseBytes("https://cdn.jsdelivr.net/pyodide/v0.27.3/full/pkg.whl", null);
    const binBytes = sandbox.__estimateResponseBytes("https://cdn.jsdelivr.net/npm/@yowasp/clang/data.bin", null);
    assert.equal(zipBytes, 2 * 1024 * 1024);
    assert.equal(whlBytes, 2 * 1024 * 1024);
    assert.equal(binBytes, 2 * 1024 * 1024);

    // Poner entradas pineadas AL PRINCIPIO (simulando cold SW wake donde lruOrder está vacío)
    const acornUrl = sandbox.__ACORN_CDN_URL;
    const cmStateUrl = sandbox.__IMPORTMAP_CDN_URLS[0];
    const pyodideWasm = "https://cdn.jsdelivr.net/pyodide/v0.27.3/full/pyodide.asm.wasm";
    const otherCdn = "https://cdn.jsdelivr.net/npm/sql.js@1.12.0/dist/sql-wasm.wasm";

    await runtimeBucket.put(acornUrl, makeMockRes(acornUrl, { contentLength: 1000 }));
    await runtimeBucket.put(cmStateUrl, makeMockRes(cmStateUrl, { contentLength: 1000 }));
    await runtimeBucket.put(pyodideWasm, makeMockRes(pyodideWasm, { contentLength: 8000 }));
    await runtimeBucket.put(otherCdn, makeMockRes(otherCdn, { contentLength: 8000 }));

    // Podar con presupuesto ajustado: deben conservarse Acorn y CodeMirror, evictando las WASM no pineadas
    await sandbox.__pruneRuntimeCache(runtimeBucket, { maxEntries: 2, maxBytes: 3000 });
    assert.equal(runtimeBucket.store.has(acornUrl), true, "Acorn pineado no debe evictarse");
    assert.equal(runtimeBucket.store.has(cmStateUrl), true, "CodeMirror pineado no debe evictarse");
    assert.equal(runtimeBucket.store.has(pyodideWasm), false, "WASM no pineado debe evictarse al superar cuota");
    assert.equal(runtimeBucket.store.has(otherCdn), false, "Segundo WASM no pineado debe evictarse al superar cuota");
  });
});
