/**
 * Panel de consola y mini-REPL de la vista previa:
 * renderizado seguro de líneas, redacción de credenciales, detección de ubicaciones
 * de error con salto al editor / corrección IA e historial de comandos REPL.
 */

import {
  CREDENTIALS_UPDATED_EVENT,
  GITHUB_TOKEN_STORAGE_KEY,
  redactSensitiveTokens
} from "../../security/credentialGuard.js";
import { parseConsoleErrorLocation, resolveErrorTargetFile } from "../../preview/consoleErrorParser.js";
import { t } from "../../i18n/i18n.js";

export const MAX_CONSOLE_LINES = 500;
export const MAX_CONSOLE_LINE_CHARS = 10000;
const MAX_REPL_HISTORY = 50;

const SECRET_STORAGE_KEYS = [
  GITHUB_TOKEN_STORAGE_KEY,
  "ide.ai.key.gemini",
  "ide.ai.key.groq",
  "ide.ai.key.openrouter",
  "ide.ai.key.mistral"
];

/**
 * Recolecta tokens/API keys activos desde almacenamiento del navegador para redacción en consola.
 * @returns {string[]}
 */
export function collectActiveKnownSecrets() {
  const secrets = [];
  if (typeof window === "undefined") return secrets;
  for (const storeName of ["localStorage", "sessionStorage"]) {
    try {
      const store = window[storeName];
      if (!store || typeof store.getItem !== "function") continue;
      for (const key of SECRET_STORAGE_KEYS) {
        const val = store.getItem(key);
        if (typeof val === "string" && val.trim().length >= 8) {
          secrets.push(val.trim());
        }
      }
    } catch {
      // storage no disponible
    }
  }
  return secrets;
}

/**
 * Formatea, redacta y acota de forma segura un texto arbitrario para mostrarlo en consola.
 * Protege frente a objetos no serializables o con `toString()` que arrojan excepciones.
 * @param {*} text
 * @param {string[]} [knownSecrets]
 * @returns {string}
 */
export function formatSafeConsoleText(text, knownSecrets = []) {
  let rawStr = "";
  try {
    rawStr = typeof text === "string" ? text : String(text ?? "");
  } catch {
    rawStr = t("preview.console.nonSerializable");
  }
  const preSlice =
    rawStr.length > MAX_CONSOLE_LINE_CHARS + 512
      ? rawStr.slice(0, MAX_CONSOLE_LINE_CHARS + 512)
      : rawStr;
  let redacted = "";
  try {
    redacted = redactSensitiveTokens(preSlice, knownSecrets);
  } catch {
    redacted = t("preview.console.redactionError");
  }
  return rawStr.length > MAX_CONSOLE_LINE_CHARS || redacted.length > MAX_CONSOLE_LINE_CHARS
    ? `${redacted.slice(0, MAX_CONSOLE_LINE_CHARS)}${t("preview.console.truncated")}`
    : redacted;
}

/**
 * Crea y vincula el controlador del panel de consola + mini-REPL de la vista previa.
 */
