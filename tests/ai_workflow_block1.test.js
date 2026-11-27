import { describe, test } from "node:test";
import assert from "node:assert/strict";
import "./setup.js";

import { createChatPromptContext } from "../js/ai/chatPromptContext.js";
import { initChatController } from "../js/ai/chatController.js";
import { createAiApplyBridge } from "../js/workspace/aiApplyBridge.js";
import {
  createLocalProject,
  getProjectEntries,
  upsertEntry
} from "../js/storage/workspaceDb.js";

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Bloque 1 — Preload de archivos relacionados de GitHub en el chat", () => {
  test("renderiza chip .is-preload-related en #chat-extra-tabs aunque otherOpenFiles esté vacío, precarga en paralelo y muestra aviso", async () => {
    const extraTabsBar = document.createElement("div");
    extraTabsBar.id = "chat-extra-tabs";
    extraTabsBar.hidden = true;
    const tokenCounterEl = document.createElement("span");

    const htmlFile = {
      id: "index.html",
      path: "index.html",
      shortName: "index.html",
      lang: "html",
      isBinary: false,
      contentLoaded: true,
      content: [
        '<link rel="stylesheet" href="./styles.css">',
        '<script type="module" src="./app.js"></script>',
        '<img src="./logo.png">'
      ].join("\n")
    };
    const cssLazy = {
      id: "styles.css",
      path: "styles.css",
      shortName: "styles.css",
      lang: "css",
      isBinary: false,
      contentLoaded: false,
      content: ""
    };
    const jsLazy = {
      id: "app.js",
      path: "app.js",
      shortName: "app.js",
      lang: "js",
      isBinary: false,
      contentLoaded: false,
      content: ""
    };
    const binaryImg = {
      id: "logo.png",
      path: "logo.png",
      shortName: "logo.png",
      lang: "binary",
      isBinary: true,
      contentLoaded: false,
      content: ""
    };

    const snapshot = {
      activeFile: htmlFile,
      otherOpenFiles: [],
      projectFiles: [htmlFile, cssLazy, jsLazy],
      allProjectEntries: [htmlFile, cssLazy, jsLazy, binaryImg]
    };

    const resolvedIds = [];
    const ctx = createChatPromptContext({
      extraTabsBar,
      promptInput: null,
      composerForm: null,
      tokenCounterEl,
      getContextSnapshot: () => snapshot,
      getTokenContextSnapshot: () => snapshot,
      async onResolveFileContent(fileId) {
        resolvedIds.push(fileId);
        const target = snapshot.projectFiles.find((f) => f.id === fileId);
        if (target) {
          target.contentLoaded = true;
          target.content = `/* loaded ${fileId} */`;
          return { path: target.path, lang: target.lang, content: target.content };
        }
        return null;
      },
      getActiveProviderId: () => "gemini",
      getActiveModelId: () => "gemini-2.5-flash",
      hasActiveApiKey: () => true,
      isDestroyed: () => false,
      isPanelVisible: () => true
    });

    ctx.renderExtraTabChips(snapshot);
    assert.equal(extraTabsBar.hidden, false);

    const preloadBtn = extraTabsBar.querySelector(".context-chip.is-preload-related");
    assert.ok(preloadBtn, "Debe renderizar el chip de precarga de relacionados");
    assert.match(preloadBtn.innerHTML, /Cargar 2 relacionados/);

    preloadBtn.click();
    assert.equal(preloadBtn.disabled, true, "Debe deshabilitar el chip mientras carga");

    await flushMicrotasks();

    assert.deepEqual(resolvedIds.sort(), ["app.js", "styles.css"]);
    assert.equal(cssLazy.contentLoaded, true);
    assert.equal(jsLazy.contentLoaded, true);
    assert.equal(extraTabsBar.querySelector(".context-chip.is-preload-related"), null);

    const warn = extraTabsBar.querySelector(".chat-extra-limit-warn");
    assert.ok(warn, "Debe mostrar el aviso tras precargar");
    assert.equal(warn.textContent, "2 archivos relacionados cargados");

    ctx.destroy();
  });

  test("limita a 5 relacionados por clic y muestra aviso de error si ninguno pudo cargarse", async () => {
    const extraTabsBar = document.createElement("div");
    extraTabsBar.hidden = true;

    const imports = [];
    const lazyFiles = [];
    for (let i = 1; i <= 7; i += 1) {
      imports.push(`import "./m${i}.js";`);
      lazyFiles.push({
        id: `m${i}.js`,
        path: `m${i}.js`,
        shortName: `m${i}.js`,
        lang: "js",
        isBinary: false,
        contentLoaded: false,
        content: ""
      });
    }
    const entryFile = {
      id: "main.js",
      path: "main.js",
      shortName: "main.js",
      lang: "js",
      isBinary: false,
      contentLoaded: true,
      content: imports.join("\n")
    };
    const snapshot = {
      activeFile: entryFile,
      otherOpenFiles: [],
      projectFiles: [entryFile, ...lazyFiles],
      allProjectEntries: [entryFile, ...lazyFiles]
    };

    const attempted = [];
    const ctx = createChatPromptContext({
      extraTabsBar,
      promptInput: null,
      composerForm: null,
      tokenCounterEl: null,
      getContextSnapshot: () => snapshot,
      getTokenContextSnapshot: () => snapshot,
      async onResolveFileContent(fileId) {
        attempted.push(fileId);
        return null;
      },
      getActiveProviderId: () => "gemini",
      getActiveModelId: () => "gemini-2.5-flash",
      hasActiveApiKey: () => true,
      isDestroyed: () => false,
      isPanelVisible: () => true
    });

    ctx.renderExtraTabChips(snapshot);
    const preloadBtn = extraTabsBar.querySelector(".context-chip.is-preload-related");
    assert.ok(preloadBtn);
    assert.match(preloadBtn.innerHTML, /Cargar 5 relacionados/);

    preloadBtn.click();
    await flushMicrotasks();

    assert.equal(attempted.length, 5);
    const warn = extraTabsBar.querySelector(".chat-extra-limit-warn");
    assert.ok(warn);
    assert.match(warn.textContent, /No se pudieron cargar/);

    ctx.destroy();
  });
});

