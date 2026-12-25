import { icon } from "./icons.js";
import { t } from "../i18n/i18n.js";
import { keyboardRouter } from "./keyboardRouter.js";
import { getLanguageIconSvg, getLanguageVisualMeta } from "../editor/languageConfig.js";

/**
 * Parsea una consulta de apertura rápida separando el nombre de archivo de la línea de salto opcional.
 * Admite formatos como: "app.js:42", ":42" (para el archivo activo), "src/main.py:100".
 * @param {string} rawQuery
 * @returns {{ fileQuery: string, targetLine: number | null }}
 */
export function parseQuickOpenQuery(rawQuery) {
  const text = String(rawQuery || "").trim();
  const colonIdx = text.lastIndexOf(":");
  if (colonIdx === -1) {
    return { fileQuery: text, targetLine: null };
  }
  const afterColon = text.slice(colonIdx + 1).trim();
  if (/^\d+$/.test(afterColon)) {
    const lineNum = parseInt(afterColon, 10);
    return {
      fileQuery: text.slice(0, colonIdx).trim(),
      targetLine: lineNum > 0 ? lineNum : null
    };
  }
  return { fileQuery: text, targetLine: null };
}

/**
 * Paleta de apertura rápida de archivos (Cmd/Ctrl + P y botón de búsqueda en el Explorador),
 * ideal para saltar en un toque a cualquier archivo de un repositorio grande en el iPad o PC.
 */
