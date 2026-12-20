import {
  searchInProjectFiles,
  buildReplaceAllPreview,
  replaceInProjectFiles
} from "../search/projectSearch.js";
import { icon } from "./icons.js";
import { keyboardRouter } from "./keyboardRouter.js";
import { escapeHtml } from "../utils/dom.js";
import { t } from "../i18n/i18n.js";

/**
 * Controlador del Diálogo de Búsqueda Global en Archivos (Cmd/Ctrl + Shift + F)
 */
export function initGlobalSearchModal({ getFiles, onSelectMatch, onReplaceAll }) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = controller ? { signal: controller.signal } : undefined;
  const dialog = document.getElementById("global-search-dialog");
  const openBtn = document.getElementById("btn-global-search");
  const closeBtn = document.getElementById("btn-close-global-search");
  const input = document.getElementById("global-search-input");
  const statsEl = document.getElementById("global-search-stats");
  const resultsEl = document.getElementById("global-search-results");

  const btnCase = document.getElementById("btn-search-case");
  const btnWord = document.getElementById("btn-search-word");
  const btnRegex = document.getElementById("btn-search-regex");

  let isCaseSensitive = false;
  let isMatchWholeWord = false;
  let isRegex = false;
  let debounceTimer = null;
  let focusRaf = 0;
  let flatMatchItems = [];
  let renderedRows = [];
  let selectedIndex = 0;
  let lastSearchResult = null;
  let pendingPreview = null;

  // Montaje dinámico de filtros de ruta y controles de reemplazo (sin modificar index.html)
  const mountedNodes = [];
  const headerHost =
    dialog?.querySelector?.(".search-dialog-header") ||
    (statsEl?.parentElement && statsEl.parentElement !== document.body ? statsEl.parentElement : null) ||
    dialog;

  let includeInput = document.getElementById("global-search-include");
  let excludeInput = document.getElementById("global-search-exclude");
  let replaceInput = document.getElementById("global-search-replace-input");
  let replaceAllBtn = document.getElementById("btn-global-replace-all");
  let replacePreviewEl = document.getElementById("global-search-replace-preview");

  function insertIntoHeader(node) {
    if (!headerHost || !node) return;
    if (statsEl && statsEl.parentElement === headerHost && typeof headerHost.insertBefore === "function") {
      headerHost.insertBefore(node, statsEl);
    } else if (typeof headerHost.appendChild === "function") {
      headerHost.appendChild(node);
    }
    mountedNodes.push(node);
  }

  if (headerHost && typeof document.createElement === "function") {
    if (!includeInput || !excludeInput) {
      const filtersRow = document.createElement("div");
      filtersRow.className = "search-filters-row";
      if (filtersRow.style) {
        filtersRow.style.display = "grid";
        filtersRow.style.gridTemplateColumns = "1fr 1fr";
        filtersRow.style.gap = "var(--space-xs, 6px)";
      }

      if (!includeInput) {
        includeInput = document.createElement("input");
        includeInput.type = "text";
        includeInput.id = "global-search-include";
        includeInput.className = "field-control search-filter-input";
        includeInput.setAttribute("aria-label", t("search.include.aria"));
        includeInput.setAttribute("data-i18n-aria-label", "search.include.aria");
        includeInput.setAttribute("data-i18n-placeholder", "search.include.placeholder");
        includeInput.placeholder = t("search.include.placeholder");
        includeInput.autocomplete = "off";
        includeInput.spellcheck = false;
      }

      if (!excludeInput) {
        excludeInput = document.createElement("input");
        excludeInput.type = "text";
        excludeInput.id = "global-search-exclude";
        excludeInput.className = "field-control search-filter-input";
        excludeInput.setAttribute("aria-label", t("search.exclude.aria"));
        excludeInput.setAttribute("data-i18n-aria-label", "search.exclude.aria");
        excludeInput.setAttribute("data-i18n-placeholder", "search.exclude.placeholder");
        excludeInput.placeholder = t("search.exclude.placeholder");
        excludeInput.autocomplete = "off";
        excludeInput.spellcheck = false;
      }

      filtersRow.appendChild(includeInput);
      filtersRow.appendChild(excludeInput);
      insertIntoHeader(filtersRow);
    }

    if (!replaceInput || !replaceAllBtn) {
      const replaceRow = document.createElement("div");
      replaceRow.className = "search-replace-row";
      if (replaceRow.style) {
        replaceRow.style.display = "flex";
        replaceRow.style.alignItems = "center";
        replaceRow.style.gap = "var(--space-xs, 6px)";
      }

      if (!replaceInput) {
        replaceInput = document.createElement("input");
        replaceInput.type = "text";
        replaceInput.id = "global-search-replace-input";
        replaceInput.className = "field-control search-replace-input";
        replaceInput.setAttribute("aria-label", t("search.replace.aria"));
        replaceInput.setAttribute("data-i18n-aria-label", "search.replace.aria");
        replaceInput.setAttribute("data-i18n-placeholder", "search.replace.placeholder");
        replaceInput.placeholder = t("search.replace.placeholder");
        replaceInput.autocomplete = "off";
        replaceInput.spellcheck = false;
        if (replaceInput.style) {
          replaceInput.style.flex = "1";
        }
      }

      if (!replaceAllBtn) {
        replaceAllBtn = document.createElement("button");
        replaceAllBtn.type = "button";
        replaceAllBtn.id = "btn-global-replace-all";
        replaceAllBtn.className = "btn btn-secondary btn-sm";
        replaceAllBtn.textContent = "Reemplazar todo";
        replaceAllBtn.disabled = true;
      }

      replaceRow.appendChild(replaceInput);
      replaceRow.appendChild(replaceAllBtn);
      insertIntoHeader(replaceRow);
    }

    if (!replacePreviewEl) {
      replacePreviewEl = document.createElement("div");
      replacePreviewEl.id = "global-search-replace-preview";
      replacePreviewEl.className = "search-replace-preview";
      replacePreviewEl.hidden = true;
      replacePreviewEl.setAttribute("role", "region");
      replacePreviewEl.setAttribute("aria-label", "Vista previa de reemplazo masivo");
      if (replacePreviewEl.style) {
        replacePreviewEl.style.border = "var(--rule-hair, 1px) solid var(--color-rule, #334155)";
        replacePreviewEl.style.borderRadius = "var(--radius-card, 8px)";
        replacePreviewEl.style.background = "var(--color-paper-2, rgba(15, 23, 42, 0.45))";
        replacePreviewEl.style.padding = "var(--space-sm, 10px)";
        replacePreviewEl.style.marginTop = "var(--space-xs, 6px)";
        replacePreviewEl.style.fontSize = "var(--text-xs, 12px)";
      }
      if (typeof headerHost.appendChild === "function") {
        headerHost.appendChild(replacePreviewEl);
        mountedNodes.push(replacePreviewEl);
      }
    }
  }

  function hideReplacePreview() {
    pendingPreview = null;
    if (replacePreviewEl) {
      replacePreviewEl.hidden = true;
      replacePreviewEl.innerHTML = "";
    }
  }

  function updateReplaceButtonState() {
    if (!replaceAllBtn) return;
    const hasMatches = Boolean(lastSearchResult && lastSearchResult.totalMatches > 0 && !lastSearchResult.error);
    replaceAllBtn.disabled = !hasMatches;
  }

  function open() {
    if (!dialog) return;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    if (input) {
      input.value = "";
    }
    if (replaceInput) {
      replaceInput.value = "";
    }
    lastSearchResult = null;
    hideReplacePreview();
    updateReplaceButtonState();
    flatMatchItems = [];
    renderedRows = [];
    selectedIndex = 0;
    renderEmptyState("Escribí un texto o expresión regular para buscar en todo el proyecto.");
    if (!dialog.open) {
      dialog.showModal();
    }
    keyboardRouter.pushModal({
      id: "global-search-dialog",
      blockGlobalShortcuts: true,
      onEscape: () => close()
    });
    if (focusRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(focusRaf);
    }
    if (typeof window.requestAnimationFrame === "function") {
      focusRaf = window.requestAnimationFrame(() => {
        focusRaf = 0;
        input?.focus();
      });
    } else {
      input?.focus?.();
    }
  }

  function clearSearchCache() {
    flatMatchItems = [];
    renderedRows = [];
    selectedIndex = 0;
    lastSearchResult = null;
    hideReplacePreview();
    updateReplaceButtonState();
    if (resultsEl) {
      resultsEl.innerHTML = "";
    }
  }

  function close() {
    clearTimeout(debounceTimer);
    debounceTimer = null;
    if (focusRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(focusRaf);
      focusRaf = 0;
    }
    clearSearchCache();
    keyboardRouter.popModal("global-search-dialog");
    if (dialog?.open) {
      dialog.close();
    }
  }

  function performSearch() {
    hideReplacePreview();
    const query = input ? input.value : "";
    if (!query.trim()) {
      flatMatchItems = [];
      renderedRows = [];
      selectedIndex = 0;
      lastSearchResult = null;
      updateReplaceButtonState();
      renderEmptyState("Escribí un texto o expresión regular para buscar en todo el proyecto.");
      return;
    }

    const includePattern = includeInput ? includeInput.value : "";
    const excludePattern = excludeInput ? excludeInput.value : "";
    const files = typeof getFiles === "function" ? getFiles() : [];
    const searchRes = searchInProjectFiles(files, query, {
      caseSensitive: isCaseSensitive,
      matchWholeWord: isMatchWholeWord,
      isRegex,
      includePattern,
      excludePattern
    });

    lastSearchResult = searchRes;
    updateReplaceButtonState();

    if (searchRes.error) {
      renderedRows = [];
      renderErrorState(searchRes.error);
      return;
    }

    flatMatchItems = [];
    for (const fileRes of searchRes.results) {
      for (const m of fileRes.matches) {
        flatMatchItems.push({
          path: fileRes.path,
          line: m.line,
          column: m.column
        });
      }
    }

    selectedIndex = 0;
    renderResults(searchRes, query);
  }

  function renderReplacePreviewPanel(preview) {
    if (!replacePreviewEl) return;
    if (!preview || preview.error) {
      hideReplacePreview();
      if (preview?.error) renderErrorState(preview.error);
      return;
    }
    if (preview.totalReplacements <= 0 || preview.filesAffected <= 0) {
      hideReplacePreview();
      return;
    }

    pendingPreview = preview;
    const repText = preview.totalReplacements === 1
      ? "1 reemplazo"
      : `${preview.totalReplacements} reemplazos`;
    const filesText = preview.filesAffected === 1
      ? "1 archivo"
      : `${preview.filesAffected} archivos`;

    const samplesHtml = preview.samples.map((sample) => {
      const linesHtml = sample.lines.map((ln) => `
        <div class="search-preview-line code-font" style="margin-top:4px;padding:4px 6px;border-radius:4px;background:var(--color-editor-bg, rgba(0,0,0,0.2));overflow:hidden;text-overflow:ellipsis;">
          <div style="opacity:0.75;">L${ln.line} − ${escapeHtml(ln.before)}</div>
          <div style="font-weight:600;">L${ln.line} + ${escapeHtml(ln.after)}</div>
        </div>
      `).join("");
      const omittedLinesHtml = sample.omittedLines > 0
        ? `<div style="opacity:0.7;margin-top:2px;">… y ${sample.omittedLines} línea(s) más en este archivo</div>`
        : "";
      return `
        <div class="search-preview-file" style="margin-top:6px;">
          <div style="font-weight:600;">${escapeHtml(sample.path)} <span style="opacity:0.7;">(${sample.totalMatches})</span></div>
          ${linesHtml}
          ${omittedLinesHtml}
        </div>
      `;
    }).join("");

    const omittedFilesHtml = preview.omittedFiles > 0
      ? `<div class="search-preview-more" style="opacity:0.75;margin-top:6px;">… y ${preview.omittedFiles} archivo(s) más.</div>`
      : "";

    replacePreviewEl.innerHTML = "";

    const previewHeader = document.createElement("div");
    previewHeader.className = "search-replace-preview-header";
    if (previewHeader.style) {
      previewHeader.style.display = "flex";
      previewHeader.style.alignItems = "center";
      previewHeader.style.justifyContent = "space-between";
      previewHeader.style.gap = "8px";
      previewHeader.style.flexWrap = "wrap";
    }

    const summaryTitle = document.createElement("strong");
    summaryTitle.textContent = `Vista previa: ${repText} en ${filesText}`;

    const actionsWrap = document.createElement("div");
    actionsWrap.className = "search-replace-preview-actions";
    if (actionsWrap.style) {
      actionsWrap.style.display = "flex";
      actionsWrap.style.gap = "6px";
    }

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.id = "btn-confirm-replace-all";
    confirmBtn.className = "btn btn-primary btn-sm";
    confirmBtn.textContent = "Confirmar reemplazo";
    confirmBtn.addEventListener("click", () => {
      confirmReplaceAll();
    }, listenOpts);

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.id = "btn-cancel-replace-all";
    cancelBtn.className = "btn btn-ghost btn-sm";
    cancelBtn.textContent = "Cancelar";
    cancelBtn.addEventListener("click", () => {
      hideReplacePreview();
    }, listenOpts);

    actionsWrap.appendChild(confirmBtn);
    actionsWrap.appendChild(cancelBtn);
    previewHeader.appendChild(summaryTitle);
    previewHeader.appendChild(actionsWrap);

    const samplesContainer = document.createElement("div");
    samplesContainer.className = "search-replace-preview-samples";
    if (samplesContainer.style) {
      samplesContainer.style.maxHeight = "180px";
      samplesContainer.style.overflowY = "auto";
      samplesContainer.style.marginTop = "4px";
    }
    samplesContainer.innerHTML = `${samplesHtml}${omittedFilesHtml}`;

    replacePreviewEl.appendChild(previewHeader);
    replacePreviewEl.appendChild(samplesContainer);
    replacePreviewEl.hidden = false;
  }

  function requestReplaceAllPreview() {
    if (!lastSearchResult || lastSearchResult.error || lastSearchResult.totalMatches <= 0) {
      hideReplacePreview();
      return;
    }
    const query = input ? input.value : "";
    const replacement = replaceInput ? replaceInput.value : "";
    const preview = buildReplaceAllPreview(lastSearchResult, query, replacement, {
      caseSensitive: isCaseSensitive,
      matchWholeWord: isMatchWholeWord,
      isRegex
    });
    renderReplacePreviewPanel(preview);
  }

  async function confirmReplaceAll() {
    if (!pendingPreview) return;
    const query = input ? input.value : "";
    const replacement = replaceInput ? replaceInput.value : "";
    const includePattern = includeInput ? includeInput.value : "";
    const excludePattern = excludeInput ? excludeInput.value : "";
    const files = typeof getFiles === "function" ? getFiles() : [];

    const replaceRes = replaceInProjectFiles(files, query, replacement, {
      caseSensitive: isCaseSensitive,
      matchWholeWord: isMatchWholeWord,
      isRegex,
      includePattern,
      excludePattern
    });

    hideReplacePreview();

    if (replaceRes.error) {
      renderErrorState(replaceRes.error);
      return;
    }

    if (typeof onReplaceAll === "function") {
      await onReplaceAll(replaceRes, {
        query,
        replacement,
        includePattern,
        excludePattern,
        caseSensitive: isCaseSensitive,
        matchWholeWord: isMatchWholeWord,
        isRegex
      });
    } else if (dialog && typeof dialog.dispatchEvent === "function" && typeof CustomEvent === "function") {
      dialog.dispatchEvent(new CustomEvent("ide:global-replace-all", { detail: replaceRes }));
    }

    if (typeof onReplaceAll === "function") {
      performSearch();
    }
    if (statsEl) {
      const repLabel = replaceRes.totalReplacements === 1
        ? "1 reemplazo"
        : `${replaceRes.totalReplacements} reemplazos`;
      const fileLabel = replaceRes.filesAffected === 1
        ? "1 archivo"
        : `${replaceRes.filesAffected} archivos`;
      statsEl.textContent = `Reemplazo aplicado: ${repLabel} en ${fileLabel}`;
    }
  }

  function renderEmptyState(message) {
    renderedRows = [];
    if (statsEl) statsEl.textContent = "";
    if (resultsEl) {
      resultsEl.innerHTML = `<div class="search-empty-state"><p>${escapeHtml(message)}</p></div>`;
    }
  }

  function renderErrorState(err) {
    renderedRows = [];
    if (statsEl) statsEl.textContent = "Error en la búsqueda";
    if (resultsEl) {
      resultsEl.innerHTML = `<div class="search-error-state"><p>${escapeHtml(err)}</p></div>`;
    }
  }

  function renderResults({ results, totalMatches, filesMatched }, query) {
    if (!resultsEl || !statsEl) return;

    renderedRows = [];

    if (totalMatches === 0) {
      statsEl.textContent = "Sin coincidencias";
      resultsEl.innerHTML = `
        <div class="search-empty-state">
          <p>No se encontraron coincidencias para "<strong>${escapeHtml(query)}</strong>"</p>
        </div>
      `;
      return;
    }

    const matchText = totalMatches === 1 ? "1 coincidencia" : `${totalMatches} coincidencias`;
    const filesText = filesMatched === 1 ? "1 archivo" : `${filesMatched} archivos`;
    statsEl.textContent = `${matchText} en ${filesText}`;

    const container = document.createElement("div");
    container.className = "search-results-list";
    const groupFrag = typeof document.createDocumentFragment === "function"
      ? document.createDocumentFragment()
      : null;
    const fileIconHtml = icon("fileCode");

    let flatIdx = 0;

    for (const fileItem of results) {
      const fileGroup = document.createElement("div");
      fileGroup.className = "search-file-group";

      const fileHeader = document.createElement("div");
      fileHeader.className = "search-file-header";
      fileHeader.innerHTML = `
        <span class="search-file-icon">${fileIconHtml}</span>
        <span class="search-file-path" title="${escapeHtml(fileItem.path)}">${escapeHtml(fileItem.path)}</span>
        <span class="search-file-count">${fileItem.totalMatches}</span>
      `;
      fileGroup.appendChild(fileHeader);

      const matchesList = document.createElement("div");
      matchesList.className = "search-matches-list";
      const matchFrag = typeof document.createDocumentFragment === "function"
        ? document.createDocumentFragment()
        : null;

      for (const m of fileItem.matches) {
        const itemIdx = flatIdx++;
        const matchRow = document.createElement("button");
        matchRow.type = "button";
        matchRow.className = "search-match-row";
        if (itemIdx === selectedIndex) {
          matchRow.classList.add("is-selected");
        }
        matchRow.dataset.flatIndex = String(itemIdx);
        matchRow.dataset.path = fileItem.path;
        matchRow.dataset.line = String(m.line);
        matchRow.dataset.column = String(m.column);

        const highlightedSnippet = highlightSnippet(m.lineText, m.start, m.end);

        matchRow.innerHTML = `
          <span class="search-line-num code-font">${m.line}</span>
          <span class="search-snippet code-font">${highlightedSnippet}</span>
        `;

        renderedRows.push(matchRow);
        (matchFrag || matchesList).appendChild(matchRow);
      }

      if (matchFrag) matchesList.appendChild(matchFrag);
      fileGroup.appendChild(matchesList);
      (groupFrag || container).appendChild(fileGroup);
    }

    if (groupFrag) container.appendChild(groupFrag);
    resultsEl.innerHTML = "";
    resultsEl.appendChild(container);
  }

  function highlightSnippet(text, start, end) {
    const before = escapeHtml(text.slice(0, start));
    const matched = escapeHtml(text.slice(start, end));
    const after = escapeHtml(text.slice(end));
    return `${before}<mark class="search-highlight">${matched}</mark>${after}`;
  }

  function updateSelection(newIdx) {
    if (flatMatchItems.length === 0) return;
    const prevIdx = selectedIndex;
    selectedIndex = Math.max(0, Math.min(newIdx, flatMatchItems.length - 1));
    if (prevIdx !== selectedIndex) {
      renderedRows[prevIdx]?.classList.remove("is-selected");
    }
    const nextRow = renderedRows[selectedIndex];
    if (nextRow) {
      nextRow.classList.add("is-selected");
      nextRow.scrollIntoView?.({ block: "nearest" });
    }
  }

  // Eventos de interfaz
  openBtn?.addEventListener("click", () => open(), listenOpts);
  closeBtn?.addEventListener("click", () => close(), listenOpts);

  dialog?.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  }, listenOpts);

  dialog?.addEventListener("close", () => {
    if (dialog.open) return;
    clearTimeout(debounceTimer);
    debounceTimer = null;
    if (focusRaf && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(focusRaf);
      focusRaf = 0;
    }
    clearSearchCache();
    keyboardRouter.popModal("global-search-dialog");
  }, listenOpts);

  resultsEl?.addEventListener("click", (e) => {
    const row = e.target?.closest?.(".search-match-row");
    if (!row) return;
    const flatIdx = Number(row.dataset.flatIndex);
    const match = Number.isInteger(flatIdx) && flatMatchItems[flatIdx]
      ? flatMatchItems[flatIdx]
      : {
          path: row.dataset.path,
          line: Number(row.dataset.line) || 1,
          column: Number(row.dataset.column) || 1
        };
    close();
    onSelectMatch?.(match);
  }, listenOpts);

  const scheduleSearch = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (dialog?.open === false) return;
      performSearch();
    }, 150);
  };

  input?.addEventListener("input", scheduleSearch, listenOpts);
  includeInput?.addEventListener("input", scheduleSearch, listenOpts);
  excludeInput?.addEventListener("input", scheduleSearch, listenOpts);
  replaceInput?.addEventListener("input", () => {
    hideReplacePreview();
  }, listenOpts);

  replaceAllBtn?.addEventListener("click", () => {
    requestReplaceAllPreview();
  }, listenOpts);

  input?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      updateSelection(selectedIndex + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      updateSelection(selectedIndex - 1);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
        performSearch();
      }
      if (flatMatchItems[selectedIndex]) {
        const item = flatMatchItems[selectedIndex];
        close();
        onSelectMatch?.(item);
      }
    }
  }, listenOpts);

  const bindToggleOption = (btn, toggle) => {
    btn?.addEventListener("click", () => {
      const next = toggle();
      btn.setAttribute("aria-pressed", String(next));
      btn.classList.toggle("is-active", next);
      performSearch();
    }, listenOpts);
  };

  bindToggleOption(btnCase, () => {
    isCaseSensitive = !isCaseSensitive;
    return isCaseSensitive;
  });
  bindToggleOption(btnWord, () => {
    isMatchWholeWord = !isMatchWholeWord;
    return isMatchWholeWord;
  });
  bindToggleOption(btnRegex, () => {
    isRegex = !isRegex;
    return isRegex;
  });

  return {
    open,
    destroy() {
      clearTimeout(debounceTimer);
      debounceTimer = null;
      if (focusRaf && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(focusRaf);
        focusRaf = 0;
      }
      clearSearchCache();
      keyboardRouter.popModal("global-search-dialog");
      controller?.abort();
      for (const node of mountedNodes) {
        node?.remove?.();
      }
      mountedNodes.length = 0;
    }
  };
}
