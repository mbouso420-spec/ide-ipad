import "./setup.js";
import { describe, test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ROOT_DIR, SHELL_CACHE, WASM_RUNTIME_CACHE, APP_SHELL_URLS } from "./helpers/appMeta.js";
import { createSwHarness } from "./helpers/swHarness.js";

import { applyCachedBlobRecordToFile, cacheAndSyncGithubFile } from "../js/workspace/githubBlobCache.js";
import { initProjectModal } from "../js/ui/projectModal.js";
import { createExplorerActions } from "../js/workspace/explorerActions.js";
import { createProjectLifecycle } from "../js/workspace/projectLifecycle.js";
import { createChatMessageView } from "../js/ai/chatMessageView.js";
import { createAiApplyBridge } from "../js/workspace/aiApplyBridge.js";
import { keyboardRouter } from "../js/ui/keyboardRouter.js";

import { replaceInProjectFiles } from "../js/search/projectSearch.js";
import { buildStandaloneJsPreview, buildStandaloneTsPreview } from "../js/preview/html/standalonePreviews.js";
import { injectInteractiveInputGuard, parseGccErrors } from "../js/preview/c/cInputGuard.js";
import { buildStandalonePythonPreview, collectPythonProjectFiles } from "../js/preview/pythonRunner.js";
import { parseConsoleErrorLocation } from "../js/preview/consoleErrorParser.js";
import {
  PROJECT_TEMPLATES,
  createLocalProject,
  deleteProject,
  deleteProjectEntry,
  getProjectEntries,
  hydrateLazyGithubProject,
  upsertEntry
} from "../js/storage/workspaceDb.js";

const createdProjectIds = [];

