import { icon } from "./icons.js";
import { getLanguageIconSvg, getLanguageVisualMeta } from "../editor/languageConfig.js";
import { inferFileMeta, normalizePath, validateUserPath } from "../storage/workspaceDb.js";
import { decodeImportedFile, MAX_IMPORT_FILE_BYTES } from "../storage/fileImport.js";
import { getStorageQuotaEstimate } from "../storage/storageQuota.js";
import { escapeHtml } from "../utils/dom.js";
import { t } from "../i18n/i18n.js";

/**
 * Genera una ruta única para un duplicado insertando ".copia" antes de la extensión.
 * Si ya existe, añade un sufijo numérico secuencial: ".copia 2", ".copia 3", etc.
 * @param {string} sourcePath
 * @param {Set<string>|string[]} existingPaths
 * @returns {string}
 */
export function generateDuplicatePath(sourcePath, existingPaths) {
  const existingSet = existingPaths instanceof Set ? existingPaths : new Set(existingPaths || []);
  const lastSlash = sourcePath.lastIndexOf("/");
  const dir = lastSlash === -1 ? "" : sourcePath.slice(0, lastSlash + 1);
  const fileName = lastSlash === -1 ? sourcePath : sourcePath.slice(lastSlash + 1);

  let baseName = fileName;
  let ext = "";

  const lastDot = fileName.lastIndexOf(".");
  if (lastDot > 0) {
    baseName = fileName.slice(0, lastDot);
    ext = fileName.slice(lastDot);
  }

  const candidate = `${dir}${baseName}.copia${ext}`;
  if (!existingSet.has(candidate)) {
    return candidate;
  }

  let counter = 2;
  while (existingSet.has(`${dir}${baseName}.copia ${counter}${ext}`)) {
    counter++;
  }
  return `${dir}${baseName}.copia ${counter}${ext}`;
}

/**
 * Recopila las carpetas destino válidas del proyecto para la acción "Mover a…".
 * Incluye siempre "Raíz /" (`value: ""`) y excluye la propia carpeta y sus subcarpetas
 * cuando el elemento a mover es una carpeta.
 *
 * @param {Array<{ path: string, isFolder?: boolean }>} entries
 * @param {string} sourcePath
 * @param {boolean} [isFolder=false]
 * @returns {Array<{ value: string, label: string, isCurrent: boolean }>}
 */
export function collectMoveTargetFolders(entries, sourcePath, isFolder = false) {
  const cleanSource = normalizePath(sourcePath || "");
  const lastSlash = cleanSource.lastIndexOf("/");
  const currentParent = lastSlash === -1 ? "" : cleanSource.slice(0, lastSlash);
  const excludedPrefix = isFolder && cleanSource ? `${cleanSource}/` : "";

  const folderSet = new Set();
  for (const item of entries || []) {
    const cleanPath = normalizePath(item?.path || "");
    if (!cleanPath) continue;
    const parts = cleanPath.split("/").filter(Boolean);
    const limit = item?.isFolder ? parts.length : parts.length - 1;
    let accum = "";
    for (let i = 0; i < limit; i += 1) {
      accum = accum ? `${accum}/${parts[i]}` : parts[i];
      folderSet.add(accum);
    }
  }

  const folders = [...folderSet]
    .filter((folderPath) => {
      if (isFolder && cleanSource) {
        if (folderPath === cleanSource || folderPath.startsWith(excludedPrefix)) {
          return false;
        }
      }
      return true;
    })
    .sort((a, b) => a.localeCompare(b));

  return [
    { value: "", label: t("explorer.rootFolder"), isCurrent: currentParent === "" },
    ...folders.map((folderPath) => ({
      value: folderPath,
      label: folderPath,
      isCurrent: currentParent === folderPath
    }))
  ];
}

/**
 * Calcula y valida la ruta final al mover un archivo o carpeta hacia una carpeta destino.
 *
 * @param {string} sourcePath
 * @param {string} targetFolder
 * @param {boolean} [isFolder=false]
 * @returns {string}
 */
export function buildMovedEntryPath(sourcePath, targetFolder, isFolder = false) {
  const cleanSource = validateUserPath(sourcePath);
  const lastSlash = cleanSource.lastIndexOf("/");
  const baseName = lastSlash === -1 ? cleanSource : cleanSource.slice(lastSlash + 1);

  const rawDest = String(targetFolder ?? "").trim();
  const isRootTarget = !rawDest || rawDest === "/" || rawDest === ".";
  let nextPath;
  if (isRootTarget) {
    nextPath = validateUserPath(baseName);
  } else {
    const cleanDest = validateUserPath(rawDest);
    nextPath = validateUserPath(`${cleanDest}/${baseName}`);
  }

  if (isFolder && nextPath.startsWith(`${cleanSource}/`)) {
    throw new Error("No se puede mover una carpeta dentro de sí misma.");
  }

  return nextPath;
}

/**
 * Controlador del Explorador jerárquico con creación/renombrado inline,
 * confirmación de borrado sin popups nativos de Safari, selector de proyectos e importación/exportación.
 */
