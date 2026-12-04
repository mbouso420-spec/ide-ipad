import { applyDocumentEdit, createEditorManager } from "./editorManager.js";
import { safeCancelAnim, safeRequestAnim } from "./minimap.js";
import { isBinaryFile } from "../storage/fileImport.js";
import { icon } from "../ui/icons.js";

/**
 * Calcula el `scrollTop` proporcional para el panel destino dado el desplazamiento
 * actual del panel origen, acotando valores fuera de rango (p. ej. rebote elástico en iPadOS).
 */
export function computeProportionalScrollTop(sourceScrollTop, sourceMaxScroll, targetMaxScroll) {
  const safeSourceMax = Number(sourceMaxScroll) || 0;
  const safeTargetMax = Number(targetMaxScroll) || 0;
  if (safeSourceMax <= 0 || safeTargetMax <= 0) return 0;
  const clampedSourceTop = Math.max(0, Math.min(safeSourceMax, Number(sourceScrollTop) || 0));
  const ratio = clampedSourceTop / safeSourceMax;
  return Math.round(ratio * safeTargetMax);
}

function resolveScrollerEl(containerEl) {
  if (!containerEl || typeof containerEl.querySelector !== "function") return null;
  return containerEl.querySelector(".cm-scroller") || containerEl.querySelector(".editor-fallback-surface") || null;
}

/**
 * Controlador del segundo panel de edición en vista dividida (`split-mount`),
 * incluyendo redimensionamiento táctil/ratón y sincronización de estado con el panel principal.
 */