export function createPreviewConsolePanel({
  consolePanel,
  consoleTitleEl,
  consoleList,
  toggleConsoleBtn,
  clearConsoleBtn,
  replForm,
  replInput,
  listenOpts,
  getWorkspaceSnapshot,
  getFallbackFilePath,
  isIframeHidden,
  isDocked,
  isDestroyed,
  onCloseBeforeJump,
  onOpenFileAtLine,
  onGoToLine,
  onAskAiFix,
  onSubmitRepl
}) {
  let consoleVisible = true;
  let consoleScrollRaf = 0;
  let cachedKnownSecrets = null;
  const consoleActionMeta = new WeakMap();
  const replHistory = [];
  let replHistoryIdx = -1;

  function getCachedKnownSecrets() {
    if (cachedKnownSecrets === null) {
      cachedKnownSecrets = collectActiveKnownSecrets();
    }
    return cachedKnownSecrets;
  }

  function primeSecretsCache() {
    cachedKnownSecrets = collectActiveKnownSecrets();
  }

  function clearSecretsCache() {
    cachedKnownSecrets = null;
  }

  const refreshCachedKnownSecrets = () => {
    if (!isDestroyed?.() && cachedKnownSecrets !== null) {
      cachedKnownSecrets = collectActiveKnownSecrets();
    }
  };
  window?.addEventListener?.(CREDENTIALS_UPDATED_EVENT, refreshCachedKnownSecrets, listenOpts);
  window?.addEventListener?.("storage", refreshCachedKnownSecrets, listenOpts);

  function cancelPendingScroll() {
    if (consoleScrollRaf && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(consoleScrollRaf);
      consoleScrollRaf = 0;
    }
  }

  function clearConsoleOutput() {
    cancelPendingScroll();
    if (!consoleList) return;
    consoleList.innerHTML = "";
  }

  function scheduleConsoleScrollBottom() {
    if (!consoleList || consoleScrollRaf) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      consoleScrollRaf = window.requestAnimationFrame(() => {
        consoleScrollRaf = 0;
        if (consoleList && !isDestroyed?.() && (!document || !document.hidden)) {
          consoleList.scrollTop = consoleList.scrollHeight;
        }
      });
    } else {
      consoleList.scrollTop = consoleList.scrollHeight;
    }
  }

  function buildConsoleErrorActions(level, safeText) {
    if (level !== "error" && level !== "warn") return null;
    const snap = typeof getWorkspaceSnapshot === "function" ? getWorkspaceSnapshot() : null;
    const files = Array.isArray(snap?.files) ? snap.files : [];
    const activeFilePath = snap?.activeFileId || "";
    const fallbackPath = (typeof getFallbackFilePath === "function" ? getFallbackFilePath() : "") || activeFilePath;
    const parsed = parseConsoleErrorLocation(safeText, fallbackPath);
    const targetFile = resolveErrorTargetFile(files, parsed?.filePath || "", fallbackPath);
    const resolvedPath = targetFile?.path || parsed?.filePath || fallbackPath || "";
    const line = parsed && Number.isFinite(parsed.line) && parsed.line >= 1 ? parsed.line : null;
    const column = parsed && Number.isFinite(parsed.column) && parsed.column >= 1 ? parsed.column : null;

    const canJump = Boolean(line && (typeof onOpenFileAtLine === "function" || typeof onGoToLine === "function"));
    const canAskAi = level === "error" && typeof onAskAiFix === "function";
    if (!canJump && !canAskAi) return null;

    const actionsEl = document.createElement("div");
    actionsEl.className = "preview-log-actions";

    if (canJump) {
      const jumpBtn = document.createElement("button");
      jumpBtn.type = "button";
      jumpBtn.className = "preview-log-jump-btn";
      const shortName = resolvedPath ? resolvedPath.split("/").pop() : "";
      jumpBtn.textContent = shortName
        ? t("preview.console.jumpFile", { file: shortName, line })
        : t("preview.console.jumpLine", { line });
      const colSuffix = column ? t("preview.console.jumpColSuffix", { col: column }) : "";
      jumpBtn.setAttribute(
        "title",
        resolvedPath
          ? t("preview.console.jumpFileTitle", { path: resolvedPath, line, col: colSuffix })
          : t("preview.console.jumpLineTitle", { line })
      );
      consoleActionMeta.set(jumpBtn, { filePath: resolvedPath, line, column: column || 1 });
      actionsEl.appendChild(jumpBtn);
    }

    if (canAskAi) {
      const aiBtn = document.createElement("button");
      aiBtn.type = "button";
      aiBtn.className = "preview-log-ai-btn";
      aiBtn.textContent = t("preview.console.aiFix");
      aiBtn.setAttribute("title", t("preview.console.aiFixTitle"));
      consoleActionMeta.set(aiBtn, {
        filePath: resolvedPath,
        line: line || undefined,
        column: column || undefined,
        message: safeText
      });
      actionsEl.appendChild(aiBtn);
    }

    return actionsEl;
  }

  function appendConsoleLine(level, text) {
    if (!consoleList) return;
    while (consoleList.children.length >= MAX_CONSOLE_LINES && consoleList.firstElementChild) {
      consoleList.removeChild(consoleList.firstElementChild);
    }
    const safeText = formatSafeConsoleText(text, getCachedKnownSecrets());
    const item = document.createElement("div");
    item.className =
      level === "error"
        ? "preview-log-item is-error"
        : level === "warn"
          ? "preview-log-item is-warn"
          : "preview-log-item";

    const textSpan = document.createElement("span");
    textSpan.className = "preview-log-text";
    textSpan.textContent = safeText;
    if (!(typeof Node === "function" && item instanceof Node)) {
      item.textContent = safeText;
    }
    item.appendChild(textSpan);

    const actionsEl = buildConsoleErrorActions(level, safeText);
    if (actionsEl) {
      item.appendChild(actionsEl);
    }

    consoleList.appendChild(item);
    scheduleConsoleScrollBottom();
  }

  function pushReplHistory(code) {
    if (replHistory[replHistory.length - 1] !== code) {
      replHistory.push(code);
      if (replHistory.length > MAX_REPL_HISTORY) {
        replHistory.shift();
      }
    }
    replHistoryIdx = replHistory.length;
  }

  function handleReplKeydown(event) {
    if (!replInput || replHistory.length === 0) return;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (replHistoryIdx < 0 || replHistoryIdx > replHistory.length) {
        replHistoryIdx = replHistory.length;
      }
      replHistoryIdx = Math.max(0, replHistoryIdx - 1);
      replInput.value = replHistory[replHistoryIdx] || "";
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      replHistoryIdx = Math.min(replHistory.length, replHistoryIdx + 1);
      replInput.value = replHistoryIdx < replHistory.length ? replHistory[replHistoryIdx] : "";
    }
  }

  replForm?.addEventListener(
    "submit",
    (event) => {
      event.preventDefault();
      const code = String(replInput?.value || "").trim();
      if (!code || typeof onSubmitRepl !== "function") return;
      const accepted = onSubmitRepl(code);
      if (!accepted) return;
      pushReplHistory(code);
      if (replInput) {
        replInput.value = "";
      }
    },
    listenOpts
  );

  replInput?.addEventListener("keydown", handleReplKeydown, listenOpts);

  toggleConsoleBtn?.addEventListener(
    "click",
    () => {
      consoleVisible = !consoleVisible;
      const iframeHidden = typeof isIframeHidden === "function" ? isIframeHidden() : false;
      if (consolePanel && !iframeHidden) {
        consolePanel.hidden = !consoleVisible;
      }
      toggleConsoleBtn.setAttribute("aria-pressed", String(consoleVisible));
    },
    listenOpts
  );

  clearConsoleBtn?.addEventListener(
    "click",
    () => {
      clearConsoleOutput();
    },
    listenOpts
  );

  consoleList?.addEventListener(
    "click",
    (event) => {
      if (isDestroyed?.()) return;
      const jumpBtn = event.target?.closest?.(".preview-log-jump-btn");
      if (jumpBtn) {
        const meta = consoleActionMeta.get(jumpBtn);
        if (!meta) return;
        if (!isDocked?.()) {
          onCloseBeforeJump?.();
        }
        if (typeof onOpenFileAtLine === "function") {
          onOpenFileAtLine(meta.filePath, meta.line, meta.column || 1);
        } else if (typeof onGoToLine === "function" && meta.line > 0) {
          onGoToLine(meta.line);
        }
        return;
      }
      const aiBtn = event.target?.closest?.(".preview-log-ai-btn");
      if (aiBtn) {
        const meta = consoleActionMeta.get(aiBtn);
        if (!meta || typeof onAskAiFix !== "function") return;
        if (!isDocked?.()) {
          onCloseBeforeJump?.();
        }
        onAskAiFix({
          filePath: meta.filePath,
          line: meta.line,
          column: meta.column,
          message: meta.message
        });
      }
    },
    listenOpts
  );

  function hidePanel({ hideToggleButton = false } = {}) {
    if (hideToggleButton && toggleConsoleBtn) {
      toggleConsoleBtn.hidden = true;
    }
    if (consolePanel) consolePanel.hidden = true;
    if (replForm) replForm.hidden = true;
  }

  function configure({ consoleTitle = t("preview.console.js"), hasConsole = true, hasRepl = true } = {}) {
    if (consoleTitleEl) consoleTitleEl.textContent = consoleTitle;
    if (toggleConsoleBtn) {
      toggleConsoleBtn.hidden = !hasConsole;
      toggleConsoleBtn.setAttribute("aria-pressed", String(consoleVisible));
    }
    if (consolePanel) {
      consolePanel.hidden = !hasConsole || !consoleVisible;
    }
    if (replForm) {
      replForm.hidden = !(hasConsole && hasRepl);
    }
  }

  function resetSession() {
    clearConsoleOutput();
    clearSecretsCache();
  }

  return {
    appendLine: appendConsoleLine,
    clear: clearConsoleOutput,
    configure,
    hidePanel,
    primeSecretsCache,
    clearSecretsCache,
    resetSession,
    destroy: resetSession
  };
}
