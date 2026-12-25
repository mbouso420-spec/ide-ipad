import { hydrateIcons } from "./ui/icons.js";
import { initI18n, t } from "./i18n/i18n.js";
import { initLayoutController } from "./ui/layout.js";
import { initSymbolBar } from "./ui/symbolBar.js";
import { initExplorerController } from "./ui/explorerController.js";
import { initDiffModal } from "./ui/diffModal.js";
import { initProjectModal } from "./ui/projectModal.js";
import { initQuickOpenModal } from "./ui/quickOpenModal.js";
import { initGlobalSearchModal } from "./ui/globalSearchModal.js";
import { initSettingsModal } from "./ui/settingsModal.js";
import { confirmDialogAsync } from "./ui/confirmDialog.js";
import { createStatusBarController } from "./ui/statusBarController.js";
import { initDiagnosticsPanel } from "./ui/diagnosticsPanel.js";
import { initBottomDrawer } from "./ui/bottomDrawer.js";
import { initTooltipController } from "./ui/tooltipController.js";
import { applyDocumentEdit, createEditorManager } from "./editor/editorManager.js";
import { createSplitEditorController } from "./editor/splitEditorController.js";
import { createBinaryPreview } from "./ui/binaryPreview.js";
import { initChatController } from "./ai/chatController.js";
import { initGithubController } from "./github/githubController.js";
import {
  downloadBatchBlobs,
  fetchSingleRepoBlob,
  getGithubToken
} from "./github/githubService.js";
import {
  getKeyStorageMode,
  getSyncCredentialsBackupPayload,
  hasStoredCredentials,
  importKeysBundle,
  setKeyStorageMode
} from "./ai/providers.js";
import {
  cacheBatchGithubFileContents,
  closeWorkspaceBroadcast,
  ensureInitialWorkspace,
  entryExists,
  getEntryRecord,
  getProjectEntries,
  getSavedActiveProjectId,
  listProjects,
  markProjectOfflineCached,
  normalizePath,
  onWorkspaceBroadcast,
  readCredentialsBackup,
  requestPersistentStorage,
  saveCredentialsBackup,
  saveProjectChatHistory,
  saveProjectState,
  saveProjectTabsState,
  setSavedActiveProjectId,
  updateFileContent,
  upsertEntry,
  validateUserPath
} from "./storage/workspaceDb.js";
import { keyboardRouter } from "./ui/keyboardRouter.js";
import { restoreEmergencyBackup } from "./storage/emergencyBackup.js";
import {
  decodeImportedFile,
  isBinaryFile,
  isImageFile,
  MAX_IMPORT_FILE_BYTES
} from "./storage/fileImport.js";
import { sanitizeSvgMarkup } from "./preview/previewUtils.js";
import { getThemeMeta } from "./ui/themeManager.js";
import { cacheAndSyncGithubFile } from "./workspace/githubBlobCache.js";
import { readStoredValue, removeStoredValue, saveStoredValue } from "./utils/storage.js";
import { createAutosaveManager } from "./workspace/autosaveManager.js";
import { createTabManager } from "./workspace/tabManager.js";
import { createGithubLazySync } from "./workspace/githubLazySync.js";
import { initBroadcastSync } from "./workspace/broadcastSync.js";
import {
  THEME_STORAGE_KEY,
  initSavedTheme,
  preventFocusSteal,
  registerPwaServiceWorker,
  restoreCredentialsFromBackup
} from "./workspace/pwaBootstrap.js";
import { createCommandPaletteCommands } from "./workspace/commandPaletteRegistry.js";
import { createExplorerActions } from "./workspace/explorerActions.js";
import { createAiApplyBridge } from "./workspace/aiApplyBridge.js";
import { createProjectLifecycle } from "./workspace/projectLifecycle.js";

