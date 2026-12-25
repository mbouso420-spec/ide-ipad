import "./setup.js";
import { describe, test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LANGUAGE_VISUAL_META, getLanguageVisualMeta } from "../js/editor/languageConfig.js";
import { inferFileMeta } from "../js/storage/workspaceDb.js";
import { BOTTOM_DRAWER_HEIGHT_KEY, initBottomDrawer } from "../js/ui/bottomDrawer.js";
import { APP_VERSION, KEYBOARD_SHORTCUTS } from "../js/ui/settingsModal.js";
import { createCommandPaletteCommands } from "../js/workspace/commandPaletteRegistry.js";
import { APP_VERSION as META_APP_VERSION, SHELL_CACHE } from "./helpers/appMeta.js";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readProjectFile(relPath) {
  return fs.readFileSync(path.join(ROOT_DIR, relPath), "utf8");
}

function buildBottomDrawerDom() {
  const centerPanel = document.createElement("main");
  centerPanel.className = "ide-panel ide-panel-center";
  centerPanel.getBoundingClientRect = () => ({ width: 900, height: 760, top: 0, left: 0, right: 900, bottom: 760 });

  const drawerEl = document.createElement("section");
  drawerEl.id = "editor-bottom-drawer";
  drawerEl.className = "editor-bottom-drawer";
  drawerEl.hidden = true;
  drawerEl.getBoundingClientRect = () => ({ width: 900, height: 210, top: 550, left: 0, right: 900, bottom: 760 });

  const resizerEl = document.createElement("div");
  resizerEl.id = "resizer-bottom-drawer";
  resizerEl.setAttribute("role", "separator");
  resizerEl.setAttribute("aria-orientation", "horizontal");
  resizerEl.setAttribute("tabindex", "0");

  const tabConsoleEl = document.createElement("button");
  tabConsoleEl.id = "drawer-tab-console";
  tabConsoleEl.setAttribute("role", "tab");
  tabConsoleEl.setAttribute("aria-selected", "true");

  const consoleBadgeEl = document.createElement("span");
  consoleBadgeEl.id = "drawer-console-badge";
  consoleBadgeEl.hidden = true;
  tabConsoleEl.appendChild(consoleBadgeEl);

  const tabProblemsEl = document.createElement("button");
  tabProblemsEl.id = "drawer-tab-problems";
  tabProblemsEl.setAttribute("role", "tab");
  tabProblemsEl.setAttribute("aria-selected", "false");

  const problemsCountEl = document.createElement("span");
  problemsCountEl.id = "drawer-problems-count";
  problemsCountEl.hidden = true;
  tabProblemsEl.appendChild(problemsCountEl);

  const btnRunEl = document.createElement("button");
  btnRunEl.id = "btn-drawer-run";

  const btnClearEl = document.createElement("button");
  btnClearEl.id = "btn-drawer-clear";

  const btnCloseEl = document.createElement("button");
  btnCloseEl.id = "btn-drawer-close";

  const paneConsoleEl = document.createElement("div");
  paneConsoleEl.id = "drawer-pane-console";

  const consoleMetaEl = document.createElement("div");
  consoleMetaEl.id = "drawer-console-meta";
  consoleMetaEl.textContent = "Listo para ejecutar";

  const consoleListEl = document.createElement("div");
  consoleListEl.id = "drawer-console-list";
  consoleListEl.scrollTop = 0;
  consoleListEl.scrollHeight = 120;
  paneConsoleEl.append(consoleMetaEl, consoleListEl);

  const paneProblemsEl = document.createElement("div");
  paneProblemsEl.id = "drawer-pane-problems";
  paneProblemsEl.hidden = true;

  const diagEl = document.createElement("section");
  diagEl.id = "diagnostics-panel";
  diagEl.hidden = true;
  paneProblemsEl.appendChild(diagEl);

  drawerEl.append(
    resizerEl,
    tabConsoleEl,
    tabProblemsEl,
    btnRunEl,
    btnClearEl,
    btnCloseEl,
    paneConsoleEl,
    paneProblemsEl
  );
  centerPanel.appendChild(drawerEl);
  document.body.appendChild(centerPanel);

  return {
    centerPanel,
    drawerEl,
    resizerEl,
    tabConsoleEl,
    consoleBadgeEl,
    tabProblemsEl,
    problemsCountEl,
    btnRunEl,
    btnClearEl,
    btnCloseEl,
    paneConsoleEl,
    consoleMetaEl,
    consoleListEl,
    paneProblemsEl,
    diagEl
  };
}

