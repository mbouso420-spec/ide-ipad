import { escapeHtml } from "../utils/dom.js";
import { icon } from "./icons.js";

/**
 * Panel táctil y accesible de Diagnósticos (errores y advertencias) para iPadOS y escritorio.
 * Permite leer el mensaje completo de cada problema y saltar a su línea con un toque.
 *
 * @param {{
 *   panelEl?: HTMLElement | null,
 *   statusBtnEl?: HTMLElement | null,
 *   onJumpToLine?: (line: number, column?: number) => void,
 *   onClearDiagnostics?: () => void
 * }} [options]
 */
export function initDiagnosticsPanel({
  panelEl = typeof document !== "undefined" ? document.getElementById("diagnostics-panel") : null,
  statusBtnEl = typeof document !== "undefined" ? document.getElementById("status-diagnostics-btn") : null,
  onJumpToLine = null,
  onClearDiagnostics = null
} = {}) {
  const listenerController = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = listenerController ? { signal: listenerController.signal } : undefined;

  let currentDiagnostics = [];
  let currentFilePath = "";
  let opened = false;

  function normalizeList(diagnostics) {
    if (!Array.isArray(diagnostics)) return [];
    const out = [];
    for (const item of diagnostics) {
      if (!item || typeof item !== "object") continue;
      const rawLine = item.line ?? item.lineNum;
      const line = Math.max(1, parseInt(rawLine, 10) || 1);
      const column = Math.max(1, parseInt(item.column, 10) || 1);
      const message = String(item.message ?? item.errorMessage ?? "Error de sintaxis");
      const severity =
        item.severity === "warning" || (item.severity !== "error" && /warning/i.test(message))
          ? "warning"
          : "error";
      out.push({ line, column, severity, message });
    }
    return out;
  }

  function syncButtonAria() {
    if (statusBtnEl && typeof statusBtnEl.setAttribute === "function") {
      statusBtnEl.setAttribute("aria-expanded", String(opened));
    }
  }

  function render() {
    if (!panelEl) return;
    panelEl.innerHTML = "";

    let errorCount = 0;
    let warningCount = 0;
    for (const d of currentDiagnostics) {
      if (d.severity === "warning") warningCount += 1;
      else errorCount += 1;
    }

    const header = document.createElement("div");
    header.className = "diagnostics-panel-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "diagnostics-panel-title-group";

    const title = document.createElement("span");
    title.className = "diagnostics-panel-title";
    title.textContent = "Diagnósticos";

    const counts = document.createElement("span");
    counts.className = "diagnostics-panel-counts code-font";
    counts.textContent = `✖ ${errorCount}  ⚠ ${warningCount}`;

    titleGroup.append(title, counts);

    if (currentFilePath) {
      const fileBadge = document.createElement("span");
      fileBadge.className = "diagnostics-panel-file code-font";
      fileBadge.textContent = currentFilePath;
      titleGroup.appendChild(fileBadge);
    }

    const actionsGroup = document.createElement("div");
    actionsGroup.className = "diagnostics-panel-actions";

    if (currentDiagnostics.length > 0 && typeof onClearDiagnostics === "function") {
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "btn btn-ghost btn-sm diagnostics-clear-btn";
      clearBtn.setAttribute("aria-label", "Limpiar todos los errores y marcadores del editor");
      clearBtn.setAttribute("title", "Quitar errores del editor");
      clearBtn.textContent = "Limpiar";
      actionsGroup.appendChild(clearBtn);
    }

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "btn btn-ghost btn-sm btn-icon diagnostics-close-btn";
    closeBtn.setAttribute("aria-label", "Cerrar panel de diagnósticos");
    closeBtn.setAttribute("title", "Ocultar panel de diagnósticos");
    closeBtn.innerHTML = icon("x");
    actionsGroup.appendChild(closeBtn);

    header.append(titleGroup, actionsGroup);
    panelEl.appendChild(header);

    if (currentDiagnostics.length === 0) {
      const empty = document.createElement("div");
      empty.className = "diagnostics-empty";
      empty.textContent = "Sin errores ni advertencias en el archivo activo.";
      panelEl.appendChild(empty);
      return;
    }

    const list = document.createElement("div");
    list.className = "diagnostics-list";
    list.setAttribute("role", "list");

    const frag = typeof document.createDocumentFragment === "function"
      ? document.createDocumentFragment()
      : null;

    currentDiagnostics.forEach((diag, idx) => {
      const itemBtn = document.createElement("button");
      itemBtn.type = "button";
      itemBtn.className = `diagnostics-item ${diag.severity === "warning" ? "is-warning" : "is-error"}`;
      itemBtn.setAttribute("role", "listitem");
      itemBtn.dataset.diagIndex = String(idx);
      itemBtn.dataset.line = String(diag.line);
      itemBtn.dataset.column = String(diag.column);

      const badge = diag.severity === "warning" ? "⚠" : "✖";
      itemBtn.innerHTML = `
        <span class="diagnostics-item-sev" aria-hidden="true">${badge}</span>
        <span class="diagnostics-item-loc code-font">L${diag.line}:${diag.column}</span>
        <span class="diagnostics-item-msg">${escapeHtml(diag.message)}</span>
      `;
      (frag || list).appendChild(itemBtn);
    });

    if (frag) {
      list.appendChild(frag);
    }
    panelEl.appendChild(list);
  }

  function open() {
    opened = true;
    if (panelEl) {
      panelEl.hidden = false;
      render();
    }
    syncButtonAria();
  }

  function close() {
    opened = false;
    if (panelEl) {
      panelEl.hidden = true;
    }
    syncButtonAria();
  }

  function toggle() {
    if (opened) {
      close();
    } else {
      open();
    }
    return opened;
  }

  function update(diagnostics, filePath = "") {
    currentDiagnostics = normalizeList(diagnostics);
    currentFilePath = String(filePath || "");
    if (opened && panelEl) {
      render();
    }
  }

  statusBtnEl?.addEventListener("click", () => {
    toggle();
  }, listenOpts);

  panelEl?.addEventListener("click", (event) => {
    if (event.target?.closest?.(".diagnostics-clear-btn")) {
      event.preventDefault?.();
      event.stopPropagation?.();
      currentDiagnostics = [];
      onClearDiagnostics?.();
      close();
      return;
    }
    if (event.target?.closest?.(".diagnostics-close-btn")) {
      event.preventDefault?.();
      event.stopPropagation?.();
      close();
      return;
    }
    const itemBtn = event.target?.closest?.(".diagnostics-item");
    if (!itemBtn) return;
    const line = parseInt(itemBtn.dataset?.line, 10);
    const column = parseInt(itemBtn.dataset?.column, 10) || 1;
    if (Number.isFinite(line) && line > 0) {
      onJumpToLine?.(line, column);
    }
  }, listenOpts);

  panelEl?.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && opened) {
      event.preventDefault();
      event.stopPropagation();
      close();
      statusBtnEl?.focus?.();
    }
  }, listenOpts);

  return {
    update,
    toggle,
    open,
    close,
    isOpen: () => opened,
    destroy() {
      listenerController?.abort();
      opened = false;
      currentDiagnostics = [];
      currentFilePath = "";
      if (panelEl) {
        panelEl.hidden = true;
        panelEl.innerHTML = "";
      }
      syncButtonAria();
    }
  };
}