export function createSplitEditorController({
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
  getActiveProject,
  getActiveFileId,
  getFilesOnly,
  getOpenTabIds,
  ensureFileContentLoaded,
  isFileDirtyForProject,
  renderTabs,
  onDirtyChange,
  scheduleAutosave,
  onSyncMainDoc,
  onFocusMain
}) {
  let isSplitOpen = false;
  let splitActiveFileId = null;
  let openRequestSeq = 0;
  let initSplitPromise = null;
  let isDestroyed = false;
  /** @type {any} */
  let editorSplit = null;
  const listenerController = typeof AbortController === "function" ? new AbortController() : null;
  const listenerOpts = listenerController ? { signal: listenerController.signal } : undefined;
  let activeDragCleanup = null;

  // Estado de sincronización opcional de scroll vertical entre editor principal y panel dividido
  let isScrollSyncEnabled = false;
  let isSyncingScroll = false;
  let scrollSyncRaf = null;
  let scrollSyncUnlockRaf = null;
  let pendingSyncSource = null;
  let boundMainScroller = null;
  let boundSplitScroller = null;
  let btnSyncScroll = null;
  let createdSyncScrollBtn = false;

  const updateSyncScrollButtonUi = () => {
    if (!btnSyncScroll) return;
    btnSyncScroll.setAttribute("aria-pressed", String(isScrollSyncEnabled));
    btnSyncScroll.classList.toggle("is-active", isScrollSyncEnabled);
  };

  const flushScrollSync = () => {
    scrollSyncRaf = null;
    if (!isScrollSyncEnabled || !isSplitOpen || isDestroyed) return;
    const sourceKey = pendingSyncSource;
    pendingSyncSource = null;
    const sourceEl = sourceKey === "main" ? boundMainScroller : boundSplitScroller;
    const targetEl = sourceKey === "main" ? boundSplitScroller : boundMainScroller;
    if (!sourceEl || !targetEl) return;

    const sourceMax = Math.max(0, (sourceEl.scrollHeight || 0) - (sourceEl.clientHeight || 0));
    const targetMax = Math.max(0, (targetEl.scrollHeight || 0) - (targetEl.clientHeight || 0));
    const nextTop = computeProportionalScrollTop(sourceEl.scrollTop || 0, sourceMax, targetMax);

    if (Math.abs((targetEl.scrollTop || 0) - nextTop) < 1) return;

    isSyncingScroll = true;
    targetEl.scrollTop = nextTop;
    if (scrollSyncUnlockRaf) {
      safeCancelAnim(scrollSyncUnlockRaf);
    }
    scrollSyncUnlockRaf = safeRequestAnim(() => {
      scrollSyncUnlockRaf = null;
      isSyncingScroll = false;
    });
  };

  const scheduleScrollSync = (sourceKey) => {
    if (!isScrollSyncEnabled || !isSplitOpen || isDestroyed || isSyncingScroll) return;
    pendingSyncSource = sourceKey;
    if (!scrollSyncRaf) {
      scrollSyncRaf = safeRequestAnim(flushScrollSync);
    }
  };

  const onMainScroll = () => scheduleScrollSync("main");
  const onSplitScroll = () => scheduleScrollSync("split");

  const detachScrollSyncListeners = () => {
    if (scrollSyncRaf) {
      safeCancelAnim(scrollSyncRaf);
      scrollSyncRaf = null;
    }
    if (scrollSyncUnlockRaf) {
      safeCancelAnim(scrollSyncUnlockRaf);
      scrollSyncUnlockRaf = null;
    }
    isSyncingScroll = false;
    pendingSyncSource = null;
    boundMainScroller?.removeEventListener?.("scroll", onMainScroll);
    boundSplitScroller?.removeEventListener?.("scroll", onSplitScroll);
    boundMainScroller = null;
    boundSplitScroller = null;
  };

  const attachScrollSyncListeners = () => {
    detachScrollSyncListeners();
    if (!isScrollSyncEnabled || !isSplitOpen || isDestroyed) return;
    const mainScroller = resolveScrollerEl(editorMountEl);
    const splitScroller = resolveScrollerEl(splitBodyEl);
    if (!mainScroller || !splitScroller) return;
    boundMainScroller = mainScroller;
    boundSplitScroller = splitScroller;
    boundMainScroller.addEventListener?.("scroll", onMainScroll, { passive: true });
    boundSplitScroller.addEventListener?.("scroll", onSplitScroll, { passive: true });
  };

  const setScrollSyncEnabled = (nextEnabled) => {
    const resolved = typeof nextEnabled === "boolean" ? nextEnabled : !isScrollSyncEnabled;
    if (resolved === isScrollSyncEnabled) {
      if (isScrollSyncEnabled && isSplitOpen) {
        attachScrollSyncListeners();
      }
      return isScrollSyncEnabled;
    }
    isScrollSyncEnabled = resolved;
    updateSyncScrollButtonUi();
    if (isScrollSyncEnabled && isSplitOpen) {
      attachScrollSyncListeners();
    } else {
      detachScrollSyncListeners();
    }
    return isScrollSyncEnabled;
  };

  const onSyncScrollBtnClick = () => {
    setScrollSyncEnabled(!isScrollSyncEnabled);
  };
  const onSyncScrollBtnMousedown = (event) => {
    event?.preventDefault?.();
  };

  const ensureSyncScrollButton = () => {
    if (btnSyncScroll) return btnSyncScroll;
    const existing = splitMountEl?.querySelector?.("#btn-split-sync-scroll") || null;
    if (existing) {
      btnSyncScroll = existing;
    } else {
      const actionsContainer =
        splitMountEl?.querySelector?.(".editor-split-actions") ||
        btnCloseSplit?.parentElement ||
        splitFileSelectEl?.parentElement ||
        null;
      if (!actionsContainer || typeof document?.createElement !== "function") return null;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "btn-split-sync-scroll";
      btn.className = "btn btn-ghost btn-sm editor-split-sync-btn";
      btn.setAttribute("aria-pressed", "false");
      btn.setAttribute("aria-label", "Sincronizar scroll");
      btn.title = "Sincronizar scroll vertical entre ambos paneles";
      btn.innerHTML = `${icon("refreshCw")}<span class="editor-split-sync-label">Sincronizar scroll</span>`;
      if (
        typeof actionsContainer.insertBefore === "function" &&
        btnCloseSplit &&
        btnCloseSplit.parentElement === actionsContainer
      ) {
        actionsContainer.insertBefore(btn, btnCloseSplit);
      } else {
        actionsContainer.appendChild(btn);
      }
      btnSyncScroll = btn;
      createdSyncScrollBtn = true;
    }
    btnSyncScroll.addEventListener?.("click", onSyncScrollBtnClick, listenerOpts);
    btnSyncScroll.addEventListener?.("mousedown", onSyncScrollBtnMousedown, listenerOpts);
    updateSyncScrollButtonUi();
    return btnSyncScroll;
  };

  ensureSyncScrollButton();

  async function initSplitEditorIfNeeded() {
    if (editorSplit) return editorSplit;
    if (initSplitPromise) return initSplitPromise;
    initSplitPromise = (async () => {
      const instance = await createEditorManager({
        mountEl: splitBodyEl,
        enableMinimap: false,
        isSplitInstance: true,
        enableGlobalRuler: false,
        enableAutocomplete: false,
        onDocChange(filePath, newContent) {
          applyDocumentEdit({
            filePath,
            newContent,
            getFilesOnly,
            isFileDirtyForProject,
            renderTabs,
            onDirtyChange,
            getActiveProject,
            scheduleAutosave,
            onAfterEdit: (editedPath, editedContent) => {
              onSyncMainDoc?.(editedPath, editedContent);
            }
          });
        },
        onSelectionChange() {
          // En editor secundario no sobreescribe la selección del principal
        }
      });
      if (isDestroyed || !isSplitOpen) {
        instance.destroy?.();
        return null;
      }
      editorSplit = instance;
      return editorSplit;
    })();
    try {
      return await initSplitPromise;
    } finally {
      initSplitPromise = null;
    }
  }

  function populateSelect() {
    if (!splitFileSelectEl) return;
    const textFiles = getFilesOnly().filter((f) => f && !isBinaryFile(f));
    splitFileSelectEl.innerHTML = "";
    const frag = typeof document.createDocumentFragment === "function"
      ? document.createDocumentFragment()
      : null;
    for (const f of textFiles) {
      const opt = document.createElement("option");
      opt.value = f.id;
      opt.textContent = f.shortName;
      if (f.id === splitActiveFileId) {
        opt.selected = true;
      }
      if (frag) {
        frag.appendChild(opt);
      } else {
        splitFileSelectEl.appendChild(opt);
      }
    }
    if (frag) {
      splitFileSelectEl.appendChild(frag);
    }
    if (!splitActiveFileId || !textFiles.some((f) => f.id === splitActiveFileId)) {
      splitFileSelectEl.value = "";
    }
  }

  async function openFile(file) {
    if (!file || !editorSplit) return;
    if (isBinaryFile(file)) {
      if (splitFileSelectEl) {
        splitFileSelectEl.value = splitActiveFileId || "";
      }
      return;
    }

    const reqId = ++openRequestSeq;
    if (typeof ensureFileContentLoaded === "function") {
      try {
        await ensureFileContentLoaded(file);
      } catch (err) {
        console.warn("No se pudo cargar archivo lazy para Split View:", err);
        if (reqId === openRequestSeq && splitFileSelectEl) {
          splitFileSelectEl.value = splitActiveFileId || "";
        }
        return;
      }
    }

    if (reqId !== openRequestSeq || isDestroyed || !isSplitOpen || !editorSplit) {
      return;
    }

    if (isBinaryFile(file)) {
      if (splitFileSelectEl) {
        splitFileSelectEl.value = splitActiveFileId || "";
      }
      return;
    }

    splitActiveFileId = file.id;
    editorSplit.openFile(file);
    if (splitTitleTextEl) splitTitleTextEl.textContent = file.shortName;
    populateSelect();
    if (isScrollSyncEnabled) {
      attachScrollSyncListeners();
    }
  }

  async function toggle(forceState, preferredFile = null) {
    const nextState = typeof forceState === "boolean" ? forceState : !isSplitOpen;
    if (nextState === isSplitOpen) return;
    isSplitOpen = nextState;

    if (btnEditorSplit) {
      btnEditorSplit.setAttribute("aria-pressed", String(isSplitOpen));
      btnEditorSplit.classList.toggle("is-active", isSplitOpen);
    }

    if (isSplitOpen) {
      ensureSyncScrollButton();
      editorStageEl?.classList.add("is-split");
      if (splitDividerEl) splitDividerEl.hidden = false;
      if (splitMountEl) splitMountEl.hidden = false;
      await initSplitEditorIfNeeded();
      if (!isSplitOpen) return;

      const textFiles = getFilesOnly().filter((f) => f && !isBinaryFile(f));
      const openTabIds = getOpenTabIds();
      const activeFileId = getActiveFileId();

      let targetFile = null;
      if (preferredFile && !isBinaryFile(preferredFile)) {
        targetFile = textFiles.find((f) => f.id === preferredFile.id) || preferredFile;
      } else if (openTabIds.length > 1) {
        const otherId = openTabIds.find((id) => id !== activeFileId && textFiles.some((f) => f.id === id));
        targetFile = textFiles.find((f) => f.id === otherId) || textFiles.find((f) => f.id === activeFileId) || textFiles[0] || null;
      } else if (activeFileId) {
        targetFile = textFiles.find((f) => f.id === activeFileId) || textFiles[0] || null;
      } else {
        targetFile = textFiles[0] || null;
      }

      populateSelect();
      if (targetFile) {
        await openFile(targetFile);
      } else if (splitTitleTextEl) {
        splitActiveFileId = null;
        splitTitleTextEl.textContent = "Sin archivo";
      }
      if (isScrollSyncEnabled) {
        attachScrollSyncListeners();
      }
    } else {
      openRequestSeq += 1;
      detachScrollSyncListeners();
      isScrollSyncEnabled = false;
      updateSyncScrollButtonUi();
      activeDragCleanup?.();
      activeDragCleanup = null;
      splitActiveFileId = null;
      if (splitTitleTextEl) splitTitleTextEl.textContent = "Sin archivo";
      editorStageEl?.classList.remove("is-split");
      if (splitDividerEl) splitDividerEl.hidden = true;
      if (splitMountEl) splitMountEl.hidden = true;
      if (editorMountEl) {
        editorMountEl.style.flex = "";
        editorMountEl.style.width = "";
      }
      if (splitMountEl) {
        splitMountEl.style.flex = "";
        splitMountEl.style.width = "";
      }
      if (editorSplit) {
        editorSplit.destroy?.();
        editorSplit = null;
      }
      onFocusMain?.();
    }
  }

  async function openInSplit(fileOrId) {
    if (isDestroyed || !fileOrId) return false;
    const files = getFilesOnly?.() || [];
    const targetFile = typeof fileOrId === "string"
      ? files.find((f) => f && f.id === fileOrId) || null
      : fileOrId;
    if (!targetFile || isBinaryFile(targetFile)) return false;

    if (!isSplitOpen) {
      await toggle(true, targetFile);
      return isSplitOpen && splitActiveFileId === targetFile.id;
    }

    await initSplitEditorIfNeeded();
    if (!isSplitOpen || isDestroyed || !editorSplit) return false;
    await openFile(targetFile);
    return splitActiveFileId === targetFile.id;
  }

  const onOpenInSplitEvent = (event) => {
    const fileId = event?.detail?.fileId;
    if (fileId) {
      void openInSplit(fileId);
    }
  };
  document?.addEventListener?.("studio-open-in-split", onOpenInSplitEvent, listenerOpts);

  btnEditorSplit?.addEventListener("click", () => void toggle(), listenerOpts);
  btnCloseSplit?.addEventListener("click", () => void toggle(false), listenerOpts);
  splitFileSelectEl?.addEventListener("change", () => {
    const chosen = getFilesOnly().find((f) => f.id === splitFileSelectEl.value);
    if (chosen) void openFile(chosen);
  }, listenerOpts);

  if (splitDividerEl && editorStageEl) {
    let startX = 0;
    let startLeftWidth = 0;
    let totalWidth = 0;
    let isDragging = false;
    let activePointerId = null;
    let pendingClientX = null;
    let dragRaf = null;

    const flushDragLayout = () => {
      dragRaf = null;
      if (!isDragging || totalWidth <= 0 || pendingClientX === null) return;
      const delta = pendingClientX - startX;
      const newLeft = startLeftWidth + delta;
      const leftPct = Math.max(20, Math.min(80, (newLeft / totalWidth) * 100));
      if (editorMountEl) editorMountEl.style.flex = `0 0 ${leftPct}%`;
      if (splitMountEl) splitMountEl.style.flex = `0 0 ${100 - leftPct}%`;
    };

    const onPointerMove = (e) => {
      if (!isDragging || totalWidth <= 0) return;
      if (activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
      pendingClientX = e.clientX;
      if (!dragRaf) {
        dragRaf = safeRequestAnim(flushDragLayout);
      }
    };

    const onPointerUp = (e) => {
      if (!isDragging) return;
      if (e && activePointerId !== null && e.pointerId !== undefined && e.pointerId !== activePointerId) return;
      if (dragRaf) {
        safeCancelAnim(dragRaf);
        dragRaf = null;
      }
      if (pendingClientX !== null && totalWidth > 0) {
        flushDragLayout();
      }
      pendingClientX = null;
      isDragging = false;
      if (activePointerId !== null) {
        try {
          splitDividerEl.releasePointerCapture?.(activePointerId);
        } catch {
          // Ignorar si ya fue liberado
        }
        activePointerId = null;
      }
      splitDividerEl.classList.remove("is-dragging");
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      activeDragCleanup = null;
    };

    splitDividerEl.addEventListener("lostpointercapture", onPointerUp, listenerOpts);
    splitDividerEl.addEventListener("pointerdown", (e) => {
      isDragging = true;
      activePointerId = e.pointerId ?? null;
      if (activePointerId !== null) {
        try {
          splitDividerEl.setPointerCapture?.(activePointerId);
        } catch {
          // Ignorar en entornos sin soporte
        }
      }
      startX = e.clientX;
      pendingClientX = e.clientX;
      startLeftWidth = editorMountEl ? editorMountEl.getBoundingClientRect().width : 0;
      totalWidth = editorStageEl.getBoundingClientRect().width;
      splitDividerEl.classList.add("is-dragging");
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerUp);
      activeDragCleanup = onPointerUp;
    }, listenerOpts);
  }

  keyboardRouter?.registerGlobalShortcut("ctrl+\\", () => void toggle());
  keyboardRouter?.registerGlobalShortcut("meta+\\", () => void toggle());

  return {
    toggle,
    openFile,
    openInSplit,
    setScrollSyncEnabled,
    isScrollSyncEnabled: () => isScrollSyncEnabled,
    isOpen: () => isSplitOpen,
    getActiveFileId: () => splitActiveFileId,
    refreshIfOpen() {
      if (isSplitOpen) {
        populateSelect();
      }
    },
    syncDoc(filePath, newContent) {
      editorSplit?.syncDoc(filePath, newContent);
    },
    setHardwareKeyboardMode(hardwareMode) {
      editorSplit?.setHardwareKeyboardMode?.(hardwareMode);
    },
    handleEntryRenamed(oldPath, newPath, isFolder) {
      let activeUpdated = false;
      if (splitActiveFileId === oldPath) {
        splitActiveFileId = newPath;
        activeUpdated = true;
      } else if (isFolder && splitActiveFileId && splitActiveFileId.startsWith(`${oldPath}/`)) {
        splitActiveFileId = `${newPath}${splitActiveFileId.slice(oldPath.length)}`;
        activeUpdated = true;
      }
      editorSplit?.renameFileStates?.(oldPath, newPath, isFolder);
      if (activeUpdated && splitTitleTextEl) {
        const renamedFile = getFilesOnly().find((f) => f.id === splitActiveFileId);
        splitTitleTextEl.textContent =
          renamedFile?.shortName || splitActiveFileId.split("/").pop() || splitActiveFileId;
      }
      if (isSplitOpen) {
        populateSelect();
      }
    },
    dropFileState(filePath, isFolder = false) {
      openRequestSeq += 1;
      editorSplit?.dropFileState?.(filePath, isFolder);
      const affectsActive =
        splitActiveFileId === filePath ||
        Boolean(isFolder && splitActiveFileId && splitActiveFileId.startsWith(`${filePath}/`));
      if (affectsActive) {
        splitActiveFileId = null;
        editorSplit?.clearActiveFile?.();
        if (splitTitleTextEl) {
          splitTitleTextEl.textContent = "Sin archivo";
        }
      }
      if (isSplitOpen) {
        populateSelect();
      }
    },
    syncOrDropPath(filePath, nextContent, { markDirty = false } = {}) {
      if (!editorSplit) return;
      if (markDirty) {
        if (editorSplit.getActiveFileId() === filePath) {
          editorSplit.replaceEntireDocument(nextContent);
        } else {
          editorSplit.dropFileState(filePath);
        }
        return;
      }
      if (typeof nextContent === "string") {
        editorSplit.syncDoc(filePath, nextContent);
      } else {
        editorSplit.dropFileState(filePath);
      }
    },
    replaceIfActive(fileId, code) {
      if (editorSplit && editorSplit.getActiveFileId() === fileId) {
        editorSplit.syncDoc(fileId, code);
      }
    },
    handleRemoteFileUpdated(filePath, updatedFile) {
      if (!editorSplit) return;
      if (splitActiveFileId === filePath && isBinaryFile(updatedFile)) {
        splitActiveFileId = null;
        editorSplit.dropFileState(filePath);
        if (splitTitleTextEl) splitTitleTextEl.textContent = "Sin archivo";
        if (isSplitOpen) populateSelect();
        return;
      }
      if (splitActiveFileId === filePath) {
        editorSplit.dropFileState(filePath);
        if (updatedFile?.contentLoaded === false) {
          void openFile(updatedFile);
          return;
        }
        editorSplit.openFile(updatedFile);
      } else {
        editorSplit.dropFileState(filePath);
      }
      if (isSplitOpen) {
        populateSelect();
      }
    },
    destroy() {
      isDestroyed = true;
      openRequestSeq += 1;
      detachScrollSyncListeners();
      isScrollSyncEnabled = false;
      updateSyncScrollButtonUi();
      document?.removeEventListener?.("studio-open-in-split", onOpenInSplitEvent);
      btnSyncScroll?.removeEventListener?.("click", onSyncScrollBtnClick);
      btnSyncScroll?.removeEventListener?.("mousedown", onSyncScrollBtnMousedown);
      if (createdSyncScrollBtn) {
        btnSyncScroll?.remove?.();
      }
      btnSyncScroll = null;
      createdSyncScrollBtn = false;
      activeDragCleanup?.();
      activeDragCleanup = null;
      listenerController?.abort();
      keyboardRouter?.unregisterGlobalShortcut?.("ctrl+\\");
      keyboardRouter?.unregisterGlobalShortcut?.("meta+\\");
      if (editorSplit) {
        editorSplit.destroy?.();
        editorSplit = null;
      }
      splitActiveFileId = null;
      isSplitOpen = false;
    }
  };
}