describe("Cobertura directa de módulos UI/workspace (sin tests previos)", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    keyboardRouter.modalStack = [];
    document.body.children = [];
  });

  afterEach(async () => {
    while (createdProjectIds.length > 0) {
      const id = createdProjectIds.pop();
      await deleteProject(id).catch(() => {});
    }
  });

  test("githubBlobCache: reconcilia registros de texto, binarios, tombstones y fallback remoto", async () => {
    // 1. Registro de texto guardado
    const txtFile = { path: "src/app.js", contentLoaded: false, content: "", baseContent: "" };
    const txtRes = await cacheAndSyncGithubFile({
      projectId: "p1",
      fileObj: txtFile,
      remotePayload: "console.log(1);",
      blobSha: "sha-1",
      cacheFn: async (_pid, _path, payload, sha) => ({
        isBinary: false,
        content: payload,
        baseContent: payload,
        blobSha: sha,
        contentLoaded: true
      })
    });
    assert.equal(txtRes.deleted, false);
    assert.equal(txtFile.content, "console.log(1);");
    assert.equal(txtFile.baseContent, "console.log(1);");
    assert.equal(txtFile.blobSha, "sha-1");
    assert.equal(txtFile.contentLoaded, true);

    // 2. Registro binario guardado
    const binFile = { path: "img/logo.png", contentLoaded: false };
    await cacheAndSyncGithubFile({
      projectId: "p1",
      fileObj: binFile,
      remotePayload: { isBinary: true, base64: "AQID" },
      blobSha: "sha-bin",
      cacheFn: async () => ({
        isBinary: true,
        base64: "AQID",
        baseBase64: "AQID",
        blobSha: "sha-bin",
        contentLoaded: true
      })
    });
    assert.equal(binFile.isBinary, true);
    assert.equal(binFile.content, "");
    assert.equal(binFile.base64, "AQID");
    assert.equal(binFile.baseBase64, "AQID");

    // 3. Tombstone eliminado
    const delFile = { path: "old.txt", content: "prev" };
    const delRes = applyCachedBlobRecordToFile(delFile, { deleted: true, content: "", isBinary: false }, "remote");
    assert.equal(delRes.deleted, true);
    assert.equal(delFile.deleted, true);
    assert.equal(delFile.content, "");

    // 4. Fallback si saved es null
    const fbFile = { path: "fb.js", contentLoaded: false };
    applyCachedBlobRecordToFile(fbFile, null, "const ok = true;");
    assert.equal(fbFile.contentLoaded, true);
    assert.equal(fbFile.content, "const ok = true;");
    assert.equal(fbFile.isBinary, false);
  });

  test("projectModal: renderiza plantillas, permite seleccionar, valida nombre vacío, envía y destruye limpio", async () => {
    const dialog = document.createElement("dialog");
    dialog.id = "project-template-dialog";
    dialog.open = false;
    dialog.showModal = function () { this.open = true; };
    dialog.close = function () { this.open = false; };

    const form = document.createElement("form");
    form.id = "project-template-form";
    const nameInput = document.createElement("input");
    nameInput.id = "project-template-name";
    const grid = document.createElement("div");
    grid.id = "project-template-grid";
    const closeBtn = document.createElement("button");
    closeBtn.id = "btn-close-project-template";
    const cancelBtn = document.createElement("button");
    cancelBtn.id = "btn-cancel-project-template";
    const submitBtn = document.createElement("button");
    submitBtn.id = "btn-submit-project-template";

    form.append(nameInput, grid, closeBtn, cancelBtn, submitBtn);
    dialog.appendChild(form);
    document.body.appendChild(dialog);

    const createdCalls = [];
    const modal = initProjectModal({
      onCreateProject: async (name, tplId) => {
        createdCalls.push({ name, tplId });
      }
    });

    modal.open();
    assert.equal(dialog.open, true);
    assert.equal(grid.children.length, PROJECT_TEMPLATES.length);

    // Enviar vacío no crea proyecto
    nameInput.value = "   ";
    form.dispatchEvent({ type: "submit", preventDefault() {} });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(createdCalls.length, 0);

    // Seleccionar segunda plantilla y enviar
    const secondCard = grid.children[1];
    assert.ok(secondCard);
    secondCard.click();
    assert.equal(secondCard.getAttribute("aria-checked"), "true");

    nameInput.value = "MiProyecto";
    form.dispatchEvent({ type: "submit", preventDefault() {} });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(createdCalls, [{ name: "MiProyecto", tplId: secondCard.dataset.templateId }]);
    assert.equal(dialog.open, false);

    modal.destroy();
    assert.equal(keyboardRouter.modalStack.length, 0);
  });

  test("explorerActions: onCreateEntry crea archivo con plantilla y onSaveRepoOffline no marca offline ante fallo parcial", async () => {
    const localProj = await createLocalProject("ExplorerActionsQA", "web");
    createdProjectIds.push(localProj.id);

    let files = [];
    let statusMsg = "";
    let openedPath = null;
    const reload = async () => {
      files = (await getProjectEntries(localProj.id)).filter((e) => !e.isFolder).map((e) => ({ ...e, id: e.path }));
    };
    const explorerMock = {
      setAutosaveStatus: (m) => { statusMsg = m; },
      setOfflineRepoState: () => {}
    };

    const actions = createExplorerActions({
      getActiveProject: () => localProj,
      getFilesOnly: () => files,
      getOpenTabIds: () => [],
      setOpenTabIds: () => {},
      getActiveFileId: () => null,
      setActiveFileId: () => {},
      setProjects: () => {},
      autosaveManager: { flushPendingSaves: async () => {} },
      githubLazySync: {
        ensureFileContentLoaded: async () => { throw new Error("sin red"); },
        syncOfflineButtonState: () => {},
        hydrateOfflineRepo: async () => {}
      },
      tabManager: { persistSessionTabs: () => {} },
      editor: { dropFileState: () => {} },
      getSplitController: () => null,
      getExplorer: () => explorerMock,
      getGithub: () => ({ syncPendingChangesBadge: () => {}, refreshTopbarBadge: () => {}, openModal: () => {} }),
      reloadProjectEntries: reload,
      openOrFocusFile: async (p) => { openedPath = p; },
      renderWorkspaceView: () => {}
    });

    await actions.onCreateEntry("nuevo.py", false);
    assert.equal(openedPath, "nuevo.py");
    const createdPy = files.find((f) => f.path === "nuevo.py");
    assert.ok(createdPy && createdPy.content.includes("def principal():"));
    assert.match(statusMsg, /guardado/i);

    // Probar que onSaveRepoOffline no marca offlineCached si un archivo sigue pendiente
    const ghProj = await hydrateLazyGithubProject({
      owner: "qa",
      repo: "offline-guard",
      branch: "main",
      commitSha: "c1",
      entries: [
        { path: "a.js", isFolder: false, blobSha: "b1", contentLoaded: false }
      ]
    });
    createdProjectIds.push(ghProj.id);
    const pendingFile = { id: "a.js", path: "a.js", blobSha: "b1", contentLoaded: false };
    let offlineMarked = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error("offline"); };
    try {
      const ghActions = createExplorerActions({
        getActiveProject: () => ghProj,
        getFilesOnly: () => [pendingFile],
        getOpenTabIds: () => [],
        setOpenTabIds: () => {},
        getActiveFileId: () => null,
        setActiveFileId: () => {},
        setProjects: () => {},
        autosaveManager: { flushPendingSaves: async () => {} },
        githubLazySync: {
          ensureFileContentLoaded: async () => { throw new Error("sin red"); },
          ensureFilesLoaded: async () => ({ loadedCount: 0, persistedAll: false, failedPersistCount: 1 }),
          hasMemoryOnlyFiles: () => true,
          isFileOfflinePending: () => true,
          syncOfflineButtonState: () => { offlineMarked = false; }
        },
        tabManager: { persistSessionTabs: () => {} },
        editor: { dropFileState: () => {} },
        getSplitController: () => null,
        getExplorer: () => explorerMock,
        getGithub: () => ({ syncPendingChangesBadge: () => {}, refreshTopbarBadge: () => {} }),
        reloadProjectEntries: async () => {},
        openOrFocusFile: async () => {},
        renderWorkspaceView: () => {}
      });
      await ghActions.onSaveRepoOffline();
      assert.equal(offlineMarked, false);
      assert.match(statusMsg, /incompleta/i);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  test("projectLifecycle: isFileDirtyForProject, createNewLocalProject y formatActiveDocument", async () => {
    let projects = [];
    let activeProject = null;
    let treeEntries = [];
    let filesOnly = [];
    let openTabIds = [];
    let activeFileId = null;
    let editorVal = "function foo(){return 1;}";

    const lifecycle = createProjectLifecycle({
      getProjects: () => projects,
      setProjects: (p) => { projects = p; },
      getActiveProject: () => activeProject,
      setActiveProject: (p) => { activeProject = p; },
      getTreeEntries: () => treeEntries,
      setTreeEntries: (e) => { treeEntries = e; },
      getFilesOnly: () => filesOnly,
      setFilesOnly: (f) => { filesOnly = f; },
      getOpenTabIds: () => openTabIds,
      setOpenTabIds: (t) => { openTabIds = t; },
      getActiveFileId: () => activeFileId,
      setActiveFileId: (id) => { activeFileId = id; },
      isAppDestroyed: () => false,
      editorMountEl: document.createElement("div"),
      emptyStateEl: document.createElement("div"),
      autosaveManager: {
        flushPendingSaves: async () => {},
        scheduleSave: () => {},
        clearPending: () => {}
      },
      githubLazySync: {
        ensureFileContentLoaded: async () => {},
        syncOfflineButtonState: () => {},
        cancelPendingLoads: () => {},
        cancelPreviewPreload: () => {},
        markOfflineReady: async () => {}
      },
      tabManager: {
        persistSessionTabs: () => {},
        restoreTabsForProject: () => [],
        renderTabs: () => {}
      },
      editor: {
        getValue: () => editorVal,
        setValue: (v) => { editorVal = v; },
        openFile: () => {},
        replaceDocumentContent: (v) => { editorVal = v; },
        clear: () => {},
        dropFileState: () => {},
        refreshTheme: () => {}
      },
      getSplitController: () => null,
      binaryPreview: { hide: () => {}, show: () => {} },
      symbolBar: { setLanguage: () => {}, update: () => {} },
      getStatusBar: () => ({
        updateStatusBar: () => {},
        updateAssistantContextLabel: () => {},
        setEditorToolbarDisabled: () => {},
        setDiagnosticsCount: () => {}
      }),
      getDiagnosticsPanel: () => ({ update: () => {} }),
      layout: { isZenMode: () => false },
      getExplorer: () => ({
        setProjects: () => {},
        setTree: () => {},
        setActiveFile: () => {},
        setAutosaveStatus: () => {},
        render: () => {}
      }),
      getChat: () => ({ notifyWorkspaceChanged: () => {} }),
      getGithub: () => ({ syncPendingChangesBadge: () => {}, refreshTopbarBadge: () => {}, notifyProjectChanged: () => {} })
    });

    await lifecycle.createNewLocalProject("LifecycleQA", "web");
    assert.ok(activeProject);
    createdProjectIds.push(activeProject.id);
    assert.equal(activeProject.name, "LifecycleQA");
    assert.ok(filesOnly.length > 0);

    // En proyecto local un archivo no se marca dirty git
    assert.equal(lifecycle.isFileDirtyForProject({ contentLoaded: true, content: "a", baseContent: "b" }), false);

    // En proyecto GitHub sí detecta cambios locales y archivos no trackeados
    activeProject = { id: "gh-1", kind: "github" };
    assert.equal(lifecycle.isFileDirtyForProject({ contentLoaded: false, trackedInGithub: false }), false);
    assert.equal(lifecycle.isFileDirtyForProject({ contentLoaded: true, trackedInGithub: false, content: "", baseContent: "" }), true);
    assert.equal(lifecycle.isFileDirtyForProject({ contentLoaded: true, trackedInGithub: true, content: "x", baseContent: "y" }), true);
    assert.equal(lifecycle.isFileDirtyForProject({ contentLoaded: true, trackedInGithub: true, content: "x", baseContent: "x" }), false);
  });

  test("chatMessageView: renderThreadsBar, renderConversation, appendErrorBanner y destroy", () => {
    const panel = document.createElement("div");
    panel.insertBefore = (node, ref) => {
      node.parentElement = panel;
      const idx = panel.children.indexOf(ref);
      if (idx === -1) panel.children.push(node);
      else panel.children.splice(idx, 0, node);
      return node;
    };
    const scrollBody = document.createElement("div");
    const streamContainer = document.createElement("div");
    scrollBody.appendChild(streamContainer);
    panel.appendChild(scrollBody);

    const view = createChatMessageView({
      streamContainer,
      scrollBody,
      promptInput: document.createElement("textarea"),
      composerForm: document.createElement("form"),
      getSelectionSnapshot: () => ({ text: "" }),
      getCurrentStreamStatus: () => null,
      onInsertAtCursor: () => {},
      onReplaceSelection: () => {},
      onApplyWholeFile: () => {},
      onApplyToFile: () => {},
      onApplyMultiFile: () => {},
      onAfterTurnDomChange: () => {},
      onSelectThread: () => {},
      onCreateThread: () => {},
      onRenameThread: () => {},
      onDeleteThread: () => {}
    });

    view.renderThreadsBar(
      [
        { id: "t1", title: "Hilo principal", messages: [] },
        { id: "t2", title: "Debug CSS", messages: [] }
      ],
      "t1"
    );
    const bar = panel.querySelector("#chat-threads-bar");
    assert.ok(bar, "Debe montar la barra de hilos de chat");

    view.renderConversation([
      { role: "user", content: "Explicame closures" },
      { role: "assistant", content: "Un closure captura su ámbito léxico.\n```js\nconst f = () => 1;\n```" }
    ]);
    assert.equal(streamContainer.children.length, 2);

    view.appendErrorBanner("Error de cuota temporal");
    assert.equal(streamContainer.children.length, 3);

    view.destroy();
    assert.equal(panel.querySelector("#chat-threads-bar"), null);
  });
});

