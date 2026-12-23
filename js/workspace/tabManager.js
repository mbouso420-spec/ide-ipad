import { icon } from "../ui/icons.js";
import { getLanguageIconSvg, getLanguageVisualMeta } from "../editor/languageConfig.js";
import { t } from "../i18n/i18n.js";
import { readStoredValue, saveStoredValue } from "../utils/storage.js";

const SESSION_TABS_KEY_PREFIX = "ide.workspace.sessionTabs.";

export function readSessionTabsFallback(projectId) {
  if (!projectId) return null;
  try {
    const raw = readStoredValue(`${SESSION_TABS_KEY_PREFIX}${projectId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const openTabIds = Array.isArray(parsed.openTabIds)
      ? parsed.openTabIds.filter((id) => typeof id === "string" && id)
      : [];
    const activeFileId = typeof parsed.activeFileId === "string" && parsed.activeFileId
      ? parsed.activeFileId
      : null;
    return { openTabIds, activeFileId };
  } catch {
    return null;
  }
}

export function writeSessionTabsFallback(projectId, openTabIds, activeFileId) {
  if (!projectId) return;
  try {
    const cleanTabs = Array.isArray(openTabIds)
      ? openTabIds.filter((id) => typeof id === "string" && id).slice(0, 40)
      : [];
    saveStoredValue(
      `${SESSION_TABS_KEY_PREFIX}${projectId}`,
      JSON.stringify({
        openTabIds: cleanTabs,
        activeFileId: typeof activeFileId === "string" ? activeFileId : null,
        updatedAt: Date.now()
      })
    );
  } catch {
    // Almacenamiento lleno o bloqueado: IndexedDB sigue siendo la fuente principal
  }
}

/**
 * Gestiona la tira de pestañas abiertas, actualización incremental del indicador dirty,
 * desplazamiento del tab activo y persistencia de pestañas en el proyecto activo.
 */
export function createTabManager({
  tabStripEl,
  emptyQuickListEl,
  getFilesOnly,
  getOpenTabIds,
  getActiveFileId,
  getActiveProject,
  saveProjectState,
  saveProjectTabsState,
  isFileDirtyForProject,
  onOpenFile,
  onOpenInSplit,
  onRequestCloseTab,
  onAfterRenderTabs
}) {
  /** @type {Map<string, { wrapper: HTMLElement, selectBtn: HTMLButtonElement }>} */
  const tabElementsById = new Map();
  const listenerController = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = listenerController ? { signal: listenerController.signal } : undefined;
  let persistChain = Promise.resolve();

  tabStripEl?.addEventListener?.("click", (event) => {
    const closeBtn = event.target?.closest?.(".editor-tab-close");
    if (closeBtn) {
      const tabId = closeBtn.dataset?.tabId || closeBtn.closest?.(".editor-tab-item")?.dataset?.tabId;
      if (tabId) {
        event.stopPropagation();
        onRequestCloseTab?.(tabId);
      }
      return;
    }
    const splitBtn = event.target?.closest?.(".editor-tab-split");
    if (splitBtn) {
      const tabId = splitBtn.dataset?.tabId || splitBtn.closest?.(".editor-tab-item")?.dataset?.tabId;
      if (tabId) {
        event.stopPropagation();
        onOpenInSplit?.(tabId);
        if (typeof document !== "undefined" && typeof document.dispatchEvent === "function") {
          const splitEvent = typeof CustomEvent === "function"
            ? new CustomEvent("studio-open-in-split", { detail: { fileId: tabId } })
            : { type: "studio-open-in-split", detail: { fileId: tabId } };
          document.dispatchEvent(splitEvent);
        }
      }
      return;
    }
    const triggerBtn = event.target?.closest?.(".editor-tab-trigger");
    if (triggerBtn) {
      const tabId = triggerBtn.dataset?.tabId || triggerBtn.closest?.(".editor-tab-item")?.dataset?.tabId;
      if (tabId) {
        onOpenFile?.(tabId);
      }
    }
  }, listenOpts);

  tabStripEl?.addEventListener?.("auxclick", (event) => {
    if (event.button !== 1) return;
    const item = event.target?.closest?.(".editor-tab-item");
    const tabId = item?.dataset?.tabId;
    if (tabId) {
      event.preventDefault();
      event.stopPropagation();
      onRequestCloseTab?.(tabId);
    }
  }, listenOpts);

  emptyQuickListEl?.addEventListener?.("click", (event) => {
    const btn = event.target?.closest?.("button[data-file-id]");
    const fileId = btn?.dataset?.fileId;
    if (fileId) {
      onOpenFile?.(fileId);
    }
  }, listenOpts);

  function persistTabsState() {
    const activeProject = getActiveProject?.();
    if (!activeProject) return Promise.resolve();
    const projectId = activeProject.id;
    const nextTabs = [...(getOpenTabIds?.() || [])];
    const nextActive = getActiveFileId?.() ?? null;
    activeProject.openTabIds = nextTabs;
    activeProject.activeFileId = nextActive;
    // Espejo síncrono en localStorage para sobrevivir cierres abruptos de PWA en iPadOS
    writeSessionTabsFallback(projectId, nextTabs, nextActive);

    const task = async () => {
      if (typeof saveProjectTabsState === "function") {
        await saveProjectTabsState(projectId, nextTabs, nextActive);
        return;
      }
      await saveProjectState?.(activeProject);
    };

    const run = persistChain.then(task, task);
    persistChain = run.catch(() => {});
    return run;
  }

  function revealActiveTab() {
    if (!tabStripEl || typeof HTMLElement === "undefined") return;
    const activeEl = tabStripEl.querySelector(".editor-tab-item.is-active");
    if (!(activeEl instanceof HTMLElement)) return;
    const strip = tabStripEl.getBoundingClientRect();
    const tab = activeEl.getBoundingClientRect();
    if (tab.width >= strip.width) {
      tabStripEl.scrollLeft += tab.left - strip.left;
    } else if (tab.left < strip.left) {
      tabStripEl.scrollLeft -= strip.left - tab.left + 8;
    } else if (tab.right > strip.right) {
      tabStripEl.scrollLeft += tab.right - strip.right + 8;
    }
  }

  function updateTabDirtyBadge(fileId, isDirty) {
    const ref = tabElementsById.get(fileId);
    if (!ref) {
      renderTabs({ refreshSplit: false });
      return;
    }
    const existingBadge = ref.selectBtn.querySelector(".editor-tab-dirty");
    if (isDirty && !existingBadge) {
      const badge = document.createElement("span");
      badge.className = "editor-tab-dirty";
      badge.title = "Modificado frente al repositorio";
      badge.setAttribute("aria-label", "Modificado");
      ref.selectBtn.appendChild(badge);
    } else if (!isDirty && existingBadge) {
      existingBadge.remove();
    }
  }

  function renderTabs({ refreshSplit = true } = {}) {
    if (!tabStripEl) return;
    tabStripEl.innerHTML = "";
    tabElementsById.clear();

    const filesOnly = getFilesOnly?.() || [];
    const filesById = new Map(filesOnly.map((f) => [f.id, f]));
    const openTabIds = getOpenTabIds?.() || [];
    const activeFileId = getActiveFileId?.() ?? null;
    const fragment = typeof document.createDocumentFragment === "function"
      ? document.createDocumentFragment()
      : null;

    for (const tabId of openTabIds) {
      const file = filesById.get(tabId);
      if (!file) continue;

      const isActive = file.id === activeFileId;
      const dirty = Boolean(isFileDirtyForProject?.(file));
      const vis = getLanguageVisualMeta(file.path || file.lang);

      const wrapper = document.createElement("div");
      wrapper.className = isActive ? "editor-tab-item is-active" : "editor-tab-item";
      wrapper.dataset.tabId = file.id;

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.setAttribute("role", "tab");
      selectBtn.className = "editor-tab-trigger";
      selectBtn.dataset.tabId = file.id;
      selectBtn.title = file.path;
      selectBtn.setAttribute("aria-selected", String(isActive));

      const langBadge = document.createElement("span");
      langBadge.className = `lang-badge ${vis.cssClass}`;
      langBadge.setAttribute("aria-hidden", "true");
      langBadge.innerHTML = getLanguageIconSvg(vis.id);

      const nameSpan = document.createElement("span");
      nameSpan.className = "editor-tab-name";
      nameSpan.textContent = file.shortName;

      selectBtn.append(langBadge, nameSpan);

      if (dirty) {
        const dirtyDot = document.createElement("span");
        dirtyDot.className = "editor-tab-dirty";
        dirtyDot.title = t("tabs.dirty.title");
        dirtyDot.setAttribute("aria-label", t("tabs.dirty.aria"));
        selectBtn.appendChild(dirtyDot);
      }

      const splitBtn = document.createElement("button");
      splitBtn.type = "button";
      splitBtn.className = "editor-tab-split";
      splitBtn.dataset.tabId = file.id;
      splitBtn.title = t("tabs.split.title");
      splitBtn.setAttribute("aria-label", t("tabs.split.aria", { name: file.shortName }));
      splitBtn.innerHTML = icon("columns");

      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "editor-tab-close";
      closeBtn.dataset.tabId = file.id;
      closeBtn.setAttribute("aria-label", t("tabs.close.aria", { name: file.shortName }));
      closeBtn.innerHTML = icon("x");

      wrapper.append(selectBtn, splitBtn, closeBtn);
      tabElementsById.set(file.id, { wrapper, selectBtn });
      (fragment || tabStripEl).appendChild(wrapper);
    }

    if (fragment) {
      tabStripEl.appendChild(fragment);
    }
    revealActiveTab();
    onAfterRenderTabs?.({ refreshSplit });
  }

  function renderEmptyQuickList() {
    if (!emptyQuickListEl) return;
    emptyQuickListEl.innerHTML = "";
    const filesOnly = getFilesOnly?.() || [];
    const fragment = typeof document.createDocumentFragment === "function"
      ? document.createDocumentFragment()
      : null;
    for (const file of filesOnly.slice(0, 6)) {
      const vis = getLanguageVisualMeta(file.path || file.lang);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn";
      btn.dataset.fileId = file.id;

      const langBadge = document.createElement("span");
      langBadge.className = `lang-badge ${vis.cssClass}`;
      langBadge.setAttribute("aria-hidden", "true");
      langBadge.innerHTML = getLanguageIconSvg(vis.id);

      const nameSpan = document.createElement("span");
      nameSpan.textContent = file.shortName;

      btn.append(langBadge, nameSpan);
      (fragment || emptyQuickListEl).appendChild(btn);
    }
    if (fragment) {
      emptyQuickListEl.appendChild(fragment);
    }
  }

  return {
    persistTabsState,
    renderTabs,
    updateTabDirtyBadge,
    renderEmptyQuickList,
    destroy() {
      listenerController?.abort();
      tabElementsById.clear();
    }
  };
}