describe("Bloque 2 — aiApplyBridge: snapshot y Deshacer último cambio IA", () => {
  async function buildBridgeHarness() {
    const projectA = await createLocalProject("AI Undo Test A", "blank");
    const projectB = await createLocalProject("AI Undo Test B", "blank");
    await upsertEntry(projectA.id, "src/app.js", {
      isFolder: false,
      content: "const v = 1;\n",
      allowOverwrite: true
    });

    let activeProject = projectA;
    let filesOnly = [];
    let activeFileId = "src/app.js";
    let editorDoc = "const v = 1;\n";
    let stateChangeCount = 0;
    let githubBadgeRefreshes = 0;
    let tabRenders = 0;
    let workspaceRenders = 0;
    let lastStatus = "";

    const reloadProjectEntries = async () => {
      const entries = await getProjectEntries(activeProject.id);
      filesOnly = entries
        .filter((e) => !e.isFolder)
        .map((e) => ({
          ...e,
          id: e.path,
          shortName: e.path.split("/").pop() || e.path
        }));
    };
    await reloadProjectEntries();

    let pendingSingleConfirm = null;
    let pendingMultiConfirm = null;
    let multiOpenedResolve = null;
    const waitForMultiDiffOpened = () =>
      new Promise((resolve) => {
        if (pendingMultiConfirm) {
          resolve();
          return;
        }
        multiOpenedResolve = resolve;
      });

    const bridge = createAiApplyBridge({
      getActiveProject: () => activeProject,
      getFilesOnly: () => filesOnly,
      getActiveFileId: () => activeFileId,
      getActiveSelection: () => ({ text: "", lineCount: 0, cursorLine: 1, cursorCol: 1 }),
      autosaveManager: {
        async flushPendingSaves() {
          const active = filesOnly.find((f) => f.id === activeFileId);
          if (active) {
            await upsertEntry(activeProject.id, active.path, {
              isFolder: false,
              content: active.content,
              allowOverwrite: true
            });
          }
          return true;
        },
        clearTimersForProject() {},
        scheduleAutosave() {}
      },
      githubLazySync: {
        async ensureFilesLoaded() {}
      },
      tabManager: {
        renderTabs() {
          tabRenders += 1;
        }
      },
      editor: {
        replaceEntireDocument(text) {
          editorDoc = text;
          const active = filesOnly.find((f) => f.id === activeFileId);
          if (active) active.content = text;
        },
        dropFileState() {}
      },
      getSplitController: () => ({
        replaceIfActive() {},
        syncOrDropPath() {},
        dropFileState() {}
      }),
      diffModal: {
        openConfirmApplyDiff({ onConfirm }) {
          pendingSingleConfirm = onConfirm;
        },
        openMultiFileApplyDiff({ files, onConfirm }) {
          pendingMultiConfirm = () => onConfirm(files);
          if (multiOpenedResolve) {
            const fn = multiOpenedResolve;
            multiOpenedResolve = null;
            fn();
          }
        }
      },
      layout: {
        closeRightOnCompactAction() {}
      },
      getExplorer: () => ({
        setAutosaveStatus(msg) {
          lastStatus = msg;
        }
      }),
      getGithub: () => ({
        async refreshTopbarBadge() {
          githubBadgeRefreshes += 1;
        }
      }),
      reloadProjectEntries,
      async openOrFocusFile(id) {
        activeFileId = id;
        const found = filesOnly.find((f) => f.id === id);
        if (found) editorDoc = found.content ?? "";
      },
      renderWorkspaceView() {
        workspaceRenders += 1;
      },
      onAiApplyStateChange() {
        stateChangeCount += 1;
      }
    });

    return {
      projectA,
      projectB,
      bridge,
      setActiveProject(p) {
        activeProject = p;
      },
      getFilesOnly: () => filesOnly,
      getEditorDoc: () => editorDoc,
      getCounters: () => ({ stateChangeCount, githubBadgeRefreshes, tabRenders, workspaceRenders, lastStatus }),
      confirmSingle: () => pendingSingleConfirm?.(),
      confirmMulti: () => pendingMultiConfirm?.(),
      waitForMultiDiffOpened
    };
  }

  test("revierte reemplazo de archivo completo (onApplyWholeFile), es idempotente e ignora otro proyecto", async () => {
    const h = await buildBridgeHarness();

    assert.equal(h.bridge.getLastAiApplyInfo(), null);
    await h.bridge.onApplyWholeFile("const v = 2;\n", "js");
    // Antes de confirmar el diff, todavía no hay snapshot
    assert.equal(h.bridge.getLastAiApplyInfo(), null);

    h.confirmSingle();
    assert.equal(h.getEditorDoc(), "const v = 2;\n");
    assert.deepEqual(h.bridge.getLastAiApplyInfo(), { label: "app.js", fileCount: 1 });

    // Si cambia de proyecto, no debe exponer ni deshacer el snapshot del proyecto A
    h.setActiveProject(h.projectB);
    assert.equal(h.bridge.getLastAiApplyInfo(), null);
    assert.equal(await h.bridge.undoLastAiApply(), false);

    // Al volver al proyecto A, sí puede deshacer
    h.setActiveProject(h.projectA);
    assert.deepEqual(h.bridge.getLastAiApplyInfo(), { label: "app.js", fileCount: 1 });

    const undone = await h.bridge.undoLastAiApply();
    assert.equal(undone, true);
    assert.equal(h.getEditorDoc(), "const v = 1;\n");
    assert.equal(h.bridge.getLastAiApplyInfo(), null);

    const dbEntries = await getProjectEntries(h.projectA.id);
    const appEntry = dbEntries.find((e) => e.path === "src/app.js");
    assert.equal(appEntry?.content, "const v = 1;\n");

    // Idempotente: segundo intento devuelve false
    assert.equal(await h.bridge.undoLastAiApply(), false);
    assert.ok(h.getCounters().githubBadgeRefreshes >= 1);
  });

  test("revierte aplicación multi-archivo restaurando archivo modificado y eliminando archivo recién creado", async () => {
    const h = await buildBridgeHarness();

    const applyPromise = h.bridge.onApplyMultiFile([
      { path: "src/app.js", code: "const v = 99;\n" },
      { path: "src/nuevo.js", code: "export const created = true;\n" }
    ]);
    await h.waitForMultiDiffOpened();
    await h.confirmMulti();
    const applied = await applyPromise;
    assert.equal(applied, 2);
    assert.deepEqual(h.bridge.getLastAiApplyInfo(), { label: "2 archivos", fileCount: 2 });

    let entries = await getProjectEntries(h.projectA.id);
    assert.equal(entries.find((e) => e.path === "src/app.js")?.content, "const v = 99;\n");
    assert.equal(entries.find((e) => e.path === "src/nuevo.js")?.content, "export const created = true;\n");

    const undone = await h.bridge.undoLastAiApply();
    assert.equal(undone, true);
    assert.equal(h.bridge.getLastAiApplyInfo(), null);

    entries = await getProjectEntries(h.projectA.id);
    assert.equal(entries.find((e) => e.path === "src/app.js")?.content, "const v = 1;\n");
    assert.equal(entries.find((e) => e.path === "src/nuevo.js"), undefined);
  });
});