export function initQuickOpenModal({
  getFiles,
  getActiveFile,
  onSelectFile,
  getCommands
}) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  const openBtn = document.getElementById("btn-quick-open");
  const dialog = document.getElementById("quick-open-dialog");
  const closeBtn = document.getElementById("btn-close-quick-open");
  const input = document.getElementById("quick-open-input");
  const listEl = document.getElementById("quick-open-list");

  let filtered = [];
  let renderedButtons = [];
  let activeIndex = 0;
  let lastHighlightedIndex = 0;
  let currentTargetLine = null;
  let focusRaf = 0;
  let focusTimer = null;
  let inputDebounceTimer = null;
  const INPUT_DEBOUNCE_MS = 80;

  function cancelPendingInputDebounce() {
    if (inputDebounceTimer !== null) {
      clearTimeout(inputDebounceTimer);
      inputDebounceTimer = null;
    }
  }

  function cancelPendingFocus() {
    if (focusRaf && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(focusRaf);
    }
    focusRaf = 0;
    if (focusTimer !== null) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
  }

  function clearQuickOpenCache() {
    filtered = [];
    renderedButtons = [];
    activeIndex = 0;
    lastHighlightedIndex = 0;
    currentTargetLine = null;
    if (listEl) {
      listEl.innerHTML = "";
    }
    input?.removeAttribute?.("aria-activedescendant");
  }

  function open(initialPrefix = "") {
    if (!dialog) return;
    cancelPendingInputDebounce();
    if (input) {
      input.value = initialPrefix;
    }
    activeIndex = 0;
    currentTargetLine = null;
    renderResults(initialPrefix);
    if (!dialog.open) {
      dialog.showModal();
    }
    keyboardRouter.pushModal({
      id: "quick-open-dialog",
      blockGlobalShortcuts: true,
      onEscape: () => close(),
      onKey: (event) => {
        const key = typeof event?.key === "string" ? event.key.toLowerCase() : "";
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && (key === "p" || key === "k")) {
          event.preventDefault();
          close();
          return true;
        }
        return false;
      }
    });
    cancelPendingFocus();
    const applyFocus = () => {
      focusRaf = 0;
      focusTimer = null;
      input?.focus();
      if (initialPrefix && typeof input?.setSelectionRange === "function") {
        input.setSelectionRange(initialPrefix.length, initialPrefix.length);
      }
    };
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      focusRaf = window.requestAnimationFrame(applyFocus);
    } else {
      focusTimer = setTimeout(applyFocus, 0);
    }
  }

  function close() {
    cancelPendingFocus();
    cancelPendingInputDebounce();
    clearQuickOpenCache();
    keyboardRouter.popModal("quick-open-dialog");
    dialog?.close();
  }

  openBtn?.addEventListener("click", () => open(""), listenOpts);
  closeBtn?.addEventListener("click", () => close(), listenOpts);

  dialog?.addEventListener("click", (event) => {
    if (event.target === dialog) {
      close();
    }
  }, listenOpts);

  dialog?.addEventListener("close", () => {
    if (dialog.open) return;
    cancelPendingFocus();
    cancelPendingInputDebounce();
    clearQuickOpenCache();
    keyboardRouter.popModal("quick-open-dialog");
  }, listenOpts);

  input?.addEventListener("input", () => {
    activeIndex = 0;
    cancelPendingInputDebounce();
    inputDebounceTimer = setTimeout(() => {
      inputDebounceTimer = null;
      if (dialog?.open !== false) {
        renderResults(input.value);
      }
    }, INPUT_DEBOUNCE_MS);
    if (typeof inputDebounceTimer?.unref === "function") inputDebounceTimer.unref();
  }, listenOpts);

  function flushPendingInput() {
    if (inputDebounceTimer !== null) {
      cancelPendingInputDebounce();
      renderResults(input.value);
    }
  }

  function activateItem(item) {
    if (!item) return;
    if (item.kind === "command") {
      close();
      try {
        item.cmd.run?.();
      } catch (err) {
        console.error("[CommandPalette] Error al ejecutar comando:", err);
      }
    } else {
      pickFile(item.file.path, currentTargetLine);
    }
  }

  input?.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      flushPendingInput();
      if (filtered.length > 0) {
        activeIndex = (activeIndex + 1) % filtered.length;
        syncHighlight();
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      flushPendingInput();
      if (filtered.length > 0) {
        activeIndex = (activeIndex - 1 + filtered.length) % filtered.length;
        syncHighlight();
      }
      return;
    }
    if (event.key === "Home") {
      if (filtered.length > 0) {
        event.preventDefault();
        flushPendingInput();
        activeIndex = 0;
        syncHighlight();
      }
      return;
    }
    if (event.key === "End") {
      if (filtered.length > 0) {
        event.preventDefault();
        flushPendingInput();
        activeIndex = filtered.length - 1;
        syncHighlight();
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      flushPendingInput();
      activateItem(filtered[activeIndex]);
    }
  }, listenOpts);

  const handleShortcutToggle = (prefix = "") => {
    if (dialog?.open) {
      close();
    } else {
      open(prefix);
    }
  };
  keyboardRouter.registerGlobalShortcut("ctrl+p", () => handleShortcutToggle(""));
  keyboardRouter.registerGlobalShortcut("meta+p", () => handleShortcutToggle(""));
  keyboardRouter.registerGlobalShortcut("ctrl+k", () => handleShortcutToggle(">"));
  keyboardRouter.registerGlobalShortcut("meta+k", () => handleShortcutToggle(">"));

  function pickFile(path, targetLine = currentTargetLine) {
    close();
    onSelectFile(path, targetLine);
  }

  function renderResults(rawQuery) {
    if (!listEl) return;
    const titleEl = document.getElementById("quick-open-title");
    const isCommandMode = rawQuery.trim().startsWith(">");

    if (titleEl) {
      titleEl.textContent = isCommandMode ? t("quickOpen.commandsTitle") : t("quickOpen.title");
    }
    if (input) {
      input.placeholder = isCommandMode
        ? t("quickOpen.commandsPlaceholder")
        : t("quickOpen.input.placeholder");
    }

    if (isCommandMode) {
      const cmdQuery = rawQuery.trim().slice(1).trim().toLowerCase();
      const allCommands = typeof getCommands === "function" ? getCommands() || [] : [];
      let matches = [];
      if (!cmdQuery) {
        matches = allCommands;
      } else {
        matches = allCommands.filter((cmd) => {
          const titleLower = cmd.title.toLowerCase();
          const c = (cmd.category || "").toLowerCase();
          const s = (cmd.shortcut || "").toLowerCase();
          return titleLower.includes(cmdQuery) || c.includes(cmdQuery) || s.includes(cmdQuery);
        });
      }
      filtered = matches.map((cmd) => ({
        kind: "command",
        cmd,
        shortName: cmd.title,
        path: cmd.category || t("quickOpen.categoryDefault"),
        icon: cmd.icon || "sparkles",
        badge: cmd.shortcut || ""
      }));
    } else {
      const allFiles = getFiles() || [];
      const parsed = parseQuickOpenQuery(rawQuery);
      currentTargetLine = parsed.targetLine;
      const query = parsed.fileQuery.toLowerCase();
      const activeFile = getActiveFile ? getActiveFile() : null;

      let fileList = [];
      if (!query) {
        if (currentTargetLine && activeFile) {
          const rest = allFiles.filter((f) => f.id !== activeFile.id);
          fileList = [activeFile, ...rest].slice(0, 50);
        } else {
          fileList = allFiles.slice(0, 50);
        }
      } else {
        const scored = [];
        for (const file of allFiles) {
          const lowerPath = file.path.toLowerCase();
          const lowerName = file.shortName.toLowerCase();
          if (lowerName === query) {
            scored.push({ file, score: 0 });
          } else if (lowerName.startsWith(query)) {
            scored.push({ file, score: 1 });
          } else if (lowerName.includes(query)) {
            scored.push({ file, score: 2 });
          } else if (lowerPath.includes(query)) {
            scored.push({ file, score: 3 });
          }
        }
        scored.sort((a, b) => a.score - b.score || a.file.path.localeCompare(b.file.path));
        fileList = scored.slice(0, 50).map((s) => s.file);
      }

      filtered = fileList.map((file) => ({
        kind: "file",
        file,
        shortName: file.shortName,
        path: file.path,
        icon: file.icon,
        badge: file.badge
      }));
    }

    listEl.setAttribute?.("role", "listbox");
    listEl.innerHTML = "";
    renderedButtons = [];
    lastHighlightedIndex = activeIndex;
    if (filtered.length === 0) {
      input?.removeAttribute?.("aria-activedescendant");
      const emptyLi = document.createElement("li");
      emptyLi.className = "quick-open-empty";
      emptyLi.textContent = isCommandMode
        ? t("quickOpen.emptyCommands")
        : (getFiles() || []).length === 0
          ? t("quickOpen.emptyProject")
          : t("quickOpen.emptyFiles");
      listEl.appendChild(emptyLi);
      return;
    }

    const frag = typeof document.createDocumentFragment === "function"
      ? document.createDocumentFragment()
      : null;
    filtered.forEach((item, idx) => {
      const li = document.createElement("li");
      li.setAttribute?.("role", "presentation");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = `quick-open-option-${idx}`;
      btn.setAttribute?.("role", "option");
      btn.setAttribute?.("aria-selected", String(idx === activeIndex));
      btn.className = idx === activeIndex ? "quick-open-item is-active" : "quick-open-item";
      btn.dataset.itemIndex = String(idx);

      const isCmd = item.kind === "command";
      const dir = isCmd
        ? item.path
        : item.path.includes("/")
          ? item.path.slice(0, item.path.lastIndexOf("/"))
          : t("quickOpen.root");

      const mainSpan = document.createElement("span");
      mainSpan.className = "quick-open-main";

      if (isCmd) {
        const iconSpan = document.createElement("span");
        iconSpan.className = "quick-open-cmd-icon";
        iconSpan.setAttribute("aria-hidden", "true");
        iconSpan.innerHTML = icon(item.icon);
        mainSpan.appendChild(iconSpan);
      } else {
        const vis = getLanguageVisualMeta(item.path || item.file?.lang);
        const langBadge = document.createElement("span");
        langBadge.className = `lang-badge ${vis.cssClass}`;
        langBadge.setAttribute("aria-hidden", "true");
        langBadge.innerHTML = getLanguageIconSvg(vis.id);
        mainSpan.appendChild(langBadge);
      }

      const nameSpan = document.createElement("span");
      nameSpan.className = "quick-open-name";
      nameSpan.textContent = item.shortName;

      const dirSpan = document.createElement("span");
      dirSpan.className = "quick-open-dir code-font";
      dirSpan.textContent = dir;

      mainSpan.append(nameSpan, dirSpan);

      const metaSpan = document.createElement("span");
      metaSpan.className = "quick-open-meta";

      if (!isCmd && currentTargetLine) {
        const lineSpan = document.createElement("span");
        lineSpan.className = "quick-open-line-badge code-font";
        lineSpan.textContent = `:l ${currentTargetLine}`;
        metaSpan.appendChild(lineSpan);
      }

      if (isCmd) {
        if (item.badge) {
          const kbdSpan = document.createElement("span");
          kbdSpan.className = "quick-open-kbd-badge code-font";
          kbdSpan.textContent = item.badge;
          metaSpan.appendChild(kbdSpan);
        }
      } else {
        const vis = getLanguageVisualMeta(item.path || item.file?.lang);
        const langMetaSpan = document.createElement("span");
        langMetaSpan.className = "file-tree-lang";
        langMetaSpan.textContent = item.badge || vis.shortBadge;
        metaSpan.appendChild(langMetaSpan);
      }

      btn.append(mainSpan, metaSpan);

      renderedButtons.push(btn);
      li.appendChild(btn);
      (frag || listEl).appendChild(li);
    });
    if (frag) {
      listEl.appendChild(frag);
    }
    if (renderedButtons[activeIndex]?.id) {
      input?.setAttribute?.("aria-activedescendant", renderedButtons[activeIndex].id);
    }
  }

  listEl?.addEventListener("click", (event) => {
    const btn = event.target?.closest?.(".quick-open-item");
    if (!btn) return;
    const idx = Number(btn.dataset.itemIndex);
    const item = Number.isInteger(idx) ? filtered[idx] : null;
    activateItem(item);
  }, listenOpts);

  function syncHighlight() {
    if (!listEl || renderedButtons.length === 0) return;
    if (lastHighlightedIndex !== activeIndex) {
      const prevBtn = renderedButtons[lastHighlightedIndex];
      prevBtn?.classList.remove("is-active");
      prevBtn?.setAttribute?.("aria-selected", "false");
    }
    const nextBtn = renderedButtons[activeIndex];
    if (nextBtn) {
      nextBtn.classList.add("is-active");
      nextBtn.setAttribute?.("aria-selected", "true");
      if (nextBtn.id) {
        input?.setAttribute?.("aria-activedescendant", nextBtn.id);
      }
      nextBtn.scrollIntoView?.({ block: "nearest" });
    }
    lastHighlightedIndex = activeIndex;
  }

  return {
    open,
    destroy() {
      cancelPendingFocus();
      cancelPendingInputDebounce();
      clearQuickOpenCache();
      keyboardRouter.popModal("quick-open-dialog");
      controller?.abort();
      keyboardRouter.unregisterGlobalShortcut("ctrl+p");
      keyboardRouter.unregisterGlobalShortcut("meta+p");
      keyboardRouter.unregisterGlobalShortcut("ctrl+k");
      keyboardRouter.unregisterGlobalShortcut("meta+k");
    }
  };
}
