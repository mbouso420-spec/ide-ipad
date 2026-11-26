import "./setup.js";
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  computeRelativeAssetPath,
  extractAssetPathContext,
  getAssetPathCompletions,
  getEditorCompletions
} from "../js/editor/autocompleteCatalog.js";
import { lintHtml, lintCss, lintDocument } from "../js/editor/liveLinter.js";
import { createMinimapController } from "../js/editor/minimap.js";
import { createEditorManager } from "../js/editor/editorManager.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, "..");

function createFakeCanvasContext() {
  const calls = { fillStyles: [], alphas: [], rects: 0, clears: 0 };
  let _fillStyle = "";
  let _globalAlpha = 1;
  return {
    calls,
    get fillStyle() {
      return _fillStyle;
    },
    set fillStyle(val) {
      _fillStyle = val;
      calls.fillStyles.push(val);
    },
    get globalAlpha() {
      return _globalAlpha;
    },
    set globalAlpha(val) {
      _globalAlpha = val;
      calls.alphas.push(val);
    },
    setTransform() {},
    clearRect() {
      calls.clears += 1;
    },
    fillRect() {
      calls.rects += 1;
    }
  };
}

describe("Phase 2 — Editor Light Theme, Minimap Ink, iPadOS Battery & HTML/CSS Image DX", () => {
  const origHiddenDesc = Object.getOwnPropertyDescriptor(document, "hidden");
  const origGetComputedStyle = globalThis.getComputedStyle;
  const origResizeObserver = globalThis.ResizeObserver;
  const origCreateElement = document.createElement.bind(document);
  const origWinAdd = window.addEventListener;
  const origWinRemove = window.removeEventListener;
  const origWinDispatch = window.dispatchEvent;
  const origDocAdd = document.addEventListener;
  const origDocRemove = document.removeEventListener;
  const origDocDispatch = document.dispatchEvent;

  let winListeners;
  let docListeners;

  beforeEach(() => {
    localStorage.clear();
    if (document.documentElement.dataset) {
      delete document.documentElement.dataset.theme;
    }
    winListeners = new Map();
    docListeners = new Map();

    const makeDispatcher = (map) => ({
      add(type, fn, opts) {
        if (!map.has(type)) map.set(type, new Set());
        map.get(type).add(fn);
        opts?.signal?.addEventListener?.("abort", () => map.get(type)?.delete(fn), { once: true });
      },
      remove(type, fn) {
        map.get(type)?.delete(fn);
      },
      dispatch(evt) {
        const set = map.get(evt?.type);
        if (set) {
          for (const fn of [...set]) fn(evt);
        }
        return true;
      }
    });

    const winBus = makeDispatcher(winListeners);
    const docBus = makeDispatcher(docListeners);
    window.addEventListener = winBus.add;
    window.removeEventListener = winBus.remove;
    window.dispatchEvent = winBus.dispatch;
    document.addEventListener = docBus.add;
    document.removeEventListener = docBus.remove;
    document.dispatchEvent = docBus.dispatch;
  });

  afterEach(() => {
    if (origHiddenDesc) {
      Object.defineProperty(document, "hidden", origHiddenDesc);
    } else {
      delete document.hidden;
    }
    globalThis.getComputedStyle = origGetComputedStyle;
    globalThis.ResizeObserver = origResizeObserver;
    document.createElement = origCreateElement;
    window.addEventListener = origWinAdd;
    window.removeEventListener = origWinRemove;
    window.dispatchEvent = origWinDispatch;
    document.addEventListener = origDocAdd;
    document.removeEventListener = origDocRemove;
    document.dispatchEvent = origDocDispatch;
  });

  describe("1. Autocompletado de rutas de imágenes y assets (HTML, CSS y Markdown)", () => {
    const projectPaths = [
      "index.html",
      "pages/about.html",
      "css/styles.css",
      "css/bg.webp",
      "assets/logo.png",
      "assets/icons/hero.svg",
      "img/Foto.JPG",
      "js/app.js",
      "README.md"
    ];

    test("computeRelativeAssetPath calcula rutas relativas limpias incluyendo ../ desde subcarpetas", () => {
      assert.equal(computeRelativeAssetPath("index.html", "assets/logo.png"), "assets/logo.png");
      assert.equal(computeRelativeAssetPath("pages/about.html", "assets/logo.png"), "../assets/logo.png");
      assert.equal(computeRelativeAssetPath("css/styles.css", "css/bg.webp"), "bg.webp");
      assert.equal(computeRelativeAssetPath("a/b/c.html", "a/img/x.png"), "../img/x.png");
    });

    test("detecta contexto y autocompleta rutas en <img src>, <source srcset>, <link href>, <script src> y CSS url()", () => {
      // <img src=""> vacío
      const htmlEmpty = '<img src="';
      const ctxEmpty = extractAssetPathContext(htmlEmpty, htmlEmpty.length, "html");
      assert.equal(ctxEmpty?.kind, "image");
      assert.equal(ctxEmpty?.query, "");
      const imgOpts = getAssetPathCompletions(projectPaths, "index.html", ctxEmpty);
      assert.ok(imgOpts.some((o) => o.apply === "assets/logo.png"));
      assert.ok(imgOpts.some((o) => o.apply === "img/Foto.JPG"));
      assert.ok(!imgOpts.some((o) => o.apply === "js/app.js"), "no debe sugerir JS dentro de <img src>");

      // Subcarpeta HTML con prefijo parcial y ../
      const subHtml = '<img src="../as';
      const subRes = getEditorCompletions({
        lang: "html",
        docText: subHtml,
        cursorOffset: subHtml.length,
        projectPaths,
        activeFilePath: "pages/about.html"
      });
      assert.equal(subRes.isAssetPath, true);
      assert.equal(subRes.from, subHtml.indexOf("../as"));
      assert.equal(subRes.items[0].apply, "../assets/logo.png");

      // <source srcset="assets/logo.png 1x, bg">
      const srcsetHtml = '<source srcset="assets/logo.png 1x, bg';
      const srcsetRes = getEditorCompletions({
        lang: "html",
        docText: srcsetHtml,
        cursorOffset: srcsetHtml.length,
        projectPaths,
        activeFilePath: "index.html"
      });
      assert.equal(srcsetRes.isAssetPath, true);
      assert.ok(srcsetRes.items.some((i) => i.apply === "css/bg.webp"));

      // <link rel="stylesheet" href="">
      const linkHtml = '<link rel="stylesheet" href="st';
      const linkRes = getEditorCompletions({
        lang: "html",
        docText: linkHtml,
        cursorOffset: linkHtml.length,
        projectPaths,
        activeFilePath: "index.html"
      });
      assert.equal(linkRes.isAssetPath, true);
      assert.equal(linkRes.items[0].apply, "css/styles.css");

      // <script src="">
      const scriptHtml = '<script src="js/';
      const scriptRes = getEditorCompletions({
        lang: "html",
        docText: scriptHtml,
        cursorOffset: scriptHtml.length,
        projectPaths,
        activeFilePath: "index.html"
      });
      assert.equal(scriptRes.isAssetPath, true);
      assert.equal(scriptRes.items[0].apply, "js/app.js");

      // CSS url(...) desde css/styles.css
      const cssDoc = 'body { background-image: url("bg';
      const cssRes = getEditorCompletions({
        lang: "css",
        docText: cssDoc,
        cursorOffset: cssDoc.length,
        projectPaths,
        activeFilePath: "css/styles.css"
      });
      assert.equal(cssRes.isAssetPath, true);
      assert.equal(cssRes.items[0].apply, "bg.webp");

      // Ignora URLs externas https:// y data:
      assert.equal(extractAssetPathContext('<img src="https://cdn.example/a.png', 35, "html"), null);
      assert.equal(extractAssetPathContext('<img src="data:image/png;base64,AAA', 35, "html"), null);
    });
  });

  describe("2. Linting en vivo de rutas rotas de imágenes (HTML y CSS, 100% offline)", () => {
    const projectPaths = [
      "index.html",
      "pages/about.html",
      "assets/logo.png",
      "img/hero.webp",
      "img/hero-2x.webp",
      "img/bg.png",
      "css/main.css"
    ];

    test("reporta warning en rutas faltantes, aviso de mayúsculas/minúsculas y resuelve ../ sin tocar red", async () => {
      const html = [
        "<!DOCTYPE html>",
        "<html>",
        "<head>",
        "  <style>.banner { background: url('../assets/missing-bg.png'); }</style>",
        "</head>",
        "<body>",
        '  <img src="../assets/logo.png" alt="OK">',
        '  <img src="../assets/Logo.PNG" alt="Case mismatch">',
        '  <img src="../img/no-existe.png" alt="Missing">',
        '  <picture><source srcset="../img/hero.webp 1x, ../img/falta-2x.webp 2x"></picture>',
        '  <img src="https://example.com/remote.png" alt="Remote">',
        '  <img src="data:image/png;base64,iVBORw0KGgo=" alt="Data">',
        '  <img src="${dynamicUrl}" alt="Template">',
        '  <img src="../../fuera-del-proyecto.png" alt="Escape">',
        "</body>",
        "</html>"
      ].join("\n");

      const issues = await lintDocument("pages/about.html", html, { projectPaths });
      assert.equal(issues.every((d) => d.severity === "warning"), true);

      // Línea 4: <style> url missing
      assert.ok(issues.some((d) => d.line === 4 && d.message.includes("missing-bg.png")));
      // Línea 7: ruta válida ../assets/logo.png -> sin warning
      assert.ok(!issues.some((d) => d.line === 7));
      // Línea 8: case mismatch -> sugiere archivo real "assets/logo.png"
      const caseIssue = issues.find((d) => d.line === 8);
      assert.ok(caseIssue, "debe emitir warning por diferencia de mayúsculas/minúsculas");
      assert.match(caseIssue.message, /mayúsculas\/minúsculas/i);
      assert.ok(caseIssue.message.includes("assets/logo.png"));
      // Línea 9: missing image
      assert.ok(issues.some((d) => d.line === 9 && d.message.includes("no-existe.png")));
      // Línea 10: srcset 2x faltante (1x existe)
      assert.ok(issues.some((d) => d.line === 10 && d.message.includes("falta-2x.webp")));
      assert.ok(!issues.some((d) => d.line === 10 && d.message.includes("hero.webp")));
      // Líneas 11-13: https:, data:, template ${} ignorados
      assert.ok(!issues.some((d) => d.line === 11 || d.line === 12 || d.line === 13));
      // Línea 14: escape fuera de raíz
      assert.ok(issues.some((d) => d.line === 14 && /raíz del proyecto/i.test(d.message)));
    });

    test("lintCss detecta url(...) rotas y respeta comentarios, https:, data: y ../", () => {
      const css = [
        "/* background: url('../img/comentado-ignorado.png'); */",
        ".ok { background-image: url('../img/bg.png'); }",
        ".case { background-image: url('../img/BG.png'); }",
        ".missing { background-image: url('../img/inexistente.webp'); }",
        ".ext { background-image: url('https://cdn.example.com/a.png'); }",
        ".data { background-image: url('data:image/svg+xml;utf8,<svg></svg>'); }"
      ].join("\n");

      const issues = lintCss(css, { filePath: "css/main.css", projectPaths });
      assert.equal(issues.length, 2);
      assert.equal(issues[0].line, 3);
      assert.equal(issues[0].severity, "warning");
      assert.ok(issues[0].message.includes("img/bg.png"));
      assert.equal(issues[1].line, 4);
      assert.equal(issues[1].severity, "warning");
      assert.ok(issues[1].message.includes("inexistente.webp"));
    });

    test("sin projectPaths lintHtml mantiene compatibilidad exacta sin falsos positivos", () => {
      const issues = lintHtml('<img src="cualquier-ruta.png" alt="ok">');
      assert.deepEqual(issues, []);
    });
  });

  describe("3. Minimap con tinta adaptable al tema y ResizeObserver suspendido en segundo plano", () => {
    test("usa --color-muted en temas oscuros/claros, se repinta con studio-theme-changed y desconecta ResizeObserver al ocultar", async () => {
      const fakeCtx = createFakeCanvasContext();
      let observedCount = 0;
      let disconnectCount = 0;

      globalThis.ResizeObserver = class MockResizeObserver {
        observe() {
          observedCount += 1;
        }
        disconnect() {
          disconnectCount += 1;
        }
      };

      let mockedMutedToken = "oklch(67% 0.014 255)";
      globalThis.getComputedStyle = () => ({
        display: "block",
        visibility: "visible",
        getPropertyValue: (prop) => (prop === "--color-muted" ? mockedMutedToken : "")
      });

      document.createElement = (tag) => {
        const el = origCreateElement(tag);
        if (tag === "canvas") {
          el.getContext = () => fakeCtx;
        }
        if (tag === "div") {
          el.clientWidth = 54;
          el.clientHeight = 200;
          el.isConnected = true;
        }
        return el;
      };

      const mountEl = origCreateElement("div");
      mountEl.isConnected = true;
      mountEl.clientWidth = 600;
      mountEl.clientHeight = 200;
      document.body.appendChild(mountEl);

      Object.defineProperty(document, "hidden", { configurable: true, value: false });

      const minimap = createMinimapController({
        mountEl,
        getDocLines: () => ["const x = 1;", "  return x + 2;"],
        getViewport: () => ({ top: 0, height: 100, totalHeight: 200 }),
        onScrollToRatio: () => {}
      });

      try {
        assert.ok(observedCount > 0, "debe observar targets cuando está visible");
        minimap.render();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(fakeCtx.calls.fillStyles.at(-1), "oklch(67% 0.014 255)");

        // Cambiar a tema claro y disparar evento studio-theme-changed
        document.documentElement.dataset.theme = "studio-light";
        mockedMutedToken = "oklch(42% 0.015 255)";
        window.dispatchEvent(new CustomEvent("studio-theme-changed", { detail: { id: "studio-light", isLight: true } }));
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(fakeCtx.calls.fillStyles.at(-1), "oklch(42% 0.015 255)");

        // Fallback cuando getComputedStyle no devuelve --color-muted en tema claro
        mockedMutedToken = "";
        minimap.render();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(fakeCtx.calls.fillStyles.at(-1), "rgba(45, 55, 72, 0.55)");

        // Ocultar pestaña -> desconecta ResizeObserver
        const prevDisconnects = disconnectCount;
        const prevObserved = observedCount;
        Object.defineProperty(document, "hidden", { configurable: true, value: true });
        document.dispatchEvent(new Event("visibilitychange"));
        assert.equal(disconnectCount, prevDisconnects + 1);

        // Volver a visible -> reconecta ResizeObserver
        Object.defineProperty(document, "hidden", { configurable: true, value: false });
        document.dispatchEvent(new Event("visibilitychange"));
        assert.ok(observedCount > prevObserved);
      } finally {
        minimap.destroy();
      }
    });
  });

  describe("4. Editor setThemeMode(isLight), autocompletado/drop de imágenes y tokens CSS", () => {
    test("editorManager (respaldo local) soporta setThemeMode, autocompletado de imágenes, drop/paste e image lint", async () => {
      const mountEl = document.createElement("div");
      document.body.appendChild(mountEl);

      let lastContent = "";
      let lastDiags = [];
      const importedFiles = [];

      const editor = await createEditorManager({
        mountEl,
        enableMinimap: false,
        onDocChange: (_id, val) => {
          lastContent = val;
        },
        onSelectionChange: () => {},
        onDiagnosticsChange: (diags) => {
          lastDiags = diags;
        },
        getProjectFilePaths: () => ["pages/index.html", "assets/banner.png", "assets/icon.svg"],
        onImportDroppedImage: async (file) => {
          importedFiles.push(file.name);
          return `assets/${file.name}`;
        }
      });

      try {
        // 1. setThemeMode y sincronización con studio-theme-changed
        assert.equal(editor.setThemeMode(true), true);
        assert.equal(editor.isLightThemeMode(), true);
        window.dispatchEvent(new CustomEvent("studio-theme-changed", { detail: { id: "dracula", isLight: false } }));
        assert.equal(editor.isLightThemeMode(), false);

        // 2. Autocompletado de imagen desde archivo en subcarpeta
        editor.openFile({
          id: "pages/index.html",
          lang: "html",
          content: '<img src="../as'
        });
        const textarea = mountEl.querySelector("textarea");
        textarea.selectionStart = textarea.value.length;
        textarea.selectionEnd = textarea.value.length;
        const completions = editor.getCompletions();
        assert.ok(completions.some((c) => c.apply === "../assets/banner.png"));

        // 3. Drop de imagen inserta <img src="../assets/foto.png" alt="foto">
        const dropEvent = new Event("drop", { cancelable: true });
        dropEvent.dataTransfer = {
          files: [{ name: "foto.png", type: "image/png" }]
        };
        textarea.dispatchEvent(dropEvent);
        await new Promise((r) => setTimeout(r, 20));
        assert.deepEqual(importedFiles, ["foto.png"]);
        assert.ok(lastContent.includes('<img src="../assets/foto.png" alt="foto">'));

        // 4. Linting en vivo reporta warning de imagen inexistente
        editor.openFile({
          id: "pages/index.html",
          lang: "html",
          content: '<img src="../assets/fantasma.png" alt="x">'
        });
        await new Promise((r) => setTimeout(r, 260));
        assert.ok(lastDiags.some((d) => d.severity === "warning" && d.message.includes("fantasma.png")));
      } finally {
        editor.destroy();
      }
    });

    test("editorManager.js configura themeCompartment dinámico y css/editor.css usa tokens semánticos en líneas de error/warning", () => {
      const editorMgrSrc = fs.readFileSync(path.join(ROOT_DIR, "js/editor/editorManager.js"), "utf8");
      const editorCss = fs.readFileSync(path.join(ROOT_DIR, "css/editor.css"), "utf8");

      assert.ok(editorMgrSrc.includes("const themeCompartment = new Compartment();"));
      assert.ok(editorMgrSrc.includes("{ dark: !isLight }"));
      assert.ok(editorMgrSrc.includes("themeCompartment.reconfigure(buildStudioBaseTheme(isLightTheme))"));
      assert.ok(editorMgrSrc.includes('window.addEventListener("studio-theme-changed"'));
      assert.ok(editorMgrSrc.includes("cancelPendingSelectionEmit();"));

      // css/editor.css sin colores oscuros hardcodeados en .cm-error-line::after ni [hidden] duplicados
      assert.doesNotMatch(editorCss, /\.cm-error-line::after\s*\{[^}]*oklch\(22%/);
      assert.doesNotMatch(editorCss, /\.cm-error-line\.cm-warning-line::after\s*\{[^}]*oklch\(24%/);
      assert.match(editorCss, /\.cm-error-line\s*\{[^}]*var\(--color-error-soft\)/);
      assert.match(editorCss, /\.cm-error-line::after\s*\{[^}]*var\(--color-paper\)/);
      assert.doesNotMatch(editorCss, /\.editor-autocomplete-bar\[hidden\]/);
      assert.doesNotMatch(editorCss, /\.diagnostics-panel\[hidden\]/);
      assert.match(editorCss, /@media \(pointer: coarse\)/);
    });
  });
});