describe("Consistencia legal, SEO y manifiesto PWA (legal.html, llms.txt, robots.txt, sitemap.xml, manifest.json)", () => {
  test("legal.html mantiene CSP estricta sin scripts/fuentes externas y cláusulas Ley 25.326 + resumen EN", () => {
    const legal = fs.readFileSync(path.join(ROOT_DIR, "legal.html"), "utf8");
    assert.match(legal, /default-src 'none'/i);
    assert.equal(/<script\b/i.test(legal), false, "legal.html no debe cargar ni ejecutar JavaScript");
    assert.equal(/(?:href|src)=["']https?:\/\/fonts\.(?:googleapis|gstatic)\.com/i.test(legal), false, "legal.html no debe cargar Google Fonts remoto");
    assert.match(legal, /25\.326/);
    assert.match(legal, /10\/2008/);
    assert.match(legal, /id="en"|English/i);
    assert.match(legal, /SECURITY\.md/);
  });

  test("llms.txt, robots.txt, sitemap.xml y manifest.json son consistentes y apuntan a recursos existentes", () => {
    const llms = fs.readFileSync(path.join(ROOT_DIR, "llms.txt"), "utf8");
    const robots = fs.readFileSync(path.join(ROOT_DIR, "robots.txt"), "utf8");
    const sitemap = fs.readFileSync(path.join(ROOT_DIR, "sitemap.xml"), "utf8");
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "manifest.json"), "utf8"));

    assert.match(llms, /Studio IDE/);
    assert.match(llms, /legal\.html/);
    assert.match(robots, /Sitemap:\s*https:\/\/mbouso420-spec\.github\.io\/ide-ipad\/sitemap\.xml/);
    assert.match(sitemap, /https:\/\/mbouso420-spec\.github\.io\/ide-ipad\/legal\.html/);

    assert.equal(manifest.display, "standalone");
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 4);
    for (const icon of manifest.icons) {
      const iconPath = path.join(ROOT_DIR, icon.src.replace(/^\.\//, ""));
      assert.equal(fs.existsSync(iconPath), true, `Falta icono del manifiesto: ${icon.src}`);
    }
    assert.ok(Array.isArray(manifest.screenshots) && manifest.screenshots.length >= 1);
    for (const shot of manifest.screenshots) {
      const shotPath = path.join(ROOT_DIR, shot.src.replace(/^\.\//, ""));
      assert.equal(fs.existsSync(shotPath), true, `Falta captura del manifiesto: ${shot.src}`);
    }
    if (Array.isArray(manifest.shortcuts)) {
      for (const shortcut of manifest.shortcuts) {
        for (const scIcon of shortcut.icons || []) {
          const scIconPath = path.join(ROOT_DIR, scIcon.src.replace(/^\.\//, ""));
          assert.equal(fs.existsSync(scIconPath), true, `Falta icono de shortcut: ${scIcon.src}`);
        }
      }
    }
  });
});

describe("Regresiones de la hoja de ruta v1.10", () => {
  test("projectSearch: reemplazo con regex de match vacío ('foo|') no corrompe el archivo", () => {
    const files = [{ id: "a.txt", path: "a.txt", content: "foo bar" }];
    const result = replaceInProjectFiles(files, "foo|", "X", { isRegex: true, caseSensitive: false });
    assert.equal(result.totalReplacements, 1);
    assert.equal(result.changes[0].newContent, "X bar", "No debe insertar 'X' en posiciones vacías entre cada carácter");
  });

  test("standalonePreviews: JSX standalone y strictOffline aplican CSP estricta", () => {
    const jsxHtml = buildStandaloneJsPreview(
      { path: "App.jsx", shortName: "App.jsx", content: "console.log('JSX_OK');" },
      (code) => code,
      { strictOffline: true }
    );
    assert.match(jsxHtml, /Content-Security-Policy/i);
    assert.match(jsxHtml, /default-src 'none'/i);
    assert.match(jsxHtml, /connect-src data: blob:/i);

    const tsHtml = buildStandaloneTsPreview(
      { path: "App.tsx", shortName: "App.tsx", content: "console.log('TSX_OK');" },
      (code) => code,
      { strictOffline: true }
    );
    assert.match(tsHtml, /default-src 'none'/i);
    assert.match(tsHtml, /connect-src data: blob:/i);
  });

  test("cInputGuard: des-enmascara __studio_fscanf/__studio_getc y oculta solo __studio_wait_for_input", () => {
    const src = `#include <stdio.h>\nint __studio_stdin_guard = 7;\nint main(void) { printf("%d", __studio_stdin_guard); return 0; }`;
    const guarded = injectInteractiveInputGuard(src, "main.c", true);
    assert.equal(typeof guarded, "string");
    assert.ok(guarded.includes("main"));

    const gccOutput = [
      "main.c:12:5: error: too few arguments to function '__studio_fscanf'",
      "main.c:18:9: warning: implicit declaration of function '__studio_getc'",
      "main.c:25:1: warning: unused function '__studio_wait_for_input'"
    ].join("\n");
    const parsed = parseGccErrors(gccOutput);
    assert.equal(parsed.length, 2, "Debe preservar errores reales sobre wrappers y ocultar solo __studio_wait_for_input");
    assert.match(parsed[0].message, /\bfscanf\b/);
    assert.doesNotMatch(parsed[0].message, /__studio_fscanf/);
    assert.match(parsed[1].message, /\bgetc\b/);
    assert.doesNotMatch(parsed[1].message, /__studio_getc/);
  });

  test("pythonRunner: preserva archivos con doble punto ('datos..v2.csv') y soporta SystemExit limpio", () => {
    const collected = collectPythonProjectFiles(
      [
        { path: "main.py", content: "import sys\nsys.exit(1)" },
        { path: "datos..v2.csv", content: "a,b\n1,2" }
      ],
      "main.py",
      ""
    );
    assert.ok(
      collected.modules.some((f) => f.relPath === "datos..v2.csv" || f.path === "datos..v2.csv"),
      "datos..v2.csv no debe ser rechazado como path traversal"
    );
    const pyHtml = buildStandalonePythonPreview(
      { path: "main.py", shortName: "main.py", content: "raise SystemExit(1)" },
      [{ path: "datos..v2.csv", content: "a,b\n1,2" }],
      ""
    );
    assert.match(pyHtml, /SystemExit/);
  });

  test("consoleErrorParser: extrae línea y columna desde mensajes en español (JS y Python)", () => {
    const parsedEs = parseConsoleErrorLocation("Error de sintaxis en main.js línea 12, columna 4", "app.js");
    assert.ok(parsedEs);
    assert.equal(parsedEs.line, 12);
    assert.equal(parsedEs.column, 4);

    const parsedPyEs = parseConsoleErrorLocation('Archivo "main.py", línea 12, en <module>\nNameError: name x is not defined', "app.py");
    assert.ok(parsedPyEs);
    assert.equal(parsedPyEs.filePath, "main.py");
    assert.equal(parsedPyEs.line, 12);
  });

  test("sw.js: declara WASM_RUNTIME_CACHE separado e incluye legal.html y llms.txt offline", async () => {
    assert.equal(WASM_RUNTIME_CACHE, "studio-ide-wasm-v1");
    assert.ok(APP_SHELL_URLS.includes("./legal.html"), "legal.html debe estar en APP_SHELL_URLS");
    assert.ok(APP_SHELL_URLS.includes("./llms.txt"), "llms.txt debe estar en APP_SHELL_URLS");

    const harness = createSwHarness({
      rootDir: ROOT_DIR,
      origin: "https://ide.local",
      normalizeRelativeKeys: true,
      fetch: async () => {
        throw new Error("offline");
      }
    });
    const shellCache = await harness.sandbox.caches.open(SHELL_CACHE);
    await shellCache.put("./legal.html", new harness.sandbox.Response("<html>LEGAL_OFFLINE</html>", { status: 200 }));
    await shellCache.put("./index.html", new harness.sandbox.Response("<html>IDE_OFFLINE</html>", { status: 200 }));

    const legalRes = await harness.triggerFetch({
      method: "GET",
      mode: "navigate",
      url: "https://ide.local/legal.html"
    }).responsePromise;
    assert.equal(await legalRes.text(), "<html>LEGAL_OFFLINE</html>");
  });

  test("aiApplyBridge: onApplyToFile hidrata archivo lazy antes del snapshot, undo restaura contenido real e inferFallbackFilename cubre 14 lenguajes", async () => {
    const proj = await createLocalProject("AiBridgeLazyQA", "web");
    try {
      const originalRemoteContent = "const originalRemoto = 123;\n";
      await upsertEntry(proj.id, "lazy.js", { isFolder: false, content: "" });

      let editorValue = "";
      let activeFileId = null;
      let ensureLoadedCalls = 0;
      const files = [{ id: "lazy.js", path: "lazy.js", shortName: "lazy.js", lang: "js", content: "", contentLoaded: false }];

      const bridge = createAiApplyBridge({
        getActiveProject: () => proj,
        getFilesOnly: () => files,
        getActiveFileId: () => activeFileId,
        getActiveSelection: () => ({ cursorLine: 1, from: 0, to: 0, text: "" }),
        editor: {
          getValue: () => editorValue,
          replaceEntireDocument: (v) => { editorValue = v; },
          dropFileState: () => {},
          getSelectionInfo: () => ({ from: 0, to: 0, text: "" }),
          replaceSelection: () => {},
          insertAtCursor: () => {}
        },
        autosaveManager: {
          scheduleAutosave: () => {},
          clearTimersForProject: () => {},
          flushPendingSaves: async () => {}
        },
        githubLazySync: {
          ensureFilesLoaded: async (targets) => {
            ensureLoadedCalls += 1;
            for (const item of targets) {
              item.content = originalRemoteContent;
              item.contentLoaded = true;
            }
            await upsertEntry(proj.id, "lazy.js", { isFolder: false, content: originalRemoteContent });
            return { loadedCount: targets.length, persistedAll: true, failedPersistCount: 0 };
          }
        },
        tabManager: { renderTabs: () => {} },
        getSplitController: () => null,
        diffModal: {
          openMultiFileApplyDiff: ({ files: diffFiles, onConfirm }) => {
            onConfirm(diffFiles);
          }
        },
        layout: { closeRightOnCompactAction: () => {} },
        getExplorer: () => ({ setAutosaveStatus: () => {} }),
        getGithub: () => ({ syncPendingChangesBadge: () => {}, refreshTopbarBadge: async () => {} }),
        openOrFocusFile: async (id) => {
          activeFileId = id;
          const found = files.find((f) => f.id === id);
          editorValue = found?.content ?? "";
        },
        reloadProjectEntries: async () => {
          const rows = await getProjectEntries(proj.id);
          files.splice(
            0,
            files.length,
            ...rows
              .filter((r) => !r.isFolder)
              .map((r) => ({ ...r, id: r.path, shortName: r.path.split("/").pop() || r.path }))
          );
        },
        renderWorkspaceView: () => {}
      });

      const applied = await bridge.onApplyToFile("lazy.js", "const nuevo = 999;\n", "js");
      assert.equal(applied, true);
      assert.equal(ensureLoadedCalls, 1, "Debe hidratar el archivo lazy antes de capturar el snapshot");
      assert.equal(editorValue, "const nuevo = 999;\n");

      const undone = await bridge.undoLastAiApply();
      assert.equal(undone, true);
      assert.equal(editorValue, originalRemoteContent, "undoLastAiApply debe restaurar el contenido hidratado real y nunca ''");
      const dbEntriesAfterUndo = await getProjectEntries(proj.id);
      assert.equal(dbEntriesAfterUndo.find((e) => e.path === "lazy.js")?.content, originalRemoteContent);

      // Verificar inferFallbackFilename para los 14 lenguajes soportados vía ensureAnOpenFile
      const expectedFallbacks = [
        ["c", "main.c"],
        ["cpp", "main.cpp"],
        ["rust", "main.rs"],
        ["go", "main.go"],
        ["java", "Main.java"],
        ["cs", "Program.cs"],
        ["ts", "app.ts"],
        ["tsx", "App.tsx"],
        ["jsx", "App.jsx"],
        ["js", "app.js"],
        ["html", "index.html"],
        ["css", "styles.css"],
        ["python", "main.py"],
        ["sql", "consulta.sql"],
        ["markdown", "README.md"],
        ["json", "datos.json"]
      ];
      for (const [langKey, expectedFile] of expectedFallbacks) {
        const emptyProj = await createLocalProject(`Fallback_${langKey}`, "web");
        try {
          const seededRows = await getProjectEntries(emptyProj.id);
          for (const row of seededRows) {
            await deleteProjectEntry(emptyProj.id, row.path, false);
          }
          let opened = null;
          let emptyFiles = [];
          const langBridge = createAiApplyBridge({
            getActiveProject: () => emptyProj,
            getFilesOnly: () => emptyFiles,
            getActiveFileId: () => null,
            editor: { dropFileState: () => {} },
            autosaveManager: { clearTimersForProject: () => {}, scheduleAutosave: () => {} },
            githubLazySync: { ensureFilesLoaded: async () => ({ loadedCount: 0, persistedAll: true }) },
            tabManager: { renderTabs: () => {} },
            getSplitController: () => null,
            layout: { closeRightOnCompactAction: () => {} },
            getExplorer: () => ({ setAutosaveStatus: () => {} }),
            getGithub: () => ({ refreshTopbarBadge: async () => {} }),
            openOrFocusFile: async (id) => { opened = id; },
            reloadProjectEntries: async () => {
              const rows = await getProjectEntries(emptyProj.id);
              emptyFiles = rows.filter((r) => !r.isFolder).map((r) => ({ ...r, id: r.path }));
            }
          });
          await langBridge.ensureAnOpenFile(langKey);
          assert.equal(opened, expectedFile, `inferFallbackFilename('${langKey}') debe crear '${expectedFile}'`);
        } finally {
          await deleteProject(emptyProj.id).catch(() => {});
        }
      }
    } finally {
      await deleteProject(proj.id).catch(() => {});
    }
  });
});