export function initExplorerController({
  onSelectFile,
  onCreateEntry,
  onRenameEntry,
  onDeleteEntry,
  onDuplicateEntry,
  onDownloadFile,
  onSwitchProject,
  onCreateProject,
  onRequestNewProject,
  onDeleteCurrentProject,
  onImportFiles,
  onDownloadActiveFile,
  onExportProjectZip,
  onSaveRepoOffline,
  onCloudBackupProject
}) {
  const projectSelect = document.getElementById("explorer-project-select");
  const btnNewProject = document.getElementById("btn-new-project");
  const btnExplorerMore = document.getElementById("btn-explorer-more");
  const explorerMoreMenu = document.getElementById("explorer-more-menu");
  const btnDeleteProject = document.getElementById("btn-delete-project");
  const btnNewFile = document.getElementById("btn-new-file");
  const btnNewFolder = document.getElementById("btn-new-folder");
  const btnCloudBackup = document.getElementById("btn-cloud-backup");
  const btnOfflineRepo = document.getElementById("btn-offline-repo");
  const btnImport = document.getElementById("btn-import-files");
  const importInput = document.getElementById("explorer-import-input");
  const btnExport = document.getElementById("btn-export-file");
  const btnExportZip = document.getElementById("btn-export-zip");
  const inlineSlot = document.getElementById("explorer-inline-slot");
  const treeContainer = document.getElementById("file-tree");
  const autosaveLabel = document.getElementById("explorer-autosave-status");
  const storageLabel = document.getElementById("explorer-storage-status");

  const STORAGE_REFRESH_TTL_MS = 15000;
  let lastStorageRefreshAt = 0;
  let storageRefreshPending = false;

  async function refreshStorageIndicator({ force = false } = {}) {
    if (!storageLabel) return;
    const isHidden =
      (typeof document !== "undefined" && document.hidden) ||
      document.body?.dataset?.leftOpen === "false" ||
      document.body?.dataset?.zenMode === "true";
    if (!force && isHidden) {
      storageRefreshPending = true;
      return;
    }
    const now = Date.now();
    if (!force && now - lastStorageRefreshAt < STORAGE_REFRESH_TTL_MS) {
      return;
    }
    lastStorageRefreshAt = now;
    storageRefreshPending = false;
    const est = await getStorageQuotaEstimate();
    if (est.supported && est.usageBytes > 0) {
      storageLabel.textContent = est.usageFormatted;
      storageLabel.title = `Almacenamiento local: ${est.usageFormatted} usados`;
      storageLabel.hidden = false;
    } else {
      storageLabel.hidden = true;
    }
  }

  void refreshStorageIndicator({ force: true });

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  const passiveOpts = controller ? { passive: true, signal: controller.signal } : { passive: true };
  let contextMenuAbortController = null;
  let explorerMenuAbortController = null;
  let renameFocusRaf = 0;

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && storageRefreshPending) {
        void refreshStorageIndicator();
      }
    }, listenOpts);
  }

  /** @type {Set<string>} */
  const collapsedFolders = new Set();
  let selectedFolderPath = "";
  let pendingDeletePath = null;
  let pendingProjectDelete = false;
  let pendingProjectDeleteTimer = null;
  let renamingTarget = null; // { path, isFolder }
  let currentEntries = [];
  let currentActiveFileId = null;
  let contextMenuEl = null;
  let cancelActiveLongPress = null;
  let lastStructureSignature = null;
  const rowRefsByPath = new Map();

  const explorerPanelBody =
    treeContainer?.closest?.(".panel-body") ||
    (typeof document.querySelector === "function"
      ? document.querySelector("#panel-explorer .panel-body")
      : null);

  function handleTreeContainerScroll() {
    cancelActiveLongPress?.();
    closeContextMenu();
  }

  explorerPanelBody?.addEventListener?.("scroll", handleTreeContainerScroll, passiveOpts);
  treeContainer?.addEventListener?.("scroll", handleTreeContainerScroll, passiveOpts);

  treeContainer?.addEventListener?.("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (contextMenuEl && !contextMenuEl.hidden) {
      event.preventDefault();
      event.stopPropagation();
      closeContextMenu();
      return;
    }
    if (pendingDeletePath) {
      event.preventDefault();
      event.stopPropagation();
      pendingDeletePath = null;
      renderTree(currentEntries, currentActiveFileId);
    }
  }, listenOpts);

  function isExplorerMenuOpen() {
    return Boolean(explorerMoreMenu && !explorerMoreMenu.hidden);
  }

  function closeExplorerMenu({ restoreFocus = false } = {}) {
    if (explorerMenuAbortController) {
      explorerMenuAbortController.abort();
      explorerMenuAbortController = null;
    }
    if (explorerMoreMenu) {
      explorerMoreMenu.hidden = true;
    }
    btnExplorerMore?.setAttribute?.("aria-expanded", "false");
    if (pendingProjectDelete) {
      clearTimeout(pendingProjectDeleteTimer);
      pendingProjectDeleteTimer = null;
      pendingProjectDelete = false;
      syncProjectDeleteButton();
    }
    if (restoreFocus) {
      btnExplorerMore?.focus?.();
    }
  }

  function openExplorerMenu() {
    if (!explorerMoreMenu) return;
    closeContextMenu();
    if (explorerMenuAbortController) {
      explorerMenuAbortController.abort();
    }
    explorerMenuAbortController = typeof AbortController === "function" ? new AbortController() : null;
    const menuSignal = explorerMenuAbortController?.signal;
    const menuOpts = menuSignal ? { signal: menuSignal } : listenOpts;
    const menuPassiveOpts = menuSignal ? { passive: true, signal: menuSignal } : passiveOpts;
    const menuCaptureOpts = menuSignal ? { capture: true, signal: menuSignal } : { capture: true };

    explorerMoreMenu.hidden = false;
    btnExplorerMore?.setAttribute?.("aria-expanded", "true");

    document?.addEventListener?.("pointerdown", (event) => {
      if (!isExplorerMenuOpen()) return;
      const target = event.target;
      if (explorerMoreMenu.contains?.(target) || btnExplorerMore?.contains?.(target)) {
        return;
      }
      closeExplorerMenu();
    }, menuPassiveOpts);

    window?.addEventListener?.(
      "keydown",
      (event) => {
        if (event.key === "Escape" && isExplorerMenuOpen()) {
          event.preventDefault();
          event.stopPropagation();
          closeExplorerMenu({ restoreFocus: true });
        }
      },
      menuCaptureOpts
    );

    window?.addEventListener?.("blur", () => closeExplorerMenu(), menuOpts);
  }

  btnExplorerMore?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (isExplorerMenuOpen()) {
      closeExplorerMenu();
    } else {
      openExplorerMenu();
    }
  }, listenOpts);

  function closeContextMenu() {
    if (contextMenuAbortController) {
      contextMenuAbortController.abort();
      contextMenuAbortController = null;
    }
    if (contextMenuEl) {
      contextMenuEl.hidden = true;
    }
  }

  function getOrCreateContextMenu() {
    if (contextMenuEl) return contextMenuEl;
    contextMenuEl = document.createElement("div");
    contextMenuEl.id = "tree-context-menu";
    contextMenuEl.className = "tree-context-menu";
    contextMenuEl.setAttribute("role", "menu");
    contextMenuEl.setAttribute("aria-label", t("explorer.ctx.aria"));
    contextMenuEl.hidden = true;
    document.body.appendChild(contextMenuEl);
    return contextMenuEl;
  }

  function attachContextMenuGlobalListeners() {
    if (contextMenuAbortController) {
      contextMenuAbortController.abort();
    }
    contextMenuAbortController = typeof AbortController === "function" ? new AbortController() : null;
    const menuSignal = contextMenuAbortController?.signal;
    const menuOpts = menuSignal ? { signal: menuSignal } : listenOpts;
    const menuPassiveOpts = menuSignal ? { passive: true, signal: menuSignal } : passiveOpts;
    const menuCaptureOpts = menuSignal ? { capture: true, signal: menuSignal } : { capture: true };

    document.addEventListener("pointerdown", (event) => {
      if (contextMenuEl && !contextMenuEl.hidden && !contextMenuEl.contains(event.target)) {
        closeContextMenu();
      }
    }, menuPassiveOpts);

    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Escape" && contextMenuEl && !contextMenuEl.hidden) {
          event.preventDefault();
          event.stopPropagation();
          closeContextMenu();
        }
      },
      menuCaptureOpts
    );

    window.addEventListener("scroll", handleTreeContainerScroll, menuPassiveOpts);
    window.addEventListener("blur", closeContextMenu, menuOpts);
  }

  function openContextMenu(node, clientX, clientY) {
    closeExplorerMenu();
    const menu = getOrCreateContextMenu();
    attachContextMenuGlobalListeners();
    menu.innerHTML = "";

    const renameItem = document.createElement("button");
    renameItem.type = "button";
    renameItem.className = "tree-context-item";
    renameItem.setAttribute("role", "menuitem");
    renameItem.innerHTML = `${icon("edit")}<span>${escapeHtml(t("explorer.ctx.rename"))}</span>`;
    renameItem.addEventListener("click", () => {
      closeContextMenu();
      pendingDeletePath = null;
      renamingTarget = { path: node.path, isFolder: node.isFolder };
      renderTree(currentEntries, currentActiveFileId);
    });
    menu.appendChild(renameItem);

    const moveItem = document.createElement("button");
    moveItem.type = "button";
    moveItem.className = "tree-context-item";
    moveItem.setAttribute("role", "menuitem");
    moveItem.innerHTML = `${icon("folder")}<span>${escapeHtml(t("explorer.ctx.moveTo"))}</span>`;
    moveItem.addEventListener("click", () => {
      closeContextMenu();
      pendingDeletePath = null;
      renamingTarget = null;
      openInlineMovePicker(node);
    });
    menu.appendChild(moveItem);

    if (!node.isFolder) {
      if (onDuplicateEntry) {
        const dupItem = document.createElement("button");
        dupItem.type = "button";
        dupItem.className = "tree-context-item";
        dupItem.setAttribute("role", "menuitem");
        dupItem.innerHTML = `${icon("copy")}<span>${escapeHtml(t("explorer.ctx.duplicate"))}</span>`;
        dupItem.addEventListener("click", () => {
          closeContextMenu();
          onDuplicateEntry(node.path);
        });
        menu.appendChild(dupItem);
      }

      if (onDownloadFile) {
        const dlItem = document.createElement("button");
        dlItem.type = "button";
        dlItem.className = "tree-context-item";
        dlItem.setAttribute("role", "menuitem");
        dlItem.innerHTML = `${icon("download")}<span>${escapeHtml(t("explorer.ctx.download"))}</span>`;
        dlItem.addEventListener("click", () => {
          closeContextMenu();
          onDownloadFile(node.path);
        });
        menu.appendChild(dlItem);
      }
    }

    const delItem = document.createElement("button");
    delItem.type = "button";
    delItem.className = "tree-context-item is-danger";
    delItem.setAttribute("role", "menuitem");
    delItem.innerHTML = `${icon("trash")}<span>${escapeHtml(t("common.delete"))}</span>`;
    delItem.addEventListener("click", () => {
      closeContextMenu();
      renamingTarget = null;
      pendingDeletePath = node.path;
      renderTree(currentEntries, currentActiveFileId);
    });
    menu.appendChild(delItem);

    menu.hidden = false;
    const menuWidth = 180;
    const menuHeight = node.isFolder ? 120 : 200;
    const posX = Math.min(clientX, Math.max(12, window.innerWidth - menuWidth - 12));
    const posY = Math.min(clientY, Math.max(12, window.innerHeight - menuHeight - 12));
    menu.style.left = `${Math.max(12, posX)}px`;
    menu.style.top = `${Math.max(12, posY)}px`;
  }

  projectSelect?.addEventListener("change", () => {
    pendingProjectDelete = false;
    syncProjectDeleteButton();
    onSwitchProject(projectSelect.value);
  }, listenOpts);

  btnNewProject?.addEventListener("click", () => {
    if (typeof onRequestNewProject === "function") {
      onRequestNewProject();
      return;
    }
    openInlineCreator({
      placeholder: t("explorer.project.newPlaceholder"),
      initialValue: "",
      ariaLabel: t("explorer.project.newAria"),
      onSubmit: async (rawVal) => {
        const clean = rawVal.trim();
        if (clean) {
          await onCreateProject(clean);
        }
      }
    });
  }, listenOpts);

  btnDeleteProject?.addEventListener("click", async () => {
    if (!pendingProjectDelete) {
      pendingProjectDelete = true;
      syncProjectDeleteButton();
      clearTimeout(pendingProjectDeleteTimer);
      pendingProjectDeleteTimer = window.setTimeout(() => {
        pendingProjectDeleteTimer = null;
        if (pendingProjectDelete) {
          pendingProjectDelete = false;
          syncProjectDeleteButton();
        }
      }, 3500);
      return;
    }
    clearTimeout(pendingProjectDeleteTimer);
    pendingProjectDeleteTimer = null;
    pendingProjectDelete = false;
    syncProjectDeleteButton();
    closeExplorerMenu();
    await onDeleteCurrentProject();
  }, listenOpts);

  function syncProjectDeleteButton() {
    if (!btnDeleteProject) return;
    if (pendingProjectDelete) {
      btnDeleteProject.className = "ide-overflow-item is-danger is-confirming";
      btnDeleteProject.setAttribute("aria-label", t("explorer.project.confirmDeleteAria"));
      btnDeleteProject.innerHTML = `${icon("alertTriangle")}<span>${escapeHtml(t("explorer.project.confirmDelete"))}</span>`;
    } else {
      btnDeleteProject.className = "ide-overflow-item is-danger";
      btnDeleteProject.setAttribute("aria-label", t("explorer.deleteProject.aria"));
      btnDeleteProject.innerHTML = `${icon("trash")}<span>${escapeHtml(t("explorer.deleteProject"))}</span>`;
    }
  }

  btnNewFile?.addEventListener("click", () => {
    const prefix = selectedFolderPath ? `${selectedFolderPath}/` : "";
    openInlineCreator({
      placeholder: t("explorer.newFile.placeholder"),
      initialValue: prefix,
      ariaLabel: t("explorer.newFile.promptAria"),
      onSubmit: async (val) => {
        const clean = validateUserPath(val);
        await onCreateEntry(clean, false);
      }
    });
  }, listenOpts);

  btnNewFolder?.addEventListener("click", () => {
    const prefix = selectedFolderPath ? `${selectedFolderPath}/` : "";
    openInlineCreator({
      placeholder: t("explorer.newFolder.placeholder"),
      initialValue: prefix,
      ariaLabel: t("explorer.newFolder.promptAria"),
      onSubmit: async (val) => {
        const clean = validateUserPath(val);
        await onCreateEntry(clean, true);
        collapsedFolders.delete(clean);
        selectedFolderPath = clean;
      }
    });
  }, listenOpts);

  btnImport?.addEventListener("click", () => {
    closeExplorerMenu();
    importInput?.click();
  }, listenOpts);

  async function processImportFileList(fileList) {
    if (!fileList || fileList.length === 0) return;

    const sourceProjectId = currentRenderedProjectId;
    const imported = [];
    const rejected = [];
    for (const file of fileList) {
      if (typeof file.size === "number" && file.size > MAX_IMPORT_FILE_BYTES) {
        rejected.push(t("explorer.import.tooLarge", { name: file.name }));
        continue;
      }
      const targetPath = selectedFolderPath ? `${selectedFolderPath}/${file.name}` : file.name;
      let cleanPath;
      try {
        cleanPath = validateUserPath(targetPath);
      } catch {
        rejected.push(t("explorer.import.invalidName", { name: file.name }));
        continue;
      }
      let decoded;
      try {
        const buffer = await file.arrayBuffer();
        if (currentRenderedProjectId !== sourceProjectId) return;
        decoded = decodeImportedFile(new Uint8Array(buffer), file.name, {
          allowBinaryAssets: true
        });
      } catch {
        rejected.push(t("explorer.import.readError", { name: file.name }));
        continue;
      }
      if (!decoded.ok) {
        rejected.push(`${file.name} (${decoded.reason})`);
        continue;
      }
      imported.push({
        path: cleanPath,
        content: decoded.text,
        isBinary: Boolean(decoded.isBinary),
        base64: decoded.base64 || null
      });
    }

    if (currentRenderedProjectId !== sourceProjectId) return;
    const rejectedMsg = rejected.length > 0 ? t("explorer.import.rejectedSummary", { list: rejected.join(", ") }) : "";
    if (imported.length === 0) {
      if (rejectedMsg) setAutosaveStatus(rejectedMsg);
      return;
    }

    const existingFiles = new Set(currentEntries.filter((e) => !e.isFolder).map((e) => e.path));
    const conflicts = imported.filter((item) => existingFiles.has(item.path));
    if (conflicts.length === 0) {
      await onImportFiles(imported);
      if (currentRenderedProjectId === sourceProjectId && rejectedMsg) {
        setAutosaveStatus(rejectedMsg);
      }
      return;
    }

    // Hay archivos con el mismo nombre: no se pisa nada sin una confirmación explícita.
    openImportOverwriteConfirm(conflicts.map((c) => c.path), async () => {
      if (currentRenderedProjectId !== sourceProjectId) return;
      await onImportFiles(imported);
      if (currentRenderedProjectId === sourceProjectId && rejectedMsg) {
        setAutosaveStatus(rejectedMsg);
      }
    }, rejectedMsg);
  }

  importInput?.addEventListener("change", async () => {
    const fileList = importInput.files ? [...importInput.files] : [];
    importInput.value = "";
    await processImportFileList(fileList);
  }, listenOpts);

  treeContainer?.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    treeContainer.classList.add("is-drag-over");
  }, listenOpts);

  treeContainer?.addEventListener("dragleave", (event) => {
    if (!treeContainer.contains(event.relatedTarget)) {
      treeContainer.classList.remove("is-drag-over");
    }
  }, listenOpts);

  treeContainer?.addEventListener("drop", async (event) => {
    event.preventDefault();
    treeContainer.classList.remove("is-drag-over");
    const fileList = event.dataTransfer?.files ? [...event.dataTransfer.files] : [];
    if (fileList.length > 0) {
      await processImportFileList(fileList);
    }
  }, listenOpts);

  function openImportOverwriteConfirm(conflictPaths, onConfirm, rejectedMsg) {
    if (!inlineSlot) return;
    inlineSlot.hidden = false;
    inlineSlot.innerHTML = "";

    const box = document.createElement("div");
    box.className = "explorer-import-confirm";
    box.setAttribute("role", "alertdialog");
    box.setAttribute("aria-label", t("explorer.import.confirmAria"));

    const msg = document.createElement("p");
    msg.className = "explorer-inline-error";
    const shown = conflictPaths.slice(0, 3).join(", ");
    const more = conflictPaths.length > 3 ? t("explorer.import.conflictMore", { count: conflictPaths.length - 3 }) : "";
    msg.textContent =
      conflictPaths.length === 1
        ? t("explorer.import.conflictOne", { shown })
        : t("explorer.import.conflictMany", { shown, more });

    const actions = document.createElement("div");
    actions.className = "tree-confirm-bar";

    const replaceBtn = document.createElement("button");
    replaceBtn.type = "button";
    replaceBtn.className = "tree-confirm-delete";
    replaceBtn.textContent = t("explorer.import.replace");

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "tree-icon-btn";
    cancelBtn.setAttribute("aria-label", t("explorer.import.cancelAria"));
    cancelBtn.innerHTML = icon("x");

    const close = () => {
      inlineSlot.hidden = true;
      inlineSlot.innerHTML = "";
    };
    replaceBtn.addEventListener("click", async () => {
      close();
      await onConfirm();
    });
    const handleCancel = () => {
      close();
      setAutosaveStatus(
        rejectedMsg ? t("explorer.import.cancelledWithRejected", { rejected: rejectedMsg }) : t("explorer.import.cancelled")
      );
    };
    cancelBtn.addEventListener("click", handleCancel);
    box.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        handleCancel();
      }
    });

    actions.append(replaceBtn, cancelBtn);
    box.append(msg, actions);
    inlineSlot.appendChild(box);
    replaceBtn.focus();
  }

  btnExport?.addEventListener("click", () => {
    closeExplorerMenu();
    onDownloadActiveFile();
  }, listenOpts);

  btnExportZip?.addEventListener("click", () => {
    closeExplorerMenu();
    onExportProjectZip?.();
  }, listenOpts);

  btnCloudBackup?.addEventListener("click", () => {
    closeExplorerMenu();
    onCloudBackupProject?.();
  }, listenOpts);

  btnOfflineRepo?.addEventListener("click", () => {
    closeExplorerMenu();
    onSaveRepoOffline?.();
  }, listenOpts);

  function bindInlineFormKeydown(form, focusable, onCancel) {
    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      } else if (event.key === "Tab") {
        const idx = focusable.indexOf(document.activeElement);
        if (event.shiftKey && idx <= 0) {
          event.preventDefault();
          focusable[focusable.length - 1].focus();
        } else if (!event.shiftKey && idx === focusable.length - 1) {
          event.preventDefault();
          focusable[0].focus();
        }
      }
    });
  }

  function openInlineCreator({ placeholder, initialValue, ariaLabel, onSubmit }) {
    if (!inlineSlot) return;
    inlineSlot.hidden = false;
    inlineSlot.innerHTML = "";

    const form = document.createElement("form");
    form.className = "inline-edit-form";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "inline-edit-input";
    input.placeholder = placeholder;
    input.value = initialValue;
    input.spellcheck = false;
    input.autocapitalize = "off";
    input.autocomplete = "off";
    input.setAttribute("aria-label", ariaLabel);

    const okBtn = document.createElement("button");
    okBtn.type = "submit";
    okBtn.className = "tree-icon-btn";
    okBtn.setAttribute("aria-label", t("common.confirm"));
    okBtn.innerHTML = icon("check");

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "tree-icon-btn";
    cancelBtn.setAttribute("aria-label", t("common.cancel"));
    cancelBtn.innerHTML = icon("x");

    const errEl = document.createElement("p");
    errEl.className = "explorer-inline-error";
    errEl.hidden = true;

    const close = () => {
      inlineSlot.hidden = true;
      inlineSlot.innerHTML = "";
    };

    cancelBtn.addEventListener("click", close);
    bindInlineFormKeydown(form, [input, okBtn, cancelBtn], close);

    let submitting = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitting) return;
      const val = input.value;
      submitting = true;
      okBtn.disabled = true;
      try {
        await onSubmit(val);
        close();
      } catch (error) {
        errEl.hidden = false;
        errEl.textContent = error instanceof Error ? error.message : "No se pudo crear el elemento.";
        input.focus();
      } finally {
        submitting = false;
        okBtn.disabled = false;
      }
    });

    form.append(input, okBtn, cancelBtn);
    inlineSlot.append(form, errEl);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function syncFolderStateAfterRename(oldPath, targetPath, isFolder) {
    if (isFolder) {
      const oldPrefix = `${oldPath}/`;
      if (selectedFolderPath === oldPath) {
        selectedFolderPath = targetPath;
      } else if (selectedFolderPath.startsWith(oldPrefix)) {
        selectedFolderPath = `${targetPath}/${selectedFolderPath.slice(oldPrefix.length)}`;
      }
      const nextCollapsed = new Set();
      for (const folderPath of collapsedFolders) {
        if (folderPath === oldPath) {
          nextCollapsed.add(targetPath);
        } else if (folderPath.startsWith(oldPrefix)) {
          nextCollapsed.add(`${targetPath}/${folderPath.slice(oldPrefix.length)}`);
        } else {
          nextCollapsed.add(folderPath);
        }
      }
      collapsedFolders.clear();
      for (const folderPath of nextCollapsed) {
        collapsedFolders.add(folderPath);
      }
    }
    const targetParentIdx = targetPath.lastIndexOf("/");
    if (targetParentIdx > 0) {
      const parts = targetPath.slice(0, targetParentIdx).split("/");
      let accum = "";
      for (const part of parts) {
        accum = accum ? `${accum}/${part}` : part;
        collapsedFolders.delete(accum);
      }
    }
  }

  function openInlineMovePicker(node) {
    if (!inlineSlot || !node) return;
    inlineSlot.hidden = false;
    inlineSlot.innerHTML = "";

    const folders = collectMoveTargetFolders(currentEntries, node.path, node.isFolder);
    const form = document.createElement("form");
    form.className = "explorer-move-form";
    form.setAttribute("aria-label", t("explorer.move.formAria", { name: node.name }));

    const header = document.createElement("div");
    header.className = "explorer-move-header";
    const titleEl = document.createElement("span");
    titleEl.className = "explorer-move-title";
    titleEl.textContent = t("explorer.move.title", { name: node.name });
    header.appendChild(titleEl);

    const select = document.createElement("select");
    select.className = "inline-edit-select";
    select.setAttribute("aria-label", t("explorer.move.selectAria"));
    for (const folder of folders) {
      const opt = document.createElement("option");
      opt.value = folder.value;
      opt.textContent = folder.isCurrent ? t("explorer.move.currentSuffix", { label: folder.label }) : folder.label;
      if (folder.isCurrent) {
        opt.selected = true;
      }
      select.appendChild(opt);
    }

    const customInput = document.createElement("input");
    customInput.type = "text";
    customInput.className = "inline-edit-input";
    customInput.placeholder = t("explorer.move.customPlaceholder");
    customInput.spellcheck = false;
    customInput.autocapitalize = "off";
    customInput.autocomplete = "off";
    customInput.setAttribute("aria-label", t("explorer.move.customAria"));

    select.addEventListener("change", () => {
      customInput.value = "";
    });

    const actions = document.createElement("div");
    actions.className = "explorer-move-actions";

    const moveBtn = document.createElement("button");
    moveBtn.type = "submit";
    moveBtn.className = "btn btn-primary btn-sm explorer-move-submit";
    moveBtn.innerHTML = `${icon("check")}<span>${escapeHtml(t("explorer.move.submit"))}</span>`;

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "btn btn-ghost btn-sm";
    cancelBtn.setAttribute("aria-label", t("explorer.move.cancelAria"));
    cancelBtn.textContent = t("common.cancel");

    const errEl = document.createElement("p");
    errEl.className = "explorer-inline-error";
    errEl.hidden = true;

    const close = () => {
      inlineSlot.hidden = true;
      inlineSlot.innerHTML = "";
    };

    cancelBtn.addEventListener("click", close);
    bindInlineFormKeydown(form, [select, customInput, moveBtn, cancelBtn], close);

    let submitting = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitting) return;
      errEl.hidden = true;
      const chosenFolder = customInput.value.trim() ? customInput.value.trim() : select.value;
      let targetPath;
      try {
        targetPath = buildMovedEntryPath(node.path, chosenFolder, node.isFolder);
      } catch (error) {
        errEl.hidden = false;
        errEl.textContent = error instanceof Error ? error.message : t("explorer.move.invalidDest");
        customInput.focus();
        return;
      }
      if (targetPath === node.path) {
        close();
        return;
      }
      submitting = true;
      moveBtn.disabled = true;
      try {
        await onRenameEntry(node.path, targetPath, node.isFolder);
        syncFolderStateAfterRename(node.path, targetPath, node.isFolder);
        close();
        setAutosaveStatus(t("explorer.move.movedStatus", { path: targetPath }));
      } catch (error) {
        errEl.hidden = false;
        errEl.textContent = error instanceof Error ? error.message : t("explorer.move.error");
        select.focus();
      } finally {
        submitting = false;
        moveBtn.disabled = false;
      }
    });

    actions.append(moveBtn, cancelBtn);
    form.append(header, select, customInput, actions);
    inlineSlot.append(form, errEl);
    select.focus();
  }

  let lastRemoteRepos = [];
  let currentRenderedProjectId = "";
  let lastProjectsSignature = null;

  function renderProjects(projects, activeProjectId, remoteGithubRepos = null) {
    closeContextMenu();
    closeExplorerMenu();
    if (Array.isArray(remoteGithubRepos)) {
      lastRemoteRepos = remoteGithubRepos;
    }
    if (currentRenderedProjectId !== activeProjectId) {
      currentRenderedProjectId = activeProjectId;
      selectedFolderPath = "";
      pendingDeletePath = null;
      renamingTarget = null;
      pendingProjectDelete = false;
      collapsedFolders.clear();
      lastStructureSignature = null;
      if (treeContainer) {
        treeContainer.scrollTop = 0;
      }
      if (inlineSlot) {
        inlineSlot.hidden = true;
        inlineSlot.innerHTML = "";
      }
      syncProjectDeleteButton();
    }
    if (!projectSelect) return;
    const sig =
      `${activeProjectId}|` +
      projects.map((p) => `${p.id}:${p.kind}:${p.name}:${p.offlineCached ? 1 : 0}`).join(",") +
      `|${lastRemoteRepos.map((r) => `${r?.full_name || ""}:${r?.default_branch || ""}`).join(",")}`;
    if (sig === lastProjectsSignature && projectSelect.value === activeProjectId) {
      return;
    }
    lastProjectsSignature = sig;
    projectSelect.innerHTML = "";

    const localProjects = projects.filter((p) => p.kind !== "github");
    const githubProjects = projects.filter((p) => p.kind === "github");

    const localGroup = document.createElement("optgroup");
    localGroup.label = t("explorer.project.localGroup");
    for (const proj of localProjects) {
      const opt = document.createElement("option");
      opt.value = proj.id;
      opt.textContent = proj.name;
      localGroup.appendChild(opt);
    }
    projectSelect.appendChild(localGroup);

    if (githubProjects.length > 0 || lastRemoteRepos.length > 0) {
      const ghGroup = document.createElement("optgroup");
      ghGroup.label = t("explorer.project.githubGroup");

      const seenRepos = new Set();
      for (const proj of githubProjects) {
        const opt = document.createElement("option");
        opt.value = proj.id;
        opt.textContent = proj.offlineCached ? `${proj.name} [Offline]` : proj.name;
        ghGroup.appendChild(opt);
        if (proj.github?.owner && proj.github?.repo) {
          seenRepos.add(`${proj.github.owner}/${proj.github.repo}`.toLowerCase());
        }
      }

      for (const remote of lastRemoteRepos) {
        if (!remote?.full_name) continue;
        if (seenRepos.has(remote.full_name.toLowerCase())) continue;
        const branch = remote.default_branch || "main";
        const opt = document.createElement("option");
        opt.value = `ghlive::${remote.full_name}::${branch}`;
        opt.textContent = remote.full_name;
        ghGroup.appendChild(opt);
      }

      projectSelect.appendChild(ghGroup);
    }

    projectSelect.value = activeProjectId;

    if (btnDeleteProject) {
      btnDeleteProject.disabled = projects.length <= 1;
    }
  }

  let activeLongPressTimer = null;
  let activeLongPressTriggered = false;
  let activeLongPressResetTimer = null;
  let touchStartX = 0;
  let touchStartY = 0;

  const clearLongPress = () => {
    if (activeLongPressTimer) {
      clearTimeout(activeLongPressTimer);
      activeLongPressTimer = null;
    }
    if (cancelActiveLongPress === clearLongPress) {
      cancelActiveLongPress = null;
    }
  };

  if (treeContainer) {
    treeContainer.addEventListener("contextmenu", (event) => {
      const row = event.target?.closest?.(".tree-row");
      const entry = row ? rowRefsByPath.get(row.dataset.path) : null;
      if (!entry) return;
      event.preventDefault();
      event.stopPropagation();
      openContextMenu(entry.node, event.clientX, event.clientY);
    }, listenOpts);

    treeContainer.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" || event.isPrimary === false) return;
      const row = event.target?.closest?.(".tree-row");
      const entry = row ? rowRefsByPath.get(row.dataset.path) : null;
      if (!entry || event.target?.closest?.(".tree-node-actions, .tree-confirm-bar, form, input")) {
        clearLongPress();
        return;
      }
      touchStartX = event.clientX;
      touchStartY = event.clientY;
      activeLongPressTriggered = false;
      cancelActiveLongPress?.();
      cancelActiveLongPress = clearLongPress;
      activeLongPressTimer = window.setTimeout(() => {
        activeLongPressTimer = null;
        if (cancelActiveLongPress === clearLongPress) {
          cancelActiveLongPress = null;
        }
        activeLongPressTriggered = true;
        openContextMenu(entry.node, touchStartX, touchStartY);
      }, 500);
    }, passiveOpts);

    treeContainer.addEventListener("pointermove", (event) => {
      if (activeLongPressTimer && event.pointerType === "touch") {
        const dist = Math.hypot(event.clientX - touchStartX, event.clientY - touchStartY);
        if (dist > 8) {
          clearLongPress();
        }
      }
    }, passiveOpts);

    treeContainer.addEventListener("pointerup", (event) => {
      clearLongPress();
      if (activeLongPressTriggered) {
        event.preventDefault();
        event.stopPropagation();
        clearTimeout(activeLongPressResetTimer);
        activeLongPressResetTimer = window.setTimeout(() => {
          activeLongPressTriggered = false;
          activeLongPressResetTimer = null;
        }, 350);
      }
    }, listenOpts);

    treeContainer.addEventListener("pointercancel", () => {
      clearLongPress();
      activeLongPressTriggered = false;
    }, passiveOpts);

    treeContainer.addEventListener("keydown", (event) => {
      const key = event?.key;
      if (!["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End"].includes(key)) return;
      if (event.target?.tagName === "INPUT" || event.target?.tagName === "SELECT") return;
      const buttons = Array.from(treeContainer.querySelectorAll(".tree-node-btn"));
      if (buttons.length === 0) return;
      const currentBtn = event.target?.closest?.(".tree-node-btn") || buttons.find((b) => b.getAttribute("aria-current") === "page") || buttons[0];
      const idx = Math.max(0, buttons.indexOf(currentBtn));
      const row = currentBtn?.closest?.(".tree-row");
      const entry = row ? rowRefsByPath.get(row.dataset.path) : null;

      if (key === "ArrowDown") {
        event.preventDefault();
        buttons[Math.min(buttons.length - 1, idx + 1)]?.focus?.();
      } else if (key === "ArrowUp") {
        event.preventDefault();
        buttons[Math.max(0, idx - 1)]?.focus?.();
      } else if (key === "Home") {
        event.preventDefault();
        buttons[0]?.focus?.();
      } else if (key === "End") {
        event.preventDefault();
        buttons[buttons.length - 1]?.focus?.();
      } else if (key === "ArrowRight" && entry?.node?.isFolder) {
        if (collapsedFolders.has(entry.node.path)) {
          event.preventDefault();
          collapsedFolders.delete(entry.node.path);
          selectedFolderPath = entry.node.path;
          renderTree(currentEntries, currentActiveFileId);
          rowRefsByPath.get(entry.node.path)?.mainBtnEl?.focus?.();
        } else if (idx + 1 < buttons.length) {
          event.preventDefault();
          buttons[idx + 1]?.focus?.();
        }
      } else if (key === "ArrowLeft" && entry?.node?.isFolder && !collapsedFolders.has(entry.node.path)) {
        event.preventDefault();
        collapsedFolders.add(entry.node.path);
        renderTree(currentEntries, currentActiveFileId);
        rowRefsByPath.get(entry.node.path)?.mainBtnEl?.focus?.();
      }
    }, listenOpts);

    treeContainer.addEventListener("click", async (event) => {
      const actionEl = event.target?.closest?.("[data-tree-action]");
      const row = event.target?.closest?.(".tree-row");
      const entry = row ? rowRefsByPath.get(row.dataset.path) : null;
      if (!actionEl || !entry) return;

      const action = actionEl.dataset.treeAction;
      const node = entry.node;

      if (activeLongPressTriggered && (action === "toggle-folder" || action === "select-file")) {
        activeLongPressTriggered = false;
        return;
      }

      if (action === "toggle-folder") {
        if (collapsedFolders.has(node.path)) {
          collapsedFolders.delete(node.path);
          selectedFolderPath = node.path;
        } else {
          collapsedFolders.add(node.path);
          const folderPrefix = `${node.path}/`;
          if (selectedFolderPath === node.path || selectedFolderPath.startsWith(folderPrefix)) {
            selectedFolderPath = "";
          }
        }
        renderTree(currentEntries, currentActiveFileId);
        return;
      }

      if (action === "select-file") {
        const idx = node.path.lastIndexOf("/");
        selectedFolderPath = idx > 0 ? node.path.slice(0, idx) : "";
        updateSelection(node.path);
        onSelectFile(node.path);
        return;
      }

      if (action === "confirm-delete") {
        pendingDeletePath = null;
        if (node.isFolder) {
          const folderPrefix = `${node.path}/`;
          if (selectedFolderPath === node.path || selectedFolderPath.startsWith(folderPrefix)) {
            selectedFolderPath = "";
          }
          for (const folderPath of Array.from(collapsedFolders)) {
            if (folderPath === node.path || folderPath.startsWith(folderPrefix)) {
              collapsedFolders.delete(folderPath);
            }
          }
        } else if (selectedFolderPath === node.path) {
          selectedFolderPath = "";
        }
        await onDeleteEntry(node.path, node.isFolder);
        return;
      }

      if (action === "cancel-delete") {
        pendingDeletePath = null;
        renderTree(currentEntries, currentActiveFileId);
        return;
      }

      if (action === "rename") {
        pendingDeletePath = null;
        renamingTarget = { path: node.path, isFolder: node.isFolder };
        renderTree(currentEntries, currentActiveFileId);
        return;
      }

      if (action === "delete") {
        renamingTarget = null;
        pendingDeletePath = node.path;
        renderTree(currentEntries, currentActiveFileId);
      }
    }, listenOpts);
  }

  function updateSelection(activeFileId) {
    currentActiveFileId = activeFileId;
    for (const ref of rowRefsByPath.values()) {
      const { node, rowEl, mainBtnEl } = ref;
      const isActiveFile = !node.isFolder && node.path === activeFileId;
      const isSelectedFolder = node.isFolder && node.path === selectedFolderPath;
      rowEl.classList.toggle("is-active", isActiveFile);
      rowEl.classList.toggle("is-selected-folder", isSelectedFolder);
      if (isActiveFile) {
        mainBtnEl.setAttribute("aria-current", "page");
      } else {
        mainBtnEl.removeAttribute("aria-current");
      }
    }
  }

  function renderTree(entries, activeFileId) {
    currentEntries = entries;
    currentActiveFileId = activeFileId;
    closeContextMenu();

    if (!treeContainer) return;

    const hierarchy = buildHierarchy(entries);
    const flatRows = flattenVisibleTree(hierarchy, 0, collapsedFolders);

    const canIncrementallyUpdate = !renamingTarget && !pendingDeletePath;
    const structureSignature = canIncrementallyUpdate
      ? flatRows
          .map((n) => `${n.isFolder ? (collapsedFolders.has(n.path) ? "C" : "O") : "F"}:${n.depth}:${n.path}`)
          .join("\n")
      : null;

    if (
      canIncrementallyUpdate &&
      lastStructureSignature !== null &&
      structureSignature === lastStructureSignature &&
      rowRefsByPath.size === flatRows.length &&
      treeContainer.childElementCount === flatRows.length
    ) {
      updateSelection(activeFileId);
      return;
    }

    const prevScrollTop = treeContainer.scrollTop;
    treeContainer.innerHTML = "";
    rowRefsByPath.clear();
    lastStructureSignature = structureSignature;

    const fragment = document.createDocumentFragment();

    for (const node of flatRows) {
      const li = document.createElement("li");

      if (renamingTarget && renamingTarget.path === node.path) {
        li.appendChild(buildInlineRenameRow(node));
        fragment.appendChild(li);
        continue;
      }

      const depthClass = `tree-depth-${Math.min(node.depth, 6)}`;
      const isActiveFile = !node.isFolder && node.path === activeFileId;
      const isSelectedFolder = node.isFolder && node.path === selectedFolderPath;

      const row = document.createElement("div");
      row.dataset.path = node.path;
      row.className = [
        "tree-row",
        depthClass,
        isActiveFile ? "is-active" : "",
        isSelectedFolder ? "is-selected-folder" : ""
      ]
        .filter(Boolean)
        .join(" ");

      const mainBtn = document.createElement("button");
      mainBtn.type = "button";
      mainBtn.className = "tree-node-btn";
      if (isActiveFile) {
        mainBtn.setAttribute("aria-current", "page");
      }

      if (node.isFolder) {
        const isCollapsed = collapsedFolders.has(node.path);
        mainBtn.dataset.treeAction = "toggle-folder";
        mainBtn.setAttribute("aria-expanded", String(!isCollapsed));
        mainBtn.innerHTML = `
          ${icon(isCollapsed ? "chevronRight" : "chevronDown")}
          ${icon(isCollapsed ? "folder" : "folderOpen")}
          <span class="file-tree-name">${escapeHtml(node.name)}</span>
        `;
      } else {
        const meta = inferFileMeta(node.path);
        const vis = typeof getLanguageVisualMeta === "function" ? getLanguageVisualMeta(node.path) : null;
        const langId = vis?.id ? String(vis.id).replace(/[^a-z0-9-]/gi, "") : "";
        const leadingVisual = vis?.id
          ? `<span class="lang-badge lang-badge-${escapeHtml(langId || "text")}" aria-hidden="true">${getLanguageIconSvg(vis.id)}</span>`
          : icon(meta.icon);
        mainBtn.dataset.treeAction = "select-file";
        mainBtn.innerHTML = `
          ${leadingVisual}
          <span class="file-tree-name">${escapeHtml(node.name)}</span>
        `;
      }

      row.appendChild(mainBtn);

      if (pendingDeletePath === node.path) {
        const confirmBar = document.createElement("div");
        confirmBar.className = "tree-confirm-bar";

        const yesBtn = document.createElement("button");
        yesBtn.type = "button";
        yesBtn.className = "tree-confirm-delete";
        yesBtn.dataset.treeAction = "confirm-delete";
        yesBtn.setAttribute("aria-label", t("explorer.delete.confirmAria", { name: node.name }));
        yesBtn.textContent = t("explorer.delete.confirmBtn");

        const noBtn = document.createElement("button");
        noBtn.type = "button";
        noBtn.className = "tree-icon-btn";
        noBtn.dataset.treeAction = "cancel-delete";
        noBtn.setAttribute("aria-label", t("explorer.delete.cancelAria"));
        noBtn.innerHTML = icon("x");

        confirmBar.append(yesBtn, noBtn);
        row.appendChild(confirmBar);
      } else {
        const actions = document.createElement("div");
        actions.className = "tree-node-actions";

        const renameBtn = document.createElement("button");
        renameBtn.type = "button";
        renameBtn.className = "tree-icon-btn";
        renameBtn.dataset.treeAction = "rename";
        renameBtn.setAttribute("aria-label", t("explorer.rename.btnAria", { name: node.name }));
        renameBtn.title = t("explorer.ctx.rename");
        renameBtn.innerHTML = icon("edit");

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "tree-icon-btn";
        delBtn.dataset.treeAction = "delete";
        delBtn.setAttribute("aria-label", t("explorer.delete.btnAria", { name: node.name }));
        delBtn.title = t("common.delete");
        delBtn.innerHTML = icon("trash");

        actions.append(renameBtn, delBtn);
        row.appendChild(actions);
      }

      rowRefsByPath.set(node.path, { node, rowEl: row, mainBtnEl: mainBtn });
      li.appendChild(row);
      fragment.appendChild(li);
    }

    treeContainer.appendChild(fragment);

    if (prevScrollTop > 0) {
      treeContainer.scrollTop = prevScrollTop;
    }
  }

  function buildInlineRenameRow(node) {
    const form = document.createElement("form");
    form.className = "inline-edit-form";

    const input = document.createElement("input");
    input.type = "text";
    input.className = "inline-edit-input";
    input.value = node.path;
    input.spellcheck = false;
    input.autocapitalize = "off";
    input.autocomplete = "off";
    input.setAttribute("aria-label", t("explorer.rename.inputAria", { name: node.name }));

    const okBtn = document.createElement("button");
    okBtn.type = "submit";
    okBtn.className = "tree-icon-btn";
    okBtn.setAttribute("aria-label", t("explorer.rename.saveAria"));
    okBtn.innerHTML = icon("check");

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "tree-icon-btn";
    cancelBtn.setAttribute("aria-label", t("explorer.rename.cancelAria"));
    cancelBtn.innerHTML = icon("x");

    const cancel = () => {
      renamingTarget = null;
      renderTree(currentEntries, currentActiveFileId);
    };

    cancelBtn.addEventListener("click", cancel);
    bindInlineFormKeydown(form, [input, okBtn, cancelBtn], cancel);

    const wrapper = document.createElement("div");

    const errEl = document.createElement("p");
    errEl.className = "explorer-inline-error";
    errEl.hidden = true;

    let submitting = false;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitting) return;
      const oldPath = node.path;
      const isFolder = node.isFolder;
      let targetPath;
      try {
        targetPath = validateUserPath(input.value);
      } catch (error) {
        errEl.hidden = false;
        errEl.textContent = error instanceof Error ? error.message : "Nombre inválido.";
        input.focus();
        return;
      }
      if (targetPath === oldPath) {
        renamingTarget = null;
        renderTree(currentEntries, currentActiveFileId);
        return;
      }
      submitting = true;
      okBtn.disabled = true;
      try {
        renamingTarget = null;
        await onRenameEntry(oldPath, targetPath, isFolder);
        syncFolderStateAfterRename(oldPath, targetPath, isFolder);
      } catch (error) {
        renamingTarget = { path: oldPath, isFolder };
        errEl.hidden = false;
        errEl.textContent = error instanceof Error ? error.message : "No se pudo renombrar.";
        input.focus();
      } finally {
        submitting = false;
        okBtn.disabled = false;
      }
    });

    form.append(input, okBtn, cancelBtn);
    wrapper.append(form, errEl);
    if (renameFocusRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(renameFocusRaf);
    }
    renameFocusRaf = window.requestAnimationFrame(() => {
      renameFocusRaf = 0;
      if (input.isConnected !== false) {
        input.focus();
        input.select();
      }
    });
    return wrapper;
  }

  function setAutosaveStatus(message) {
    if (autosaveLabel) {
      autosaveLabel.textContent = message;
    }
  }

  let lastOfflineRepoState = null;

  function setOfflineRepoState({ visible, isOfflineReady = false, pendingCount = 0, busy = false }) {
    lastOfflineRepoState = { visible, isOfflineReady, pendingCount, busy };
    if (btnCloudBackup) {
      btnCloudBackup.hidden = Boolean(visible);
    }
    if (!btnOfflineRepo) return;
    btnOfflineRepo.hidden = !visible;
    if (!visible) return;

    btnOfflineRepo.disabled = busy;
    btnOfflineRepo.classList.toggle("is-offline-ready", Boolean(isOfflineReady));
    const statusLabel = isOfflineReady
      ? t("explorer.offlineRepo.readyTitle")
      : pendingCount > 0
        ? t("explorer.offlineRepo.pendingTitle", { count: pendingCount })
        : t("explorer.offlineRepo.saveTitle");
    btnOfflineRepo.title = statusLabel;
    btnOfflineRepo.setAttribute("aria-label", statusLabel);
    const offlineLabelEl = btnOfflineRepo.querySelector?.(".explorer-menu-label");
    if (offlineLabelEl) {
      offlineLabelEl.textContent = isOfflineReady
        ? t("explorer.offlineRepo.readyLabel")
        : t("explorer.offlineRepo.saveLabel");
    }
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("studio:language-change", () => {
      syncProjectDeleteButton();
      if (lastOfflineRepoState) {
        setOfflineRepoState(lastOfflineRepoState);
      }
      if (projectSelect) {
        const groups = projectSelect.querySelectorAll?.("optgroup") || [];
        if (groups[0]) groups[0].label = t("explorer.project.localGroup");
        if (groups[1]) groups[1].label = t("explorer.project.githubGroup");
      }
      if (contextMenuEl) {
        contextMenuEl.setAttribute("aria-label", t("explorer.ctx.aria"));
      }
      lastProjectsSignature = null;
      lastStructureSignature = null;
      if (currentEntries?.length) {
        renderTree(currentEntries, currentActiveFileId);
      }
    }, listenOpts);
  }

  return {
    renderProjects,
    renderTree,
    setAutosaveStatus,
    setOfflineRepoState,
    refreshStorageIndicator,
    destroy() {
      clearLongPress();
      clearTimeout(activeLongPressResetTimer);
      clearTimeout(pendingProjectDeleteTimer);
      if (renameFocusRaf && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(renameFocusRaf);
        renameFocusRaf = 0;
      }
      closeContextMenu();
      closeExplorerMenu();
      controller?.abort();
      if (contextMenuEl) {
        contextMenuEl.remove();
        contextMenuEl = null;
      }
      rowRefsByPath.clear();
      lastStructureSignature = null;
      lastProjectsSignature = null;
    }
  };
}

export function buildHierarchy(entries) {
  const root = { children: new Map() };

  for (const item of entries) {
    const parts = item.path.split("/").filter(Boolean);
    let cursor = root;
    let accum = "";

    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      accum = accum ? `${accum}/${part}` : part;
      const isLast = i === parts.length - 1;
      const isFolder = isLast ? Boolean(item.isFolder) : true;

      if (!cursor.children.has(part)) {
        cursor.children.set(part, {
          name: part,
          path: accum,
          isFolder,
          children: new Map()
        });
      } else if (isFolder) {
        cursor.children.get(part).isFolder = true;
      }

      cursor = cursor.children.get(part);
    }
  }

  return root;
}

export function flattenVisibleTree(node, depth, collapsedFolders) {
  const items = [...node.children.values()];
  items.sort((a, b) => {
    if (a.isFolder !== b.isFolder) {
      return a.isFolder ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  const result = [];
  for (const child of items) {
    result.push({
      name: child.name,
      path: child.path,
      isFolder: child.isFolder,
      depth
    });

    if (child.isFolder && !collapsedFolders.has(child.path)) {
      result.push(...flattenVisibleTree(child, depth + 1, collapsedFolders));
    }
  }
  return result;
}