describe("Bloque 3 — chatController: barra .chat-ai-undo-bar", () => {
  test("muestra y oculta .chat-ai-undo-bar, dispara onUndoLastAiApply al hacer clic y se oculta al cambiar proyecto", async () => {
    const panel = document.createElement("section");
    panel.id = "panel-assistant";
    const composerForm = document.createElement("form");
    composerForm.id = "chat-composer-form";
    panel.appendChild(composerForm);
    document.body.appendChild(panel);

    let undoInfo = null;
    let undoCalls = 0;

    const chat = initChatController({
      getContextSnapshot: () => ({ activeFile: null, otherOpenFiles: [], projectFiles: [] }),
      getTokenContextSnapshot: () => ({ activeFile: null, otherOpenFiles: [] }),
      getLastAiApplyInfo: () => undoInfo,
      async onUndoLastAiApply() {
        undoCalls += 1;
        undoInfo = null;
        return true;
      },
      initialPanelVisible: true
    });

    try {
      const undoBar = panel.querySelector(".chat-ai-undo-bar");
      assert.ok(undoBar, "Debe crear .chat-ai-undo-bar");
      assert.equal(undoBar.hidden, true);

      undoInfo = { label: "styles.css", fileCount: 1 };
      chat.notifyWorkspaceChanged();
      assert.equal(undoBar.hidden, false);
      const labelEl = undoBar.querySelector(".chat-ai-undo-label");
      assert.equal(labelEl.textContent, "Cambio IA aplicado (styles.css)");

      const undoBtn = undoBar.querySelector(".chat-ai-undo-btn");
      assert.ok(undoBtn);
      undoBtn.click();
      await flushMicrotasks();

      assert.equal(undoCalls, 1);
      assert.equal(undoBar.hidden, true);

      // Si hay un nuevo cambio y el usuario cambia de proyecto (sin snapshot para el nuevo), se oculta
      undoInfo = { label: "2 archivos", fileCount: 2 };
      chat.notifyWorkspaceChanged();
      assert.equal(undoBar.hidden, false);

      undoInfo = null;
      chat.setConversation([], "project-2");
      assert.equal(undoBar.hidden, true);

      // Si el usuario pulsa descartar (×), se oculta sin invocar undo
      undoInfo = { label: "index.html", fileCount: 1 };
      chat.notifyWorkspaceChanged();
      assert.equal(undoBar.hidden, false);

      const dismissBtn = undoBar.querySelector(".chat-ai-undo-dismiss");
      assert.ok(dismissBtn);
      dismissBtn.click();
      assert.equal(undoBar.hidden, true);
      assert.equal(undoCalls, 1);
    } finally {
      chat.destroy();
      panel.remove();
    }
  });
});