async function initApp() {
  initI18n();
  hydrateIcons(document);
  registerPwaServiceWorker();
  void requestPersistentStorage();
  keyboardRouter.attach();
  const tooltipController = initTooltipController();

  const appListeners = typeof AbortController === "function" ? new AbortController() : null;
  const appListenOpts = appListeners ? { signal: appListeners.signal } : undefined;

  initSavedTheme({
    readStoredValue
  });

  await restoreCredentialsFromBackup({
    getKeyStorageMode,
    hasStoredCredentials,
    readCredentialsBackup,
    importKeysBundle,
    saveCredentialsBackup,
    getSyncCredentialsBackupPayload
  });

  let chat = null;
  let explorer = null;
  let lastRightPanelVisible = null;
  const layout = initLayoutController({
    onLeftPanelVisibilityChange(visible) {
      if (visible) {
        void explorer?.refreshStorageIndicator?.();
      }
    },
    onRightPanelVisibilityChange(visible) {
      lastRightPanelVisible = Boolean(visible);
      chat?.setPanelVisible?.(visible);
    }
  });
  const diffModal = initDiffModal();

  const tabStripEl = document.getElementById("editor-tabs");
  const editorMountEl = document.getElementById("editor-mount");
  const emptyStateEl = document.getElementById("editor-empty-state");
  const emptyQuickListEl = document.getElementById("editor-empty-quicklist");

  const btnUndo = document.getElementById("btn-editor-undo");
  const btnRedo = document.getElementById("btn-editor-redo");
  const btnSearch = document.getElementById("btn-editor-search");
  const btnFormat = document.getElementById("btn-editor-format");
  const btnWrap = document.getElementById("btn-editor-wrap");
  const btnMinimap = document.getElementById("btn-editor-minimap");
  const btnEditorSplit = document.getElementById("btn-editor-split");
  const btnFontDown = document.getElementById("btn-font-down");
  const btnFontUp = document.getElementById("btn-font-up");
  const btnToggleSymbols = document.getElementById("btn-toggle-symbols");
  const btnEditorMore = document.getElementById("btn-editor-more");
  const editorMoreMenu = document.getElementById("editor-more-menu");
  const btnDrawerMenuToggle = document.getElementById("btn-drawer-menu-toggle");
  const btnToggleConsole = document.getElementById("btn-toggle-console");

  const editorStageEl = document.getElementById("editor-stage");
  const splitDividerEl = document.getElementById("editor-split-divider");
  const splitMountEl = document.getElementById("editor-mount-split");
  const splitBodyEl = document.getElementById("editor-split-body");
  const splitTitleTextEl = document.getElementById("editor-split-title-text");
  const splitFileSelectEl = document.getElementById("editor-split-file-select");
  const btnCloseSplit = document.getElementById("btn-close-split");

  /** @type {ReturnType<typeof createSplitEditorController> | null} */
  let splitController = null;
  let github = null;
  let settingsModal = null;
  let statusBar = null;
  let bottomDrawer = null;
  let tabManager = null;
  let projectLifecycle = null;
  let explorerActions = null;
  let globalSearchModal = null;
  let editor = null;
  let appDestroyed = false;

  const binaryPreview = createBinaryPreview({
    binaryPreviewEl: document.getElementById("editor-binary-preview"),
    onDownloadFile: () => explorerActions?.downloadCurrentActiveFile?.(),
    async onUpdateFileContent(file, payload) {
      if (!activeProject || !file) return;
      const sourceProjectId = activeProject.id;
      await autosaveManager.flushPendingSaves();
      if (activeProject?.id !== sourceProjectId) return;
      const isSvgText = typeof payload?.text === "string";
      const base64 = isSvgText ? null : (payload?.base64 || null);
      const content = isSvgText ? payload.text : "";
      const isBinary = !isSvgText;

      await upsertEntry(sourceProjectId, file.path, {
        isFolder: false,
        content,
        isBinary,
        base64
      });
      if (activeProject?.id !== sourceProjectId) return;

      file.content = content;
      file.base64 = base64;
      file.isBinary = isBinary;
      file.contentLoaded = true;

      editor.dropFileState(file.path);
      splitController?.dropFileState(file.path);
      await projectLifecycle.reloadProjectEntries();
      if (activeProject?.id !== sourceProjectId) return;
      const updated = filesOnly.find((f) => f.id === file.id);
      if (updated) {
        binaryPreview.render(updated);
      }
      explorer.setAutosaveStatus(t("explorer.status.imageSaved"));
      await github.refreshTopbarBadge();
    }
  });

  let projects = await ensureInitialWorkspace();
  let restoredFromBackup = 0;
  try {
    restoredFromBackup = await restoreEmergencyBackup({
      entryExists,
      getEntryRecord,
      getProjectEntries,
      updateFileContent
    });
  } catch {
    // Si falla, el respaldo queda en localStorage y se reintenta en la próxima apertura
  }

  let activeProject =
    projects.find((p) => p.id === getSavedActiveProjectId()) || projects[0];
  setSavedActiveProjectId(activeProject.id);

  /** @type {Array<{ path: string, isFolder: boolean }>} */
  let treeEntries = [];
  /** @type {Array<any>} */
  let filesOnly = [];
  let openTabIds = [];
  let activeFileId = null;
  let activeSelection = { text: "", lineCount: 0, cursorLine: 1, cursorCol: 1 };

  const autosaveManager = createAutosaveManager({
    getActiveProjectId: () => activeProject?.id || null,
    updateFileContent,
    setAutosaveStatus: (msg) => explorer?.setAutosaveStatus(msg),
    refreshStorageIndicator: () => explorer?.refreshStorageIndicator?.(),
    refreshTopbarBadge: () => github?.refreshTopbarBadge()
  });

  let livePreviewInstance = null;
  let livePreviewInitPromise = null;

  function ensureRightPanelVisible() {
    if (typeof layout?.setRightPanelVisible === "function") {
      layout.setRightPanelVisible(true);
      return;
    }
    if (layout?.isZenMode?.()) {
      layout.toggleZenMode(false);
    }
    if (layout && !layout.isRightPanelOpen?.()) {
      layout.toggleRightPanel?.();
    }
  }

  async function openFileAtLine(filePath, line, _column) {
    if (appDestroyed) return;
    const normalizedTarget = filePath ? normalizePath(filePath) : "";
    const targetFile = normalizedTarget
      ? filesOnly.find((f) => f && f.path && normalizePath(f.path) === normalizedTarget) || null
      : null;
    if (targetFile && targetFile.id !== activeFileId) {
      await projectLifecycle.openOrFocusFile(targetFile.path);
    }
    if (appDestroyed) return;
    if (typeof line === "number" && Number.isFinite(line) && line > 0) {
      editor?.goToLine?.(line);
    }
    editor?.focus?.();
  }

  async function handleAskAiFix({ filePath, line, column, message } = {}) {
    if (appDestroyed) return;
    const sourceProjectId = activeProject?.id || null;
    const normalizedTarget = filePath ? normalizePath(filePath) : "";
    const targetFile =
      (normalizedTarget
        ? filesOnly.find((f) => f && f.path && normalizePath(f.path) === normalizedTarget)
        : null) ||
      (activeFileId ? filesOnly.find((f) => f.id === activeFileId) : null) ||
      null;

    if (targetFile && !isBinaryFile(targetFile) && targetFile.contentLoaded === false) {
      try {
        await githubLazySync.ensureFileContentLoaded(targetFile);
      } catch {
        /* continuar con el contenido disponible en memoria */
      }
    }
    if (appDestroyed || (activeProject?.id || null) !== sourceProjectId) return;

    if (livePreviewInstance?.isOpen?.() && !livePreviewInstance?.isDocked?.()) {
      livePreviewInstance.closePreview?.();
    }
    ensureRightPanelVisible();

    const resolvedPath = targetFile?.path || filePath || "";
    const code = targetFile && !isBinaryFile(targetFile) ? (targetFile.content ?? "") : "";
    chat?.askAboutError?.({
      filePath: resolvedPath,
      line,
      column,
      message,
      code
    });
  }

  const diagnosticsPanel = initDiagnosticsPanel({
    panelEl: document.getElementById("diagnostics-panel"),
    statusBtnEl: document.getElementById("status-diagnostics-btn"),
    onJumpToLine(line) {
      if (typeof line === "number" && line > 0) {
        editor?.goToLine?.(line);
      }
    },
    onClearDiagnostics() {
      editor?.clearErrorMarkers?.();
    },
    onAskAiFix(payload) {
      void handleAskAiFix(payload);
    },
    onVisibilityChange(opened) {
      bottomDrawer?.syncDiagnosticsVisibility?.(opened);
    }
  });

  async function importDroppedImage(file) {
    if (!activeProject || !file) return null;
    const sourceProjectId = activeProject.id;
    if (typeof file.size === "number" && file.size > MAX_IMPORT_FILE_BYTES) {
      explorer?.setAutosaveStatus?.(t("explorer.status.imageTooLarge"));
      return null;
    }

    const mimeToExt = {
      "image/png": "png",
      "image/jpeg": "jpg",
      "image/gif": "gif",
      "image/webp": "webp",
      "image/avif": "avif",
      "image/bmp": "bmp",
      "image/x-icon": "ico",
      "image/vnd.microsoft.icon": "ico",
      "image/svg+xml": "svg"
    };
    const rawName = String(file.name || "").split(/[/\\]/).pop() || "";
    const fallbackExt = mimeToExt[String(file.type || "").toLowerCase()] || "png";
    let safeBase = rawName
      .replace(/[:*?"<>|\u0000-\u001f\u007f]/g, "_")
      .replace(/\s+/g, "-")
      .replace(/^\.+/, "")
      .trim();
    if (!safeBase) {
      safeBase = `imagen.${fallbackExt}`;
    } else if (!safeBase.includes(".")) {
      safeBase = `${safeBase}.${fallbackExt}`;
    }
    if (!isImageFile(safeBase)) {
      explorer?.setAutosaveStatus?.(t("explorer.status.imageUnsupported"));
      return null;
    }

    let bytes;
    try {
      if (typeof file.arrayBuffer === "function") {
        bytes = new Uint8Array(await file.arrayBuffer());
      } else if (file instanceof Uint8Array) {
        bytes = file;
      } else {
        return null;
      }
    } catch {
      explorer?.setAutosaveStatus?.(t("explorer.status.imageReadError"));
      return null;
    }

    const decoded = decodeImportedFile(bytes, safeBase, { allowBinaryAssets: true });
    if (!decoded.ok) {
      explorer?.setAutosaveStatus?.(t("explorer.status.imageRejected", { reason: decoded.reason }));
      return null;
    }

    const ext = safeBase.split(".").pop().toLowerCase();
    let content = "";
    let isBinary = Boolean(decoded.isBinary);
    let base64 = decoded.base64 || null;
    if (ext === "svg") {
      const safeSvg = sanitizeSvgMarkup(decoded.text || "");
      if (!safeSvg) {
        explorer?.setAutosaveStatus?.(t("explorer.status.svgInvalid"));
        return null;
      }
      content = safeSvg;
      isBinary = false;
      base64 = null;
    }

    const existingLower = new Set(filesOnly.map((f) => normalizePath(f.path).toLowerCase()));
    const dotIdx = safeBase.lastIndexOf(".");
    const stem = dotIdx > 0 ? safeBase.slice(0, dotIdx) : safeBase;
    const extPart = dotIdx > 0 ? safeBase.slice(dotIdx) : "";
    let candidate = `assets/${safeBase}`;
    let suffix = 2;
    while (existingLower.has(candidate.toLowerCase()) && suffix < 1000) {
      candidate = `assets/${stem}-${suffix}${extPart}`;
      suffix += 1;
    }

    let targetPath;
    try {
      targetPath = validateUserPath(candidate);
    } catch (err) {
      explorer?.setAutosaveStatus?.(err instanceof Error ? err.message : t("explorer.status.imageInvalidPath"));
      return null;
    }

    await autosaveManager.flushPendingSaves();
    if (activeProject?.id !== sourceProjectId) return null;

    await upsertEntry(sourceProjectId, targetPath, {
      isFolder: false,
      content,
      isBinary,
      base64
    });
    if (activeProject?.id !== sourceProjectId) return null;

    await projectLifecycle.reloadProjectEntries();
    if (activeProject?.id !== sourceProjectId) return null;

    explorer?.setAutosaveStatus?.(t("explorer.status.imageSavedAt", { path: targetPath }));
    void github?.refreshTopbarBadge?.();
    return targetPath;
  }

  editor = await createEditorManager({
    mountEl: editorMountEl,
    getProjectFilePaths: () => filesOnly.filter((e) => e && !e.isFolder && e.path).map((e) => e.path),
    onImportDroppedImage: importDroppedImage,
    onDocChange(filePath, newContent) {
      applyDocumentEdit({
        filePath,
        newContent,
        getFilesOnly: () => filesOnly,
        isFileDirtyForProject: (file) => projectLifecycle.isFileDirtyForProject(file),
        onDirtyChange: (target, nowDirty) => tabManager?.updateTabDirtyBadge(target.id, nowDirty),
        getActiveProject: () => activeProject,
        scheduleAutosave: (pid, path, content) => autosaveManager.scheduleAutosave(pid, path, content),
        onAfterEdit: (path, content) => {
          splitController?.syncDoc(path, content);
          livePreviewInstance?.notifyDocumentChanged?.(path);
        }
      });
    },
    onSelectionChange(selection) {
      activeSelection = selection;
      statusBar?.updateAssistantContextLabel();
      statusBar?.updateStatusBar();
      chat?.notifySelectionChanged();
    },
    onDiagnosticsChange(diagnostics, filePath) {
      diagnosticsPanel?.update?.(diagnostics, filePath);
      const list = Array.isArray(diagnostics) ? diagnostics : [];
      let errors = 0;
      let warnings = 0;
      for (const item of list) {
        if (item?.severity === "warning") warnings += 1;
        else errors += 1;
      }
      statusBar?.setDiagnosticsCount?.(errors, warnings);
    },
    onOpenDiagnosticsPanel() {
      diagnosticsPanel?.open?.();
    }
  });

  statusBar = createStatusBarController({
    editor,
    getActiveFile: () => (activeFileId ? filesOnly.find((f) => f.id === activeFileId) : null),
    getActiveSelection: () => activeSelection,
    onDiagnosticsCountChange(errors, warnings) {
      bottomDrawer?.setProblemsCount?.(errors, warnings);
    }
  });

  bottomDrawer = initBottomDrawer({
    diagnosticsPanel,
    getWorkspaceSnapshot() {
      return {
        files: filesOnly,
        activeFileId,
        projectId: activeProject?.id || null
      };
    },
    onRun() {
      void livePreviewModal.openPreview();
    },
    onClearDiagnostics() {
      editor?.clearErrorMarkers?.();
    },
    onOpenFileAtLine(filePath, lineNum, colNum) {
      void openFileAtLine(filePath, lineNum, colNum);
    },
    onGoToLine(lineNum) {
      editor?.goToLine?.(lineNum);
    },
    onAskAiFix(payload) {
      void handleAskAiFix(payload);
    },
    onStateChange(state) {
      statusBar?.setConsoleDrawerState?.(state);
    }
  });
  statusBar.setConsoleDrawerState(bottomDrawer.getState());

  tabManager = createTabManager({
    tabStripEl,
    emptyQuickListEl,
    getFilesOnly: () => filesOnly,
    getOpenTabIds: () => openTabIds,
    getActiveFileId: () => activeFileId,
    getActiveProject: () => activeProject,
    saveProjectState,
    saveProjectTabsState,
    isFileDirtyForProject: (file) => projectLifecycle.isFileDirtyForProject(file),
    onOpenFile: (path) => projectLifecycle.openOrFocusFile(path),
    onRequestCloseTab: (path) => projectLifecycle.requestCloseTab(path),
    onAfterRenderTabs: () => splitController?.refreshIfOpen()
  });

  const githubLazySync = createGithubLazySync({
    getActiveProject: () => activeProject,
    setProjects: (next) => {
      projects = next;
    },
    getTreeEntries: () => treeEntries,
    setTreeEntries: (next) => {
      treeEntries = next;
    },
    getFilesOnly: () => filesOnly,
    setFilesOnly: (next) => {
      filesOnly = next;
    },
    getOpenTabIds: () => openTabIds,
    setOpenTabIds: (next) => {
      openTabIds = next;
    },
    getActiveFileId: () => activeFileId,
    setActiveFileId: (next) => {
      activeFileId = next;
    },
    persistTabsState: () => tabManager.persistTabsState(),
    renderWorkspaceView: () => projectLifecycle.renderWorkspaceView(),
    renderTabs: (opts) => tabManager.renderTabs(opts),
    explorer: {
      setOfflineRepoState: (state) => explorer.setOfflineRepoState(state),
      setAutosaveStatus: (msg) => explorer.setAutosaveStatus(msg),
      renderTree: (entriesArg, activeIdArg) => explorer.renderTree(entriesArg, activeIdArg),
      renderProjects: (projs, activeIdArg) => explorer.renderProjects(projs, activeIdArg)
    },
    editor,
    getSplitController: () => splitController,
    cacheAndSyncGithubFileFn: cacheAndSyncGithubFile,
    cacheBatchFn: cacheBatchGithubFileContents,
    getGithubToken,
    fetchSingleRepoBlob,
    downloadBatchBlobs,
    markProjectOfflineCached,
    listProjects
  });

  const symbolBar = initSymbolBar({
    onInsert(text, cursorBack) {
      if (!activeFileId) return;
      const activeFile = filesOnly.find((f) => f.id === activeFileId);
      if (!activeFile || isBinaryFile(activeFile)) return;
      editor.insertAtCursor(text, cursorBack);
    },
    onToggle(touchKeyboardVisible) {
      const hardwareMode = !touchKeyboardVisible;
      editor.setHardwareKeyboardMode?.(hardwareMode);
      splitController?.setHardwareKeyboardMode?.(hardwareMode);
      settingsModal?.syncControls?.();
    }
  });

  projectLifecycle = createProjectLifecycle({
    getProjects: () => projects,
    setProjects: (next) => {
      projects = next;
    },
    getActiveProject: () => activeProject,
    setActiveProject: (next) => {
      activeProject = next;
    },
    getTreeEntries: () => treeEntries,
    setTreeEntries: (next) => {
      treeEntries = next;
    },
    getFilesOnly: () => filesOnly,
    setFilesOnly: (next) => {
      filesOnly = next;
    },
    getOpenTabIds: () => openTabIds,
    setOpenTabIds: (next) => {
      openTabIds = next;
    },
    getActiveFileId: () => activeFileId,
    setActiveFileId: (next) => {
      activeFileId = next;
    },
    isAppDestroyed: () => appDestroyed,
    editorMountEl,
    emptyStateEl,
    autosaveManager,
    githubLazySync,
    tabManager,
    editor,
    getSplitController: () => splitController,
    binaryPreview,
    symbolBar,
    getStatusBar: () => statusBar,
    getDiagnosticsPanel: () => diagnosticsPanel,
    layout,
    getExplorer: () => explorer,
    getChat: () => chat,
    getGithub: () => github
  });

  explorerActions = createExplorerActions({
    getActiveProject: () => activeProject,
    getFilesOnly: () => filesOnly,
    getOpenTabIds: () => openTabIds,
    setOpenTabIds: (next) => {
      openTabIds = next;
    },
    getActiveFileId: () => activeFileId,
    setActiveFileId: (next) => {
      activeFileId = next;
    },
    setProjects: (next) => {
      projects = next;
    },
    autosaveManager,
    githubLazySync,
    tabManager,
    editor,
    getSplitController: () => splitController,
    getExplorer: () => explorer,
    getGithub: () => github,
    reloadProjectEntries: () => projectLifecycle.reloadProjectEntries(),
    openOrFocusFile: (path) => projectLifecycle.openOrFocusFile(path),
    renderWorkspaceView: () => projectLifecycle.renderWorkspaceView()
  });

  const quickOpenModal = initQuickOpenModal({
    getFiles: () => filesOnly,
    getActiveFile: () => (activeFileId ? filesOnly.find((f) => f.id === activeFileId) : null),
    async onSelectFile(path, targetLine) {
      await projectLifecycle.openOrFocusFile(path);
      if (typeof targetLine === "number" && targetLine > 0) {
        editor.goToLine(targetLine);
      }
    },
    getCommands() {
      return createCommandPaletteCommands({
        layout,
        formatActiveDocument: () => projectLifecycle.formatActiveDocument(),
        getGlobalSearchModal: () => globalSearchModal,
        getSettingsModal: () => settingsModal,
        getBottomDrawer: () => bottomDrawer,
        removeStoredValue,
        saveStoredValue,
        themeStorageKey: THEME_STORAGE_KEY
      });
    }
  });

  globalSearchModal = initGlobalSearchModal({
    getFiles: () => filesOnly,
    async onSelectMatch({ path, line }) {
      await projectLifecycle.openOrFocusFile(path);
      if (typeof line === "number" && line > 0) {
        editor.goToLine(line);
      }
    }
  });

  keyboardRouter.registerGlobalShortcut("ctrl+shift+f", () => globalSearchModal.open());
  keyboardRouter.registerGlobalShortcut("meta+shift+f", () => globalSearchModal.open());

  const getOpenTextContext = () => {
    const rawActive = activeFileId ? filesOnly.find((f) => f.id === activeFileId) ?? null : null;
    const activeFile = rawActive && isBinaryFile(rawActive) ? null : rawActive;
    const otherOpenFiles = openTabIds
      .filter((id) => id !== activeFileId)
      .map((id) => filesOnly.find((f) => f.id === id))
      .filter((f) => Boolean(f) && f.contentLoaded !== false && !isBinaryFile(f));
    return { activeFile, otherOpenFiles };
  };

  const getContextSnapshot = () => {
    const { activeFile, otherOpenFiles } = getOpenTextContext();
    const projectFiles = filesOnly
      .filter((f) => !isBinaryFile(f))
      .map((f) => ({
        id: f.id,
        path: f.path,
        shortName: f.shortName,
        lang: f.lang,
        contentLoaded: f.contentLoaded !== false,
        content: f.contentLoaded !== false ? (f.content ?? "") : ""
      }));

    const allProjectEntries = filesOnly.map((f) => ({
      id: f.id,
      path: f.path,
      isBinary: isBinaryFile(f),
      lang: f.lang
    }));

    return {
      projectName: activeProject?.name || "",
      projectKind: activeProject?.kind || "local",
      githubRepo: activeProject?.github
        ? {
            owner: activeProject.github.owner || "",
            repo: activeProject.github.repo || "",
            branch: activeProject.github.branch || ""
          }
        : null,
      activeFile,
      selection: activeSelection,
      otherOpenFiles,
      projectFiles,
      allProjectEntries
    };
  };

  const getTokenContextSnapshot = () => {
    const { activeFile, otherOpenFiles } = getOpenTextContext();

    return {
      activeFile: activeFile
        ? {
            id: activeFile.id,
            path: activeFile.path,
            content: activeFile.content ?? "",
            contentLength: (activeFile.content ?? "").length
          }
        : null,
      selection: activeSelection,
      otherOpenFiles,
      getFileContentLength(fileId) {
        const match = filesOnly.find((f) => f.id === fileId);
        if (!match || isBinaryFile(match) || match.contentLoaded === false) return 0;
        return (match.content ?? "").length;
      }
    };
  };

  settingsModal = initSettingsModal({
    editor,
    getContextSnapshot,
    onThemeChange(themeId) {
      editor?.setThemeMode?.(getThemeMeta(themeId).isLight);
    },
    onHardwareKeyboardChange(hardwareMode) {
      splitController?.setHardwareKeyboardMode(hardwareMode);
    },
    onWordWrapChange(enabled) {
      statusBar.syncWordWrapPressed(enabled);
    },
    onMinimapChange(visible) {
      statusBar.syncMinimapPressed(visible);
    },
    onKeyStorageModeChange(mode) {
      void github?.refreshTopbarBadge?.();
      explorer?.setAutosaveStatus?.(
        mode === "session"
          ? t("explorer.status.keysSession")
          : t("explorer.status.keysLocal")
      );
    },
    onSelectProvider(providerId) {
      if (!layout.isRightPanelOpen()) {
        layout.toggleRightPanel();
      }
      chat?.switchProvider?.(providerId);
    }
  });

  keyboardRouter.registerGlobalShortcut("ctrl+,", () => settingsModal?.open());
  keyboardRouter.registerGlobalShortcut("meta+,", () => settingsModal?.open());

  const projectModal = initProjectModal({
    onCreateProject: (name, templateId) => projectLifecycle.createNewLocalProject(name, templateId)
  });

  explorer = initExplorerController({
    onSelectFile(path) {
      projectLifecycle.openOrFocusFile(path);
    },
    onCreateEntry: explorerActions.onCreateEntry,
    onRenameEntry: explorerActions.onRenameEntry,
    onDeleteEntry: explorerActions.onDeleteEntry,
    onSwitchProject: (selectedValue) => projectLifecycle.onSwitchProject(selectedValue),
    onRequestNewProject: () => projectModal.open(),
    onCreateProject: (name, templateId) => projectLifecycle.createNewLocalProject(name, templateId),
    onDeleteCurrentProject: () => projectLifecycle.onDeleteCurrentProject(),
    onImportFiles: explorerActions.onImportFiles,
    onDuplicateEntry: explorerActions.onDuplicateEntry,
    onDownloadFile: explorerActions.downloadSingleFile,
    onDownloadActiveFile: explorerActions.downloadCurrentActiveFile,
    onExportProjectZip: explorerActions.onExportProjectZip,
    onSaveRepoOffline: explorerActions.onSaveRepoOffline,
    onCloudBackupProject: explorerActions.onCloudBackupProject
  });

  function ensureLivePreviewModal() {
    if (livePreviewInstance) return Promise.resolve(livePreviewInstance);
    if (!livePreviewInitPromise) {
      livePreviewInitPromise = import("./ui/livePreviewModal.js")
        .then(({ initLivePreviewModal }) => {
          if (appDestroyed) return null;
          livePreviewInstance = initLivePreviewModal({
            bindOpenButton: false,
            getWorkspaceSnapshot() {
              return {
                files: filesOnly,
                activeFileId,
                projectId: activeProject?.id || null
              };
            },
            async ensureFileLoaded(fileOrPath) {
              const target = typeof fileOrPath === "string"
                ? filesOnly.find((f) => normalizePath(f.path) === normalizePath(fileOrPath))
                : fileOrPath;
              if (target) {
                await githubLazySync.ensureFileContentLoaded(target);
              }
              return target;
            },
            async ensureFilesLoaded(fileList) {
              if (!Array.isArray(fileList) || fileList.length === 0) return;
              const targets = fileList
                .map((f) =>
                  typeof f === "string"
                    ? filesOnly.find((item) => normalizePath(item.path) === normalizePath(f))
                    : f
                )
                .filter(Boolean);
              await githubLazySync.ensureFilesLoaded(targets);
            },
            onErrorMarker(lineNum, errorMessage, meta) {
              editor?.addErrorMarker?.(lineNum, errorMessage, meta);
            },
            onClearErrorMarkers() {
              editor?.clearErrorMarkers?.();
            },
            onGoToLine(lineNum) {
              editor?.goToLine?.(lineNum);
            },
            onOpenFileAtLine(filePath, lineNum, colNum) {
              void openFileAtLine(filePath, lineNum, colNum);
            },
            onAskAiFix(payload) {
              void handleAskAiFix(payload);
            },
            onConsoleEvent(evt) {
              bottomDrawer?.handleConsoleEvent?.(evt);
            },
            async onBeforePreview() {
              await autosaveManager.flushPendingSaves();
              const activeFile = activeFileId ? filesOnly.find((f) => f.id === activeFileId) : null;
              await githubLazySync.preloadForPreview(activeFile);
            },
            onClosePreview() {
              githubLazySync.cancelPreviewPreload();
            }
          });
          return livePreviewInstance;
        })
        .catch((err) => {
          livePreviewInitPromise = null;
          throw err;
        });
    }
    return livePreviewInitPromise;
  }

  const livePreviewModal = {
    async openPreview() {
      const inst = await ensureLivePreviewModal();
      if (inst && !appDestroyed) {
        await inst.openPreview();
      }
    },
    closePreview() {
      livePreviewInstance?.closePreview?.();
    },
    isOpen: () => Boolean(livePreviewInstance?.isOpen?.()),
    isDocked: () => Boolean(livePreviewInstance?.isDocked?.()),
    setDockMode(docked) {
      return livePreviewInstance?.setDockMode?.(docked) ?? false;
    },
    notifyDocumentChanged(filePath) {
      livePreviewInstance?.notifyDocumentChanged?.(filePath);
    },
    destroy() {
      livePreviewInstance?.destroy?.();
      livePreviewInstance = null;
    }
  };

  document.getElementById("btn-live-preview")?.addEventListener("click", () => {
    void livePreviewModal.openPreview();
  }, appListenOpts);

  const aiApplyBridge = createAiApplyBridge({
    getActiveProject: () => activeProject,
    getFilesOnly: () => filesOnly,
    getActiveFileId: () => activeFileId,
    getActiveSelection: () => activeSelection,
    autosaveManager,
    githubLazySync,
    tabManager,
    editor,
    getSplitController: () => splitController,
    diffModal,
    layout,
    getExplorer: () => explorer,
    getGithub: () => github,
    reloadProjectEntries: () => projectLifecycle.reloadProjectEntries(),
    openOrFocusFile: (path) => projectLifecycle.openOrFocusFile(path),
    renderWorkspaceView: () => projectLifecycle.renderWorkspaceView(),
    onAiApplyStateChange: () => chat?.notifyWorkspaceChanged?.()
  });

  chat = initChatController({
    getContextSnapshot,
    getTokenContextSnapshot,
    initialPanelVisible: lastRightPanelVisible ?? undefined,
    onEnsurePanelVisible: ensureRightPanelVisible,
    onOpenKeyVault() {
      settingsModal?.open?.();
      document.getElementById("settings-tab-storage")?.click?.();
      const vaultInput = document.getElementById("vault-passphrase-input");
      vaultInput?.scrollIntoView?.({ block: "center" });
      vaultInput?.focus?.();
    },
    onResolveFileContent: aiApplyBridge.onResolveFileContent,
    onInsertAtCursor: aiApplyBridge.onInsertAtCursor,
    onReplaceSelection: aiApplyBridge.onReplaceSelection,
    onApplyWholeFile: aiApplyBridge.onApplyWholeFile,
    onApplyToFile: aiApplyBridge.onApplyToFile,
    onApplyMultiFile: aiApplyBridge.onApplyMultiFile,
    getLastAiApplyInfo: aiApplyBridge.getLastAiApplyInfo,
    onUndoLastAiApply: aiApplyBridge.undoLastAiApply,
    onConversationChange(history, projectId) {
      const targetId = projectId || activeProject.id;
      if (targetId === activeProject.id) {
        activeProject.chatHistory = history;
      }
      void saveProjectChatHistory(targetId, history).catch(() => {});
    },
    onKeysImported() {
      void github.syncExplorerReposInBackground();
    }
  });

  github = initGithubController({
    getActiveProject: () => activeProject,
    onFlushPendingSaves: () => autosaveManager.flushPendingSaves(),
    onOpenDiff({ title, oldCode, newCode }) {
      diffModal.openReadOnlyDiff({ title, oldCode, newCode });
    },
    onOpenMultiDiff({ title, items, initialIndex }) {
      diffModal.openMultiFileReadOnlyDiff({ title, items, initialIndex });
    },
    onRequestConfirm: confirmDialogAsync,
    async onDiscardLocalChange(projectId, targetPath) {
      if (activeProject?.id !== projectId) return;
      const norm = normalizePath(targetPath);
      autosaveManager.clearTimersForProject(projectId, (p) => normalizePath(p) === norm);
      await projectLifecycle.reloadProjectEntries();
      if (activeProject?.id !== projectId) return;
      const fresh = filesOnly.find((f) => normalizePath(f.path) === norm);
      if (!fresh) {
        if (openTabIds.includes(norm)) {
          await projectLifecycle.closeTab(norm);
        } else {
          projectLifecycle.renderWorkspaceView();
        }
      } else {
        editor.dropFileState(fresh.id);
        splitController?.syncOrDropPath(fresh.id, fresh.content ?? "", { markDirty: false });
        if (activeFileId === fresh.id) {
          await projectLifecycle.openOrFocusFile(fresh.id);
        } else {
          projectLifecycle.renderWorkspaceView();
        }
      }
      await github.refreshTopbarBadge();
    },
    async onRestoreHistoryFile(projectId, targetPath) {
      if (activeProject?.id !== projectId) return;
      const norm = normalizePath(targetPath);
      autosaveManager.clearTimersForProject(projectId, (p) => normalizePath(p) === norm);
      await projectLifecycle.reloadProjectEntries();
      if (activeProject?.id !== projectId) return;
      const fresh = filesOnly.find((f) => normalizePath(f.path) === norm);
      if (fresh) {
        editor.dropFileState(fresh.id);
        splitController?.syncOrDropPath(fresh.id, fresh.content ?? "", { markDirty: false });
        if (activeFileId === fresh.id) {
          await projectLifecycle.openOrFocusFile(fresh.id);
        } else {
          projectLifecycle.renderWorkspaceView();
        }
        explorer.setAutosaveStatus(t("explorer.status.restoredFromHistory", { path: fresh.path }));
      } else {
        projectLifecycle.renderWorkspaceView();
      }
      await github.refreshTopbarBadge();
    },
    onReposListChanged(remoteRepos) {
      explorer.renderProjects(projects, activeProject.id, remoteRepos);
    },
    async onProjectClonedOrSynced(projectId) {
      const capturedSwitchSeq = projectLifecycle.getSwitchProjectSeq();
      await autosaveManager.flushPendingSaves();
      if (capturedSwitchSeq !== projectLifecycle.getSwitchProjectSeq()) return;
      projects = await listProjects();
      if (capturedSwitchSeq !== projectLifecycle.getSwitchProjectSeq()) return;
      await projectLifecycle.switchProject(projectId);
    }
  });

  const triggerManualSave = () => {
    void (async () => {
      const ok = await autosaveManager.flushPendingSaves();
      if (ok) {
        explorer.setAutosaveStatus(t("explorer.status.savedIndexedDb"));
      }
    })();
  };
  keyboardRouter.registerGlobalShortcut("ctrl+s", triggerManualSave);
  keyboardRouter.registerGlobalShortcut("meta+s", triggerManualSave);

  const triggerCloseActiveTab = () => {
    if (activeFileId) {
      projectLifecycle.requestCloseTab(activeFileId);
    }
  };
  keyboardRouter.registerGlobalShortcut("ctrl+w", triggerCloseActiveTab);
  keyboardRouter.registerGlobalShortcut("meta+w", triggerCloseActiveTab);
  keyboardRouter.registerGlobalShortcut("alt+w", triggerCloseActiveTab);

  const broadcastSync = initBroadcastSync({
    onWorkspaceBroadcast,
    getActiveProject: () => activeProject,
    autosaveManager,
    reloadProjectEntries: () => projectLifecycle.reloadProjectEntries(),
    getFilesOnly: () => filesOnly,
    getOpenTabIds: () => openTabIds,
    setOpenTabIds: (next) => {
      openTabIds = next;
    },
    getActiveFileId: () => activeFileId,
    setActiveFileId: (next) => {
      activeFileId = next;
    },
    persistTabsState: () => tabManager.persistTabsState(),
    editor,
    editorMountEl,
    binaryPreview,
    symbolBar,
    statusBar,
    tabManager,
    renderWorkspaceView: () => projectLifecycle.renderWorkspaceView(),
    openOrFocusFile: (path) => projectLifecycle.openOrFocusFile(path),
    getSplitController: () => splitController,
    github,
    onKeyStorageModeBroadcast: (mode) => {
      setKeyStorageMode(mode);
      settingsModal?.syncControls?.();
      void github.refreshTopbarBadge();
      explorer?.setAutosaveStatus(
        mode === "session"
          ? t("explorer.status.keysSessionSynced")
          : t("explorer.status.keysLocal")
      );
    }
  });

  statusBar.syncToolbarState();
  preventFocusSteal(
    [
      btnUndo,
      btnRedo,
      btnFontDown,
      btnFontUp,
      btnMinimap,
      btnEditorSplit,
      btnCloseSplit,
      btnToggleSymbols
    ],
    appListenOpts
  );

  splitController = createSplitEditorController({
    btnEditorSplit,
    btnCloseSplit,
    editorStageEl,
    editorMountEl,
    splitMountEl,
    splitDividerEl,
    splitBodyEl,
    splitTitleTextEl,
    splitFileSelectEl,
    keyboardRouter,
    getActiveProject: () => activeProject,
    getActiveFileId: () => activeFileId,
    getFilesOnly: () => filesOnly,
    getOpenTabIds: () => openTabIds,
    ensureFileContentLoaded: (fileObj) => githubLazySync.ensureFileContentLoaded(fileObj),
    isFileDirtyForProject: (file) => projectLifecycle.isFileDirtyForProject(file),
    renderTabs: (opts) => tabManager.renderTabs(opts),
    onDirtyChange: (target, nowDirty) => tabManager.updateTabDirtyBadge(target.id, nowDirty),
    scheduleAutosave: (pid, path, content) => autosaveManager.scheduleAutosave(pid, path, content),
    onSyncMainDoc: (filePath, newContent) => {
      editor.syncDoc(filePath, newContent);
      livePreviewInstance?.notifyDocumentChanged?.(filePath);
    },
    onFocusMain: () => editor.focus()
  });

  keyboardRouter.registerGlobalShortcut("alt+shift+f", () => void projectLifecycle.formatActiveDocument());
  const toggleBottomDrawerShortcut = () => bottomDrawer?.toggle?.();
  keyboardRouter.registerGlobalShortcut("ctrl+`", toggleBottomDrawerShortcut);
  keyboardRouter.registerGlobalShortcut("meta+`", toggleBottomDrawerShortcut);

  let editorMoreOpen = false;
  function closeEditorMoreMenu({ restoreFocus = false } = {}) {
    if (!editorMoreOpen && (!editorMoreMenu || editorMoreMenu.hidden)) return;
    editorMoreOpen = false;
    if (editorMoreMenu) {
      editorMoreMenu.hidden = true;
    }
    btnEditorMore?.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      btnEditorMore?.focus?.();
    }
  }
  function openEditorMoreMenu() {
    if (!editorMoreMenu) return;
    editorMoreOpen = true;
    editorMoreMenu.hidden = false;
    btnEditorMore?.setAttribute("aria-expanded", "true");
  }

  btnEditorMore?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (editorMoreOpen) {
      closeEditorMoreMenu();
    } else {
      openEditorMoreMenu();
    }
  }, appListenOpts);

  const appPassiveOpts = appListeners ? { passive: true, signal: appListeners.signal } : { passive: true };
  const appCaptureOpts = appListeners ? { capture: true, signal: appListeners.signal } : { capture: true };

  document?.addEventListener?.("pointerdown", (event) => {
    if (!editorMoreOpen) return;
    const target = event.target;
    if (editorMoreMenu?.contains?.(target) || btnEditorMore?.contains?.(target)) {
      return;
    }
    closeEditorMoreMenu();
  }, appPassiveOpts);

  window?.addEventListener?.("keydown", (event) => {
    if (editorMoreOpen && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeEditorMoreMenu({ restoreFocus: true });
    }
  }, appCaptureOpts);

  window?.addEventListener?.("blur", () => {
    if (editorMoreOpen) {
      closeEditorMoreMenu();
    }
  }, appListenOpts);

  btnToggleConsole?.addEventListener("click", () => {
    bottomDrawer?.toggle?.("console");
  }, appListenOpts);

  btnDrawerMenuToggle?.addEventListener("click", () => {
    closeEditorMoreMenu();
    bottomDrawer?.toggle?.("console");
  }, appListenOpts);

  window?.addEventListener?.(
    "studio-pwa-before-reload",
    () => {
      // Volcar respaldo síncrono en localStorage antes de window.location.reload() y disparar flush a IndexedDB
      autosaveManager.backupAndFlush();
    },
    appListenOpts
  );

  btnUndo?.addEventListener("click", () => editor.triggerUndo(), appListenOpts);
  btnRedo?.addEventListener("click", () => editor.triggerRedo(), appListenOpts);
  btnSearch?.addEventListener("click", () => editor.triggerSearch(), appListenOpts);
  btnFormat?.addEventListener("click", () => void projectLifecycle.formatActiveDocument(), appListenOpts);
  btnWrap?.addEventListener("click", () => {
    statusBar.syncWordWrapPressed(editor.toggleWordWrap());
  }, appListenOpts);
  btnMinimap?.addEventListener("click", () => {
    statusBar.syncMinimapPressed(editor.toggleMinimap());
  }, appListenOpts);
  btnFontDown?.addEventListener("click", () => {
    statusBar.syncZoomReadout(editor.stepFontSize(-1));
  }, appListenOpts);
  btnFontUp?.addEventListener("click", () => {
    statusBar.syncZoomReadout(editor.stepFontSize(1));
  }, appListenOpts);

  await projectLifecycle.switchProject(activeProject.id);
  if (restoredFromBackup > 0) {
    explorer.setAutosaveStatus(
      restoredFromBackup === 1
        ? t("explorer.status.recoveredOne")
        : t("explorer.status.recoveredMany", { count: restoredFromBackup })
    );
  }
  void github.syncExplorerReposInBackground();

  return {
    destroy() {
      appDestroyed = true;
      closeEditorMoreMenu();
      appListeners?.abort();
      keyboardRouter?.unregisterGlobalShortcut?.("alt+shift+f");
      keyboardRouter?.unregisterGlobalShortcut?.("ctrl+`");
      keyboardRouter?.unregisterGlobalShortcut?.("meta+`");
      broadcastSync?.destroy?.();
      closeWorkspaceBroadcast();
      autosaveManager?.destroy?.();
      tabManager?.destroy?.();
      bottomDrawer?.destroy?.();
      diagnosticsPanel?.destroy?.();
      statusBar?.destroy?.();
      splitController?.destroy?.();
      symbolBar?.destroy?.();
      diffModal?.destroy?.();
      projectModal?.destroy?.();
      binaryPreview?.destroy?.();
      editor?.destroy?.();
      chat?.destroy?.();
      github?.destroy?.();
      explorer?.destroy?.();
      quickOpenModal?.destroy?.();
      globalSearchModal?.destroy?.();
      settingsModal?.destroy?.();
      livePreviewModal?.destroy?.();
      githubLazySync?.cancelPreviewPreload?.();
      layout?.destroy?.();
      tooltipController?.destroy?.();
      keyboardRouter?.destroy?.();
    }
  };
}

export { applyCachedBlobRecordToFile, cacheAndSyncGithubFile } from "./workspace/githubBlobCache.js";

if (typeof document !== "undefined") {
  const startApp = () => {
    void initApp().catch((err) => {
      console.error("[Studio IDE] Error fatal al inicializar:", err);
    });
  };
  if (document.readyState === "interactive" || document.readyState === "complete") {
    startApp();
  } else if (typeof document.addEventListener === "function") {
    document.addEventListener("DOMContentLoaded", startApp, { once: true });
  }
}
