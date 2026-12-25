import { showConfirmDialog } from "../ui/confirmDialog.js";
import { clearDocumentIdentifierCache } from "../editor/autocompleteCatalog.js";
import { fetchRepoTreeIndex, getGithubToken } from "../github/githubService.js";
import {
  createLocalProject,
  deleteProject,
  getProject,
  getProjectEntries,
  hydrateLazyGithubProject,
  inferFileMeta,
  listProjects,
  setSavedActiveProjectId
} from "../storage/workspaceDb.js";
import { isBinaryFile } from "../storage/fileImport.js";
import { clearEmergencyBackup } from "../storage/emergencyBackup.js";
import { removeStoredValue } from "../utils/storage.js";
import { readSessionTabsFallback } from "./tabManager.js";

/**
 * Ciclo de vida de proyectos, pestañas, carga perezosa de entradas, formateo y renderizado de vista.
 */
export function createProjectLifecycle({
  getProjects,
  setProjects,
  getActiveProject,
  setActiveProject,
  getTreeEntries,
  setTreeEntries,
  getFilesOnly,
  setFilesOnly,
  getOpenTabIds,
  setOpenTabIds,
  getActiveFileId,
  setActiveFileId,
  isAppDestroyed,
  editorMountEl,
  emptyStateEl,
  autosaveManager,
  githubLazySync,
  tabManager,
  editor,
  getSplitController,
  binaryPreview,
  symbolBar,
  getStatusBar,
  getDiagnosticsPanel,
  layout,
  getExplorer,
  getChat,
  getGithub
}) {
  let pendingProjectSelectSeq = 0;
  let switchProjectSeq = 0;
  let reloadEntriesSeq = 0;
  let openRequestSeq = 0;
  let codeFormatterModPromise = null;

  function clearDiagnosticsUi() {
    getDiagnosticsPanel?.()?.update?.([], null);
    getStatusBar?.()?.setDiagnosticsCount?.(0, 0);
  }

  function isFileDirtyForProject(file) {
    if (file.contentLoaded === false) {
      return false;
    }
    const activeProject = getActiveProject();
    if (activeProject?.kind === "github") {
      const contentModified = isBinaryFile(file)
        ? (file.base64 ?? null) !== (file.baseBase64 ?? null) || file.content !== file.baseContent
        : file.content !== file.baseContent;
      return (
        Boolean(file.forceModified) ||
        !file.trackedInGithub ||
        contentModified
      );
    }
    return false;
  }

  async function createNewLocalProject(name, templateId = null) {
    const selectSeq = ++pendingProjectSelectSeq;
    const explorer = getExplorer();
    try {
      await autosaveManager.flushPendingSaves();
      if (selectSeq !== pendingProjectSelectSeq) return;
      const created = await createLocalProject(name, templateId);
      if (selectSeq !== pendingProjectSelectSeq) return;
      setProjects(await listProjects());
      if (selectSeq !== pendingProjectSelectSeq) return;
      await switchProject(created.id);
    } catch (error) {
      explorer.setAutosaveStatus(
        error instanceof Error ? error.message : "No se pudo crear el espacio"
      );
    }
  }

  async function onSwitchProject(selectedValue) {
    const selectSeq = ++pendingProjectSelectSeq;
    const explorer = getExplorer();
    await autosaveManager.flushPendingSaves();
    if (selectSeq !== pendingProjectSelectSeq) return;
    if (selectedValue.startsWith("ghlive::")) {
      const parts = selectedValue.split("::");
      const fullName = parts[1] || "";
      const defaultBranch = parts[2] || "main";
      const [owner, repo] = fullName.split("/");
      if (!owner || !repo) return;

      explorer.setAutosaveStatus(`Abriendo ${fullName}…`);
      try {
        const index = await fetchRepoTreeIndex({
          token: getGithubToken(),
          owner,
          repo,
          branch: defaultBranch
        });
        if (selectSeq !== pendingProjectSelectSeq) return;
        const createdProj = await hydrateLazyGithubProject({
          owner,
          repo,
          branch: index.branch || defaultBranch,
          commitSha: index.commitSha,
          entries: index.entries
        });
        if (selectSeq !== pendingProjectSelectSeq) return;
        setProjects(await listProjects());
        if (selectSeq !== pendingProjectSelectSeq) return;
        await switchProject(createdProj.id);
        if (selectSeq !== pendingProjectSelectSeq) return;
        if (index.isTruncated) {
          explorer.setAutosaveStatus(
            `Atención: Árbol de ${repo} incompleto (truncado por GitHub en ${index.entries.length} archivos)`
          );
        } else {
          explorer.setAutosaveStatus(
            `Árbol de ${repo} listo (${index.entries.length} archivos bajo demanda)`
          );
        }
      } catch (error) {
        if (selectSeq !== pendingProjectSelectSeq) return;
        explorer.renderProjects(getProjects(), getActiveProject().id);
        explorer.setAutosaveStatus(
          error instanceof Error ? error.message : "No se pudo conectar con GitHub"
        );
      }
      return;
    }

    await switchProject(selectedValue);
  }

  async function onDeleteCurrentProject() {
    if (getProjects().length <= 1) return;
    const selectSeq = ++pendingProjectSelectSeq;
    const removedId = getActiveProject()?.id;
    if (!removedId) return;
    const explorer = getExplorer();
    try {
      await autosaveManager.flushPendingSaves();
      if (selectSeq !== pendingProjectSelectSeq || getActiveProject()?.id !== removedId) return;
      getChat()?.abortProjectStream?.(removedId);
      clearDocumentIdentifierCache();
      clearDiagnosticsUi();
      await deleteProject(removedId);
      autosaveManager.clearTimersForProject?.(removedId, () => true);
      if (typeof window !== "undefined" && window.localStorage) {
        clearEmergencyBackup(window.localStorage, removedId);
      }
      removeStoredValue(`ide.workspace.sessionTabs.${removedId}`);
      const nextProjects = await listProjects();
      setProjects(nextProjects);
      if (selectSeq !== pendingProjectSelectSeq) return;
      if (nextProjects.length > 0) {
        await switchProject(nextProjects[0].id);
      }
    } catch (error) {
      explorer.setAutosaveStatus(
        error instanceof Error ? error.message : "No se pudo eliminar el espacio"
      );
    }
  }

  async function switchProject(projectId) {
    const seq = ++switchProjectSeq;
    const explorer = getExplorer();
    const chat = getChat();
    const github = getGithub();
    const splitController = getSplitController();

    githubLazySync.cancelPreviewPreload();
    const nextProj = await getProject(projectId);
    if (!nextProj || seq !== switchProjectSeq) return;

    const nextProjects = await listProjects();
    if (seq !== switchProjectSeq) return;

    for (const f of getFilesOnly()) {
      editor.dropFileState(f.id);
      splitController?.dropFileState(f.id);
    }
    clearDocumentIdentifierCache();
    clearDiagnosticsUi();

    setActiveProject(nextProj);
    setProjects(nextProjects);
    setSavedActiveProjectId(nextProj.id);

    await reloadProjectEntries();
    if (seq !== switchProjectSeq) return;

    const filesOnly = getFilesOnly();
    const validPaths = new Set(filesOnly.map((f) => f.id));
    const fallbackTabs = readSessionTabsFallback(nextProj.id);
    const hasExplicitIdbTabs = Array.isArray(nextProj.openTabIds);
    const hasExplicitFallbackTabs = Array.isArray(fallbackTabs?.openTabIds);
    const idbOpenTabs = hasExplicitIdbTabs
      ? nextProj.openTabIds.filter((id) => typeof id === "string" && validPaths.has(id))
      : [];
    const fallbackOpenTabs = hasExplicitFallbackTabs
      ? fallbackTabs.openTabIds.filter((id) => typeof id === "string" && validPaths.has(id))
      : [];
    let nextOpenTabs;
    if (hasExplicitIdbTabs) {
      nextOpenTabs = nextProj.openTabIds.length === 0 ? [] : idbOpenTabs;
    } else if (hasExplicitFallbackTabs) {
      nextOpenTabs = fallbackOpenTabs;
    } else {
      nextOpenTabs = [];
    }
    const explicitlyEmptyTabs =
      (hasExplicitIdbTabs && nextProj.openTabIds.length === 0) ||
      (!hasExplicitIdbTabs && hasExplicitFallbackTabs && fallbackTabs.openTabIds.length === 0);
    const shouldAutoOpenFirst =
      !explicitlyEmptyTabs &&
      nextOpenTabs.length === 0 &&
      filesOnly.length > 0 &&
      (nextProj.kind !== "github" || Boolean(nextProj.offlineCached));
    if (shouldAutoOpenFirst) {
      nextOpenTabs = [filesOnly[0].id];
    }
    const preferredActive =
      nextProj.activeFileId && nextOpenTabs.includes(nextProj.activeFileId)
        ? nextProj.activeFileId
        : fallbackTabs?.activeFileId && nextOpenTabs.includes(fallbackTabs.activeFileId)
          ? fallbackTabs.activeFileId
          : null;
    let nextActiveId = preferredActive || nextOpenTabs[0] || null;

    if (nextActiveId) {
      const activeTarget = filesOnly.find((f) => f.id === nextActiveId);
      if (activeTarget && activeTarget.contentLoaded === false) {
        try {
          await githubLazySync.ensureFileContentLoaded(activeTarget);
        } catch {
          if (seq !== switchProjectSeq) return;
          nextOpenTabs = nextOpenTabs.filter((id) => id !== nextActiveId);
          nextActiveId = nextOpenTabs[0] || null;
        }
        if (seq !== switchProjectSeq) return;
      }
    }

    setOpenTabIds(nextOpenTabs);
    setActiveFileId(nextActiveId);

    explorer.renderProjects(nextProjects, nextProj.id);
    chat.setConversation(Array.isArray(nextProj.chatHistory) ? nextProj.chatHistory : [], nextProj.id);
    renderWorkspaceView();
    await github.refreshTopbarBadge();
  }

  async function reloadProjectEntries() {
    const seq = ++reloadEntriesSeq;
    const targetProjectId = getActiveProject()?.id;
    if (!targetProjectId) {
      setTreeEntries([]);
      setFilesOnly([]);
      return;
    }
    const rawEntries = (await getProjectEntries(targetProjectId)).filter(
      (e) => e && typeof e.path === "string" && e.path.length > 0
    );
    if (seq !== reloadEntriesSeq || getActiveProject()?.id !== targetProjectId) {
      return;
    }
    setTreeEntries(
      rawEntries.map((e) => ({
        path: e.path,
        isFolder: Boolean(e.isFolder)
      }))
    );
    setFilesOnly(
      rawEntries
        .filter((e) => !e.isFolder)
        .map((e) => {
          const meta = inferFileMeta(e.path);
          const shortName = e.path.split("/").pop() || e.path;
          const resolvedBase64 = e.base64 || (e.isBinary && typeof e.content === "string" ? e.content : null);
          const resolvedBaseBase64 = Object.prototype.hasOwnProperty.call(e, "baseBase64")
            ? (e.baseBase64 ?? null)
            : (e.trackedInGithub && e.isBinary ? resolvedBase64 : null);
          return {
            id: e.path,
            path: e.path,
            name: e.path,
            shortName,
            lang: meta.lang,
            badge: meta.badge,
            icon: meta.icon,
            content: e.content,
            baseContent: e.baseContent,
            blobSha: e.blobSha || null,
            contentLoaded: e.contentLoaded !== false,
            trackedInGithub: Boolean(e.trackedInGithub),
            forceModified: Boolean(e.forceModified),
            isBinary: Boolean(e.isBinary),
            base64: resolvedBase64,
            baseBase64: resolvedBaseBase64
          };
        })
    );
  }

  async function openOrFocusFile(filePath) {
    const filesOnly = getFilesOnly();
    const target = filesOnly.find((f) => f.id === filePath);
    if (!target) return;

    const currentSeq = ++openRequestSeq;
    const currentProjId = getActiveProject()?.id;
    const explorer = getExplorer();

    if (target.contentLoaded === false) {
      explorer.setAutosaveStatus(`Abriendo ${target.shortName}…`);
      try {
        await githubLazySync.ensureFileContentLoaded(target);
        if (currentSeq !== openRequestSeq || getActiveProject()?.id !== currentProjId) {
          return;
        }
        if (target.deleted || !getFilesOnly().some((f) => f.id === target.id)) {
          return;
        }
        explorer.setAutosaveStatus("Archivo cargado desde GitHub");
      } catch (error) {
        if (currentSeq !== openRequestSeq || getActiveProject()?.id !== currentProjId) {
          return;
        }
        explorer.setAutosaveStatus(
          error instanceof Error ? error.message : "Sin conexión para abrir este archivo de GitHub"
        );
        return;
      }
    }

    if (currentSeq !== openRequestSeq || getActiveProject()?.id !== currentProjId) {
      return;
    }

    const currentTabs = getOpenTabIds();
    if (!currentTabs.includes(target.id)) {
      setOpenTabIds([...currentTabs, target.id]);
    }
    setActiveFileId(target.id);
    await tabManager.persistTabsState();

    renderWorkspaceView();
    layout.closeLeftOnCompactSelect();
  }

  function requestCloseTab(filePath) {
    const file = getFilesOnly().find((f) => f.id === filePath);
    if (!file) return;

    if (isFileDirtyForProject(file)) {
      showConfirmDialog({
        title: "¿Cerrar pestaña con cambios?",
        message: `El archivo "${file.shortName}" tiene modificaciones pendientes frente al repositorio. Si lo cerrás, tus cambios siguen guardados en el almacenamiento del iPad pero la pestaña se ocultará.`,
        confirmText: "Cerrar pestaña",
        confirmVariant: "btn-primary",
        onConfirm: () => {
          void closeTab(filePath);
        }
      });
      return;
    }

    void closeTab(filePath);
  }

  async function closeTab(filePath) {
    const sourceProjectId = getActiveProject()?.id;
    const initialIdx = getOpenTabIds().indexOf(filePath);
    if (initialIdx === -1) return;

    await autosaveManager.flushFile(sourceProjectId, filePath);
    if (getActiveProject()?.id !== sourceProjectId) return;

    const currentTabs = getOpenTabIds();
    const currentIdx = currentTabs.indexOf(filePath);
    if (currentIdx === -1) return;

    const nextOpenTabs = currentTabs.filter((id) => id !== filePath);
    setOpenTabIds(nextOpenTabs);
    editor.dropFileState(filePath);
    getSplitController()?.dropFileState(filePath);
    if (getActiveFileId() === filePath) {
      setActiveFileId(
        nextOpenTabs.length > 0 ? nextOpenTabs[Math.min(currentIdx, nextOpenTabs.length - 1)] : null
      );
    }
    await tabManager.persistTabsState();
    if (getActiveProject()?.id !== sourceProjectId) return;
    const nextActiveId = getActiveFileId();
    const nextActive = nextActiveId ? getFilesOnly().find((f) => f.id === nextActiveId) : null;
    if (nextActive && nextActive.contentLoaded === false) {
      await openOrFocusFile(nextActive.id);
      return;
    }
    renderWorkspaceView();
  }

  function renderWorkspaceView() {
    const activeProject = getActiveProject();
    const activeFileId = getActiveFileId();
    const explorer = getExplorer();
    const statusBar = getStatusBar();
    const chat = getChat();

    explorer.renderProjects(getProjects(), activeProject.id);
    explorer.renderTree(getTreeEntries(), activeFileId);
    githubLazySync.syncOfflineButtonState();
    tabManager.renderTabs();

    const activeFile = activeFileId ? getFilesOnly().find((f) => f.id === activeFileId) : null;

    if (activeFile) {
      if (emptyStateEl) emptyStateEl.hidden = true;
      if (isBinaryFile(activeFile)) {
        editor.clearActiveFile();
        clearDiagnosticsUi();
        if (editorMountEl) editorMountEl.hidden = true;
        binaryPreview.render(activeFile);
        statusBar.setEditorToolbarDisabled(false, true);
      } else {
        binaryPreview.hide();
        if (editorMountEl) editorMountEl.hidden = false;
        editor.openFile(activeFile);
        statusBar.setEditorToolbarDisabled(false, false);
      }
      symbolBar.setLanguage(activeFile.lang);
    } else {
      binaryPreview.hide();
      editor.clearActiveFile();
      clearDiagnosticsUi();
      if (editorMountEl) editorMountEl.hidden = true;
      if (emptyStateEl) emptyStateEl.hidden = false;
      tabManager.renderEmptyQuickList();
      statusBar.setEditorToolbarDisabled(true, false);
    }

    statusBar.updateAssistantContextLabel();
    statusBar.updateStatusBar();
    chat.notifyWorkspaceChanged();
  }

  async function formatActiveDocument() {
    const targetFileId = getActiveFileId();
    if (!targetFileId) return;
    const target = getFilesOnly().find((f) => f.id === targetFileId);
    if (!target || target.contentLoaded === false || isBinaryFile(target)) return;
    const current = editor.getValue();
    const lang = target.lang || inferFileMeta(target.path).lang;
    if (!codeFormatterModPromise) {
      codeFormatterModPromise = import("../editor/codeFormatter.js").catch((err) => {
        codeFormatterModPromise = null;
        throw err;
      });
    }
    const { formatCode } = await codeFormatterModPromise;
    if (isAppDestroyed() || getActiveFileId() !== targetFileId || editor.getValue() !== current) return;
    const result = formatCode(current, lang);
    const explorer = getExplorer();
    if (!result.ok) {
      explorer.setAutosaveStatus(result.error);
      return;
    }
    if (!result.changed) {
      explorer.setAutosaveStatus("El archivo ya está correctamente formateado");
      return;
    }
    editor.replaceEntireDocument(result.formatted, { preserveCursorLine: true });
    explorer.setAutosaveStatus("Documento formateado (Cmd/Ctrl+Z para deshacer)");
  }

  return {
    createNewLocalProject,
    onSwitchProject,
    onDeleteCurrentProject,
    switchProject,
    reloadProjectEntries,
    openOrFocusFile,
    requestCloseTab,
    closeTab,
    renderWorkspaceView,
    isFileDirtyForProject,
    formatActiveDocument,
    getSwitchProjectSeq: () => switchProjectSeq
  };
}