describe("v1.8.0 — Rediseño Bento Edge C.2, Insignias 14 Lenguajes, Bottom Drawer y Limpieza", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    document.body.innerHTML = "";
    if (document.body.dataset) {
      delete document.body.dataset.bottomDrawerOpen;
    }
  });

  test("Riel izquierdo #ide-activity-rail incluye los 4 botones y .ide-topbar no tiene píldora breadcrumb", () => {
    const html = readProjectFile("index.html");

    const topbarMatch = html.match(/<header[^>]*class="[^"]*ide-topbar[^"]*"[^>]*>([\s\S]*?)<\/header>/);
    assert.ok(topbarMatch, "index.html debe contener <header class='ide-topbar ...'>");
    const topbarHtml = topbarMatch[1];

    assert.ok(topbarHtml.includes("ide-brand"), "La barra superior debe incluir .ide-brand");
    assert.ok(topbarHtml.includes('id="btn-toggle-right"'), "La barra superior debe incluir #btn-toggle-right");
    assert.ok(topbarHtml.includes('id="btn-live-preview"'), "La barra superior debe incluir #btn-live-preview");
    assert.equal(topbarHtml.includes("ide-topbar-center"), false, "La barra superior no debe incluir centro con breadcrumb");
    assert.equal(/breadcrumb|active-file-pill|topbar-file-path/i.test(topbarHtml), false, "No debe existir píldora breadcrumb en .ide-topbar");
    assert.equal(topbarHtml.includes('id="btn-toggle-left"'), false, "#btn-toggle-left debe vivir en el riel izquierdo");
    assert.equal(topbarHtml.includes('id="btn-open-github"'), false, "#btn-open-github debe vivir en el riel izquierdo");
    assert.equal(topbarHtml.includes('id="btn-open-settings"'), false, "#btn-open-settings debe vivir en el riel izquierdo");

    const railMatch = html.match(/<nav[^>]*id="ide-activity-rail"[^>]*>([\s\S]*?)<\/nav>/);
    assert.ok(railMatch, "index.html debe contener <nav id='ide-activity-rail'>");
    const railTag = railMatch[0];
    const railHtml = railMatch[1];

    assert.match(railTag, /class="[^"]*ide-rail[^"]*"/);
    assert.match(railTag, /aria-label="Navegación principal"/);

    // Verificar que el riel es el primer elemento de .ide-workspace
    const workspaceIdx = html.indexOf('class="ide-workspace"');
    const railIdx = html.indexOf('id="ide-activity-rail"');
    const explorerIdx = html.indexOf('id="panel-explorer"');
    assert.ok(workspaceIdx !== -1 && railIdx > workspaceIdx && railIdx < explorerIdx, "El riel debe ser el primer hijo de .ide-workspace");

    // Los 4 botones del riel con sus hooks exactos
    assert.ok(railHtml.includes('id="btn-toggle-left"'), "Falta #btn-toggle-left en el riel");
    assert.ok(railHtml.includes('id="btn-global-search"'), "Falta #btn-global-search en el riel");
    assert.ok(railHtml.includes('id="btn-open-github"'), "Falta #btn-open-github en el riel");
    assert.ok(railHtml.includes("gh-topbar-btn"), "#btn-open-github debe conservar la clase gh-topbar-btn");
    assert.match(
      railHtml,
      /<span[^>]*id="topbar-repo-label"[^>]*class="[^"]*visually-hidden[^"]*"[^>]*>/,
      "Debe preservar #topbar-repo-label oculto visualmente dentro del botón Git del riel"
    );
    assert.ok(railHtml.includes('id="btn-open-settings"'), "Falta #btn-open-settings anclado al pie del riel");
    assert.ok(railHtml.includes("ide-rail-bottom"), "#btn-open-settings debe vivir en el grupo inferior .ide-rail-bottom");
  });

  test("LANGUAGE_VISUAL_META y getLanguageVisualMeta cubren los 14+ lenguajes con paridad CSS y sin alterar inferFileMeta()", () => {
    const expectedIds = [
      "c",
      "cpp",
      "rust",
      "go",
      "java",
      "csharp",
      "ts",
      "tsx",
      "js",
      "jsx",
      "html",
      "css",
      "python",
      "sql",
      "markdown",
      "json",
      "image",
      "text"
    ];

    assert.equal(Object.isFrozen(LANGUAGE_VISUAL_META), true);
    assert.deepEqual(Object.keys(LANGUAGE_VISUAL_META), expectedIds);

    const tokensCss = readProjectFile("css/tokens.css");
    for (const id of expectedIds) {
      const entry = LANGUAGE_VISUAL_META[id];
      assert.equal(Object.isFrozen(entry), true, `LANGUAGE_VISUAL_META.${id} debe ser inmutable`);
      assert.equal(entry.id, id);
      assert.ok(typeof entry.label === "string" && entry.label.length > 0);
      assert.ok(typeof entry.shortBadge === "string" && entry.shortBadge.length > 0);
      assert.equal(entry.cssClass, `lang-badge-${id}`);
      assert.equal(getLanguageVisualMeta(id), entry);
      assert.ok(tokensCss.includes(`--lang-${id}:`), `css/tokens.css debe definir --lang-${id}`);
    }

    // Resolución por rutas de archivo y alias de los 14 lenguajes + jsx/tsx/image/text
    const cases = [
      ["src/main.c", "c"],
      ["include/util.h", "c"],
      ["src/engine.cpp", "cpp"],
      ["include/vec.hpp", "cpp"],
      ["src/lib.rs", "rust"],
      ["cmd/server.go", "go"],
      ["App.java", "java"],
      ["Program.cs", "csharp"],
      ["src/types.ts", "ts"],
      ["src/Card.tsx", "tsx"],
      ["src/index.js", "js"],
      ["src/module.mjs", "js"],
      ["src/Widget.jsx", "jsx"],
      ["index.html", "html"],
      ["styles/app.css", "css"],
      ["scripts/train.py", "python"],
      ["db/schema.sql", "sql"],
      ["docs/guide.md", "markdown"],
      ["package.json", "json"],
      ["assets/logo.png", "image"],
      ["assets/icon.svg", "image"],
      ["notes.txt", "text"],
      ["README", "text"],
      ["javascript", "js"],
      ["typescript", "ts"],
      ["c++", "cpp"],
      ["c#", "csharp"],
      ["py", "python"],
      ["golang", "go"],
      ["rs", "rust"]
    ];
    for (const [input, expectedId] of cases) {
      assert.equal(getLanguageVisualMeta(input).id, expectedId, `Falló resolución visual para "${input}"`);
    }

    // Fallbacks seguros
    assert.equal(getLanguageVisualMeta("").id, "text");
    assert.equal(getLanguageVisualMeta(null).id, "text");
    assert.equal(getLanguageVisualMeta(undefined).id, "text");
    assert.equal(getLanguageVisualMeta(42).id, "text");

    // Retrocompatibilidad estricta de inferFileMeta() sin cambios
    assert.deepEqual(inferFileMeta("main.c"), { lang: "c", badge: "C", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("main.cpp"), { lang: "cpp", badge: "C++", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("lib.rs"), { lang: "rust", badge: "RS", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("main.go"), { lang: "go", badge: "GO", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("App.java"), { lang: "java", badge: "JAVA", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("Program.cs"), { lang: "csharp", badge: "C#", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("app.ts"), { lang: "ts", badge: "TS", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("app.tsx"), { lang: "js", badge: "TSX", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("app.jsx"), { lang: "js", badge: "JSX", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("index.html"), { lang: "html", badge: "HTML", icon: "fileText" });
    assert.deepEqual(inferFileMeta("styles.css"), { lang: "css", badge: "CSS", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("script.py"), { lang: "python", badge: "PY", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("query.sql"), { lang: "sql", badge: "SQL", icon: "database" });
    assert.deepEqual(inferFileMeta("README.md"), { lang: "markdown", badge: "MD", icon: "fileText" });
    assert.deepEqual(inferFileMeta("data.json"), { lang: "json", badge: "JSON", icon: "fileCode" });
    assert.deepEqual(inferFileMeta("photo.png"), { lang: "image", badge: "PNG", icon: "image" });
    assert.deepEqual(inferFileMeta("notas.txt"), { lang: "text", badge: "TXT", icon: "fileText" });
  });

  test("bottomDrawer.js gestiona abrir/cerrar/alternar, eventos de consola, redacción de secretos, salto/IA, problemas y destroy()", () => {
    const dom = buildBottomDrawerDom();
    const secretGeminiKey = ["AIza", "SyBottomDrawerSecretTestKey1234567890"].join("");
    const secretGhPat = ["ghp", "_", "BottomDrawerSecretToken0123456789abcdef"].join("");
    localStorage.setItem("ide.ai.key.gemini", secretGeminiKey);

    let diagOpen = false;
    let diagOpenCalls = 0;
    let diagCloseCalls = 0;
    const mockDiagnosticsPanel = {
      isOpen: () => diagOpen,
      open: () => {
        diagOpen = true;
        diagOpenCalls += 1;
      },
      close: () => {
        diagOpen = false;
        diagCloseCalls += 1;
      }
    };

    const jumps = [];
    const aiFixes = [];
    const stateSnapshots = [];
    let runCalls = 0;
    let clearDiagCalls = 0;

    const drawer = initBottomDrawer({
      diagnosticsPanel: mockDiagnosticsPanel,
      getWorkspaceSnapshot: () => ({
        projectId: "espacio-local",
        activeFileId: "src/app.js",
        files: [
          { path: "src/app.js", content: "const x = 1;" },
          { path: "src/main.cpp", content: "int main() { return 0; }" }
        ]
      }),
      onRun: () => { runCalls += 1; },
      onClearDiagnostics: () => { clearDiagCalls += 1; },
      onOpenFileAtLine: (filePath, line, column) => { jumps.push({ filePath, line, column }); },
      onAskAiFix: (payload) => { aiFixes.push(payload); },
      onStateChange: (st) => { stateSnapshots.push(st); }
    });

    assert.equal(BOTTOM_DRAWER_HEIGHT_KEY, "ide.layout.bottomDrawerHeight");
    assert.equal(drawer.isOpen(), false);
    assert.equal(drawer.getActiveTab(), "console");
    assert.equal(dom.drawerEl.hidden, true);
    assert.equal(document.body.dataset.bottomDrawerOpen, "false");

    // 1. Eventos cuando el cajón está cerrado: meta + log normal + log con secreto
    drawer.handleConsoleEvent({ type: "meta", source: "JS", filePath: "src/app.js" });
    assert.equal(dom.consoleMetaEl.textContent, "JS · src/app.js");

    drawer.handleConsoleEvent({ type: "log", level: "log", text: `Salida con ${secretGeminiKey} y ${secretGhPat}` });
    assert.equal(dom.consoleListEl.children.length, 1);
    const firstLogText = dom.consoleListEl.children[0].textContent;
    assert.equal(firstLogText.includes(secretGeminiKey), false, "La API key guardada debe redactarse en el cajón inferior");
    assert.equal(firstLogText.includes(secretGhPat), false, "El token PAT debe redactarse en el cajón inferior");
    assert.equal(drawer.getState().unreadCount, 1);
    assert.equal(dom.consoleBadgeEl.hidden, false);
    assert.equal(dom.consoleBadgeEl.textContent, "1");

    // 2. Abrir/alternar limpia unreadCount y actualiza atributos
    assert.equal(drawer.toggle(), true);
    assert.equal(drawer.isOpen(), true);
    assert.equal(dom.drawerEl.hidden, false);
    assert.equal(document.body.dataset.bottomDrawerOpen, "true");
    assert.equal(drawer.getState().unreadCount, 0);
    assert.equal(dom.tabConsoleEl.getAttribute("aria-selected"), "true");
    assert.equal(dom.paneConsoleEl.hidden, false);
    assert.equal(dom.paneProblemsEl.hidden, true);

    // 3. Error con ubicación y botones Ir a archivo:L# + Corregir con IA
    drawer.handleConsoleEvent({
      type: "log",
      level: "error",
      filePath: "src/app.js",
      text: `ReferenceError: boom con ${secretGeminiKey} at src/app.js:14:7`
    });
    assert.equal(drawer.getState().errorCount, 1);
    assert.equal(dom.consoleBadgeEl.hidden, false);
    assert.equal(dom.consoleBadgeEl.classList.contains("is-error"), true);

    const jumpBtn = dom.consoleListEl.querySelector(".drawer-log-jump-btn");
    const aiBtn = dom.consoleListEl.querySelector(".drawer-log-ai-btn");
    assert.ok(jumpBtn, "Debe renderizar botón .drawer-log-jump-btn en errores con línea");
    assert.ok(aiBtn, "Debe renderizar botón .drawer-log-ai-btn en errores");
    assert.match(jumpBtn.textContent, /app\.js:L14/);

    jumpBtn.click();
    assert.deepEqual(jumps, [{ filePath: "src/app.js", line: 14, column: 7 }]);

    aiBtn.click();
    assert.equal(aiFixes.length, 1);
    assert.equal(aiFixes[0].filePath, "src/app.js");
    assert.equal(aiFixes[0].line, 14);
    assert.equal(aiFixes[0].message.includes(secretGeminiKey), false, "El mensaje enviado a IA debe estar redactado");

    // 4. Error sintético de compilador (prog.cpp -> fallback a src/main.cpp)
    drawer.handleConsoleEvent({
      type: "log",
      level: "stderr",
      filePath: "src/main.cpp",
      text: "prog.cpp:9:5: error: expected ';'"
    });
    const jumpBtns = dom.consoleListEl.querySelectorAll(".drawer-log-jump-btn");
    assert.equal(jumpBtns.length, 2);
    jumpBtns[1].click();
    assert.equal(jumps[1].filePath, "src/main.cpp");
    assert.equal(jumps[1].line, 9);

    // 5. Redimensionamiento por teclado persiste en storage
    dom.resizerEl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    const savedAfterUp = Number(localStorage.getItem(BOTTOM_DRAWER_HEIGHT_KEY));
    assert.equal(savedAfterUp, 234);

    // 6. Sincronización bidireccional con pestaña Problemas y diagnosticsPanel
    drawer.setProblemsCount(2, 1);
    assert.equal(dom.problemsCountEl.hidden, false);
    assert.equal(dom.problemsCountEl.textContent, "3");
    assert.equal(dom.problemsCountEl.classList.contains("has-errors"), true);

    drawer.open("problems");
    assert.equal(drawer.getActiveTab(), "problems");
    assert.equal(dom.tabProblemsEl.getAttribute("aria-selected"), "true");
    assert.equal(dom.paneConsoleEl.hidden, true);
    assert.equal(dom.paneProblemsEl.hidden, false);
    assert.equal(diagOpen, true);
    assert.equal(diagOpenCalls, 1);

    // Botón Limpiar en pestaña Problemas delega a onClearDiagnostics
    dom.btnClearEl.click();
    assert.equal(clearDiagCalls, 1);

    // Cambiar de vuelta a Consola cierra diagnosticsPanel
    drawer.open("console");
    assert.equal(diagOpen, false);
    assert.equal(diagCloseCalls, 1);

    // Botón Ejecutar y evento clear
    dom.btnRunEl.click();
    assert.equal(runCalls, 1);
    drawer.handleConsoleEvent({ type: "clear" });
    assert.equal(dom.consoleListEl.children.length, 0);
    assert.equal(drawer.getState().lineCount, 0);
    assert.equal(drawer.getState().errorCount, 0);

    // syncDiagnosticsVisibility(true/false) coordina apertura y cierre del cajón
    drawer.close();
    assert.equal(drawer.isOpen(), false);
    drawer.syncDiagnosticsVisibility(true);
    assert.equal(drawer.isOpen(), true);
    assert.equal(drawer.getActiveTab(), "problems");
    drawer.syncDiagnosticsVisibility(false);
    assert.equal(drawer.isOpen(), false);
    assert.ok(stateSnapshots.length > 0);

    // 7. destroy() limpia estado y anula listeners/eventos posteriores
    drawer.open("console");
    drawer.destroy();
    assert.equal(drawer.isOpen(), false);
    assert.equal(dom.drawerEl.hidden, true);
    assert.equal(document.body.dataset.bottomDrawerOpen, "false");

    const runBefore = runCalls;
    dom.btnRunEl.click();
    drawer.handleConsoleEvent({ type: "log", level: "log", text: "despues de destroy" });
    assert.equal(runCalls, runBefore);
    assert.equal(dom.consoleListEl.children.length, 0);
  });

  test("Estructura de menús de desborde (#btn-explorer-more / #btn-editor-more) y cajón inferior en index.html", () => {
    const html = readProjectFile("index.html");

    // Explorer overflow menu
    assert.match(
      html,
      /<button[^>]*id="btn-explorer-more"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"[^>]*aria-controls="explorer-more-menu"/
    );
    const explorerMenuMatch = html.match(/<div[^>]*id="explorer-more-menu"[^>]*>([\s\S]*?)<\/div>/);
    assert.ok(explorerMenuMatch, "Debe existir #explorer-more-menu en el Explorador");
    assert.ok(explorerMenuMatch[0].includes("hidden"), "#explorer-more-menu debe iniciar oculto");
    for (const id of [
      "btn-import-files",
      "btn-export-file",
      "btn-export-zip",
      "btn-cloud-backup",
      "btn-offline-repo",
      "btn-delete-project"
    ]) {
      assert.ok(explorerMenuMatch[1].includes(`id="${id}"`), `Falta #${id} dentro de #explorer-more-menu`);
    }

    // Explorer footer
    const footerMatch = html.match(/<footer[^>]*class="[^"]*explorer-footer[^"]*"[^>]*>([\s\S]*?)<\/footer>/);
    assert.ok(footerMatch, "Debe existir <footer class='explorer-footer'>");
    assert.ok(footerMatch[1].includes('id="explorer-autosave-status"'));
    assert.ok(footerMatch[1].includes('id="explorer-storage-status"'));

    // Editor toolbar + overflow menu
    assert.match(
      html,
      /<button[^>]*id="btn-editor-more"[^>]*aria-haspopup="menu"[^>]*aria-expanded="false"[^>]*aria-controls="editor-more-menu"/
    );
    const editorMenuMatch = html.match(/<div[^>]*id="editor-more-menu"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/div>/);
    assert.ok(editorMenuMatch, "Debe existir #editor-more-menu en la barra del editor");
    assert.ok(editorMenuMatch[0].includes("hidden"), "#editor-more-menu debe iniciar oculto");
    for (const id of [
      "btn-editor-wrap",
      "btn-editor-minimap",
      "btn-toggle-symbols",
      "btn-font-down",
      "editor-zoom-readout",
      "btn-font-up",
      "btn-drawer-menu-toggle"
    ]) {
      assert.ok(editorMenuMatch[1].includes(`id="${id}"`), `Falta #${id} dentro de #editor-more-menu`);
    }

    // Botones principales directamente visibles fuera del menú
    const toolbarMatch = html.match(/<div class="editor-toolbar-actions"[\s\S]*?<div class="ide-popover-anchor editor-more-anchor">/);
    assert.ok(toolbarMatch);
    for (const id of ["btn-editor-undo", "btn-editor-redo", "btn-editor-search", "btn-editor-format", "btn-editor-split"]) {
      assert.ok(toolbarMatch[0].includes(`id="${id}"`), `#${id} debe permanecer directamente visible en .editor-toolbar-actions`);
    }

    // Bottom drawer + diagnostics panel + status bar toggle
    const drawerIdx = html.indexOf('id="editor-bottom-drawer"');
    const problemsPaneIdx = html.indexOf('id="drawer-pane-problems"');
    const diagnosticsIdx = html.indexOf('id="diagnostics-panel"');
    const statusBarIdx = html.indexOf('id="editor-status-bar"');
    assert.ok(drawerIdx !== -1 && problemsPaneIdx > drawerIdx && diagnosticsIdx > problemsPaneIdx && statusBarIdx > diagnosticsIdx);
    assert.ok(html.includes('id="btn-toggle-console"'), "Debe existir #btn-toggle-console en la barra de estado");
    assert.ok(html.includes('id="resizer-bottom-drawer"'));
    assert.ok(html.includes('id="drawer-tab-console"'));
    assert.ok(html.includes('id="drawer-tab-problems"'));
  });

  test("livePreviewModal.js corrige el cálculo de ancho del Dock usando panel-assistant e ide-activity-rail (sin panel-ai)", () => {
    const livePreviewSrc = readProjectFile("js/ui/livePreviewModal.js");
    assert.equal(livePreviewSrc.includes('"panel-ai"'), false, "livePreviewModal.js no debe medir el ID inexistente panel-ai");
    assert.equal(livePreviewSrc.includes("'panel-ai'"), false, "livePreviewModal.js no debe medir el ID inexistente panel-ai");
    assert.ok(livePreviewSrc.includes('"panel-assistant"'), "livePreviewModal.js debe medir #panel-assistant en el cálculo de Dock");
    assert.ok(livePreviewSrc.includes('"ide-activity-rail"'), "livePreviewModal.js debe descontar el ancho de #ide-activity-rail");
  });

  test("Prevención de regresiones de código muerto, atajo Cmd/Ctrl + ` y sincronización de versión / SW", () => {
    const cRunnerSrc = readProjectFile("js/preview/cRunner.js");
    const appSrc = readProjectFile("js/app.js");
    const chatSettingsSrc = readProjectFile("js/ai/chatSettingsPanel.js");
    const credentialsStoreSrc = readProjectFile("js/ai/providers/credentialsStore.js");
    const ghSecSrc = readProjectFile("js/github/service/githubSecurityAndAuth.js");
    const ghSyncUiSrc = readProjectFile("js/github/controller/githubSyncUi.js");
    const vaultSrc = readProjectFile("js/security/keyVaultCrypto.js");
    const dbCoreSrc = readProjectFile("js/storage/db/dbCore.js");
    const previewConsoleSrc = readProjectFile("js/ui/preview/previewConsolePanel.js");
    const swSrc = readProjectFile("sw.js");

    // Código muerto eliminado
    assert.equal(cRunnerSrc.includes("btn-subtle"), false, "cRunner.js no debe usar la clase inexistente btn-subtle");
    assert.equal(appSrc.includes("selectThemeEl"), false, "app.js no debe pasar el argumento muerto selectThemeEl");
    assert.equal(chatSettingsSrc.includes("btn-copy-keys-pack"), false, "chatSettingsPanel.js no debe mantener fallback muerto btn-copy-keys-pack");

    // Exports internos innecesarios removidos (las funciones/constantes siguen existiendo internamente)
    assert.equal(/export\s+function\s+getKnownProviderIds\b/.test(credentialsStoreSrc), false);
    assert.equal(/export\s+function\s+dispatchStudioWindowEvent\b/.test(credentialsStoreSrc), false);
    assert.equal(/export\s+const\s+GITHUB_REQUEST_TIMEOUT_MS\b/.test(ghSecSrc), false);
    assert.equal(/export\s+function\s+validateGithubRouteParam\b/.test(ghSecSrc), false);
    assert.equal(/export\s+function\s+isGithubCredentialRejection403\b/.test(ghSecSrc), false);
    assert.equal(/export\s+function\s+saveCachedGithubUserLogin\b/.test(ghSecSrc), false);
    assert.equal(/export\s+function\s+createRawGithubClient\b/.test(ghSecSrc), false);
    assert.equal(/export\s+function\s+getChangeStatusMeta\b/.test(ghSyncUiSrc), false);
    assert.equal(/export\s+function\s+createDiffPreviewButton\b/.test(ghSyncUiSrc), false);
    assert.equal(/export\s+const\s+MAX_VAULT_PLAINTEXT_BYTES\b/.test(vaultSrc), false);
    assert.equal(/export\s+const\s+MAX_USER_PATH_LENGTH\b/.test(dbCoreSrc), false);
    assert.equal(/export\s+const\s+MAX_REPL_HISTORY\b/.test(previewConsoleSrc), false);

    // Sincronización de versión, SW, atajos y paleta de comandos
    assert.equal(APP_VERSION, META_APP_VERSION);
    assert.ok(
      KEYBOARD_SHORTCUTS.some((s) => s.combo === "Cmd/Ctrl + `" && /consola/i.test(s.desc)),
      "KEYBOARD_SHORTCUTS debe documentar Cmd/Ctrl + ` para consola y problemas"
    );
    assert.ok(swSrc.includes(`const SHELL_CACHE = "${SHELL_CACHE}";`));
    assert.ok(swSrc.includes('"./js/ui/bottomDrawer.js"'));
    assert.equal(swSrc.includes("self.skipWaiting()"), true);
    const installBlock = swSrc.match(/self\.addEventListener\("install"[\s\S]*?\}\);/);
    assert.ok(installBlock && !installBlock[0].includes("skipWaiting"), "sw.js nunca debe llamar skipWaiting() en install");

    let toggledDrawer = 0;
    const cmds = createCommandPaletteCommands({
      layout: {
        isZenMode: () => false,
        toggleZenMode: () => {},
        isLeftPanelOpen: () => true,
        toggleLeftPanel: () => {},
        isRightPanelOpen: () => true,
        toggleRightPanel: () => {}
      },
      getBottomDrawer: () => ({
        toggle: () => {
          toggledDrawer += 1;
          return true;
        }
      }),
      formatActiveDocument: () => {},
      getGlobalSearchModal: () => null,
      getSettingsModal: () => null,
      removeStoredValue: () => {},
      saveStoredValue: () => {}
    });
    const drawerCmd = cmds.find((c) => c.id === "toggle-bottom-drawer");
    assert.ok(drawerCmd, "La paleta de comandos debe registrar toggle-bottom-drawer");
    assert.equal(drawerCmd.shortcut, "Cmd+`");
    drawerCmd.run();
    assert.equal(toggledDrawer, 1);
  });
});
