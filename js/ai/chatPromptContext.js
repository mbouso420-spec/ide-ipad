/**
 * Submódulo de contexto del prompt IA: adjuntos de pestañas, menciones `@archivo`,
 * estimador de tokens (optimizado para snapshots ligeros y caché en memoria de claves),
 * construcción del system prompt y expansión de comandos rápidos (/fix, /explain, /test).
 */

import { icon } from "../ui/icons.js";
import { escapeHtml } from "../utils/dom.js";
import {
  getAiContextBudget,
  getAiThinkingSpeed,
  getModelContextWindow
} from "./providers.js";
import { estimateTokens, truncateCodeContent } from "./markdownRenderer.js";
import { MAX_AI_ATTACHMENTS, createMentionPopover } from "./mentionPopover.js";

function getSafeBacktickFence(content) {
  const matches = String(content || "").match(/`+/g);
  let maxRun = 2;
  if (matches) {
    for (const run of matches) {
      if (run.length > maxRun) {
        maxRun = run.length;
      }
    }
  }
  return "`".repeat(maxRun + 1);
}

function sanitizePromptLabel(value) {
  return String(value || "").replace(/[\r\n`]+/g, " ").trim();
}

export function createChatPromptContext({
  extraTabsBar,
  promptInput,
  composerForm,
  tokenCounterEl,
  getContextSnapshot,
  getTokenContextSnapshot,
  onResolveFileContent,
  getActiveProviderId,
  getActiveModelId,
  hasActiveApiKey,
  isDestroyed,
  isPanelVisible,
  listenOpts
}) {
  /** @type {Set<string>} */
  const attachedTabIds = new Set();
  /** @type {Set<string>} */
  const mentionedFileIds = new Set();

  let attachmentLimitNotice = "";
  let attachmentNoticeTimer = 0;

  function getTotalAttachedCount() {
    const unique = new Set([...attachedTabIds, ...mentionedFileIds]);
    return unique.size;
  }

  function showAttachmentNotice(message = `Máximo ${MAX_AI_ATTACHMENTS} archivos adjuntos`) {
    attachmentLimitNotice = message;
    renderExtraTabChips();
    window.clearTimeout(attachmentNoticeTimer);
    attachmentNoticeTimer = window.setTimeout(() => {
      attachmentNoticeTimer = 0;
      attachmentLimitNotice = "";
      if (!isDestroyed()) renderExtraTabChips();
    }, 2600);
  }

  function tryAttachFileId(fileId, targetSet) {
    const hasAlready = attachedTabIds.has(fileId) || mentionedFileIds.has(fileId);
    if (!hasAlready && getTotalAttachedCount() >= MAX_AI_ATTACHMENTS) {
      showAttachmentNotice();
      return false;
    }
    targetSet.add(fileId);
    return true;
  }

  function collectAttachedFiles(snapshot) {
    const seen = new Set();
    const result = [];
    const activeId = snapshot?.activeFile?.id || null;

    const addFile = (f, source) => {
      if (!f || !f.id || f.id === activeId || seen.has(f.id)) return;
      if (f.isBinary || f.contentLoaded === false) return;
      seen.add(f.id);
      result.push({ file: f, source });
    };

    for (const f of snapshot?.otherOpenFiles || []) {
      if (attachedTabIds.has(f.id)) {
        addFile(f, "tab");
      }
    }
    const allProjectFiles = snapshot?.projectFiles || snapshot?.otherOpenFiles || [];
    for (const f of allProjectFiles) {
      if (mentionedFileIds.has(f.id)) {
        addFile(f, "mention");
      }
    }
    return result.slice(0, MAX_AI_ATTACHMENTS);
  }

  function updateTokenEstimate(providedSnapshot = null) {
    if (!tokenCounterEl) return;
    if (!providedSnapshot && !isPanelVisible()) return;

    const promptLen = promptInput ? promptInput.value.length : 0;
    const snapshot =
      providedSnapshot ||
      (typeof getTokenContextSnapshot === "function"
        ? getTokenContextSnapshot()
        : getContextSnapshot
          ? getContextSnapshot()
          : null);

    let contextLen = 0;
    if (snapshot?.activeFile) {
      const selLen =
        typeof snapshot.selection?.textLength === "number"
          ? snapshot.selection.textLength
          : snapshot.selection?.text
            ? snapshot.selection.text.length
            : 0;
      if (selLen > 0) {
        contextLen += selLen;
      } else if (typeof snapshot.activeFile.contentLength === "number") {
        contextLen += snapshot.activeFile.contentLength;
      } else {
        contextLen += (snapshot.activeFile.content || "").length;
      }
    }

    if (typeof snapshot?.attachedChars === "number") {
      contextLen += snapshot.attachedChars;
    } else if (attachedTabIds.size > 0 || mentionedFileIds.size > 0) {
      if (typeof snapshot?.getFileContentLength === "function") {
        const activeId = snapshot?.activeFile?.id || null;
        const uniqueIds = new Set();
        for (const id of attachedTabIds) {
          if (id && id !== activeId) uniqueIds.add(id);
          if (uniqueIds.size >= MAX_AI_ATTACHMENTS) break;
        }
        if (uniqueIds.size < MAX_AI_ATTACHMENTS) {
          for (const id of mentionedFileIds) {
            if (id && id !== activeId) uniqueIds.add(id);
            if (uniqueIds.size >= MAX_AI_ATTACHMENTS) break;
          }
        }
        for (const id of uniqueIds) {
          const len = Number(snapshot.getFileContentLength(id)) || 0;
          if (len > 0) {
            contextLen += Math.min(6000, len);
          }
        }
      } else {
        const attachSource =
          snapshot && (snapshot.otherOpenFiles || snapshot.projectFiles)
            ? snapshot
            : getContextSnapshot
              ? getContextSnapshot()
              : null;
        for (const item of collectAttachedFiles(attachSource)) {
          const len =
            typeof item.file.contentLength === "number"
              ? item.file.contentLength
              : (item.file.content || "").length;
          contextLen += Math.min(6000, len);
        }
      }
    }

    const totalChars = promptLen + contextLen;
    const usedTokens = estimateTokens(totalChars);

    const hasKey = Boolean(hasActiveApiKey());
    const modelContext = getModelContextWindow(getActiveProviderId(), getActiveModelId());

    if (!hasKey) {
      tokenCounterEl.textContent = `~${usedTokens.toLocaleString()} tokens (Sin clave de API)`;
    } else {
      tokenCounterEl.textContent = `~${usedTokens.toLocaleString()} / ${modelContext.toLocaleString()} tokens`;
    }
  }

  function renderExtraTabChips(providedSnapshot = null) {
    if (!extraTabsBar) return;
    const snapshot = providedSnapshot || getContextSnapshot?.();
    const otherOpenFiles = snapshot?.otherOpenFiles || [];
    const allProjectFiles = snapshot?.projectFiles || otherOpenFiles;

    const validOpenIds = new Set(otherOpenFiles.map((f) => f.id));
    for (const id of [...attachedTabIds]) {
      if (!validOpenIds.has(id)) {
        attachedTabIds.delete(id);
      }
    }
    const projectMap = new Map(
      allProjectFiles
        .filter((f) => f && !f.isBinary && f.contentLoaded !== false)
        .map((f) => [f.id, f])
    );
    const activeId = snapshot?.activeFile?.id || null;
    for (const id of [...mentionedFileIds]) {
      if (!projectMap.has(id) || id === activeId) {
        mentionedFileIds.delete(id);
      }
    }

    const extraMentioned = [...mentionedFileIds]
      .filter((id) => !validOpenIds.has(id))
      .map((id) => projectMap.get(id))
      .filter(Boolean);

    if (otherOpenFiles.length === 0 && extraMentioned.length === 0 && !attachmentLimitNotice) {
      extraTabsBar.hidden = true;
      return;
    }

    extraTabsBar.hidden = false;
    const totalCount = getTotalAttachedCount();
    const countLabel = totalCount > 0 ? ` (${totalCount}/${MAX_AI_ATTACHMENTS})` : "";
    extraTabsBar.innerHTML = `<span class="chat-extra-label">Adjuntar${countLabel}:</span>`;

    for (const file of otherOpenFiles) {
      const attached = attachedTabIds.has(file.id) || mentionedFileIds.has(file.id);
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "context-chip";
      chip.setAttribute("aria-pressed", String(attached));
      chip.innerHTML = `${icon(attached ? "check" : "plus")}<span>${escapeHtml(file.shortName || file.name)}</span>`;
      chip.addEventListener("click", () => {
        if (attached) {
          attachedTabIds.delete(file.id);
          mentionedFileIds.delete(file.id);
        } else {
          tryAttachFileId(file.id, attachedTabIds);
        }
        renderExtraTabChips();
        updateTokenEstimate();
      });
      extraTabsBar.appendChild(chip);
    }

    for (const file of extraMentioned) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "context-chip is-mention";
      chip.setAttribute("aria-pressed", "true");
      chip.title = `Quitar @${file.path}`;
      chip.innerHTML = `${icon("check")}<span>@${escapeHtml(file.shortName || file.path)}</span>`;
      chip.addEventListener("click", () => {
        mentionedFileIds.delete(file.id);
        renderExtraTabChips();
        updateTokenEstimate();
      });
      extraTabsBar.appendChild(chip);
    }

    if (attachmentLimitNotice) {
      const warn = document.createElement("span");
      warn.className = "chat-extra-limit-warn";
      warn.textContent = attachmentLimitNotice;
      extraTabsBar.appendChild(warn);
    }
  }

  async function resolveExplicitMentionsInPrompt(userText, snapshot, signal = null) {
    const mentionedRefs = userText.match(/@([^\s@"'`]+)/g);
    if (!mentionedRefs || mentionedRefs.length === 0) return [];
    const allProjectFiles = snapshot?.projectFiles || snapshot?.otherOpenFiles || [];
    const byPath = new Map(allProjectFiles.map((f) => [f.path.toLowerCase(), f]));
    const failedPaths = [];

    for (const ref of mentionedRefs) {
      if (signal?.aborted || isDestroyed()) break;
      const rawTarget = ref.slice(1).trim().toLowerCase();
      const matched =
        byPath.get(rawTarget) || byPath.get(rawTarget.replace(/[.,;:!?)\]]+$/, ""));
      if (!matched || matched.isBinary) continue;
      if (!tryAttachFileId(matched.id, mentionedFileIds)) continue;
      if (matched.contentLoaded === false) {
        let ok = false;
        if (typeof onResolveFileContent === "function") {
          try {
            const resolved = await onResolveFileContent(matched.id);
            const fresh = getContextSnapshot?.()?.projectFiles?.find((f) => f.id === matched.id);
            ok = Boolean(resolved) && fresh?.contentLoaded !== false;
          } catch {
            ok = false;
          }
        }
        if (!ok) {
          mentionedFileIds.delete(matched.id);
          failedPaths.push(matched.path || matched.id);
        }
      }
    }
    if (failedPaths.length > 0 && !isDestroyed()) {
      showAttachmentNotice(`No se pudo cargar ${failedPaths[0]} desde GitHub.`);
      updateTokenEstimate();
    }
    return failedPaths;
  }

  function buildSystemPrompt(snapshot) {
    const budget = getAiContextBudget();
    const parts = [
      "Sos el asistente de programación integrado en Studio IDE (estilo Antigravity).",
      "Respondé en español claro, directo y técnico. Cuando propongas código, encerralo siempre en bloques Markdown con su lenguaje (por ejemplo ```python, ```cpp, ```rust, ```go, ```html, ```css, ```js, ```sql, ```markdown) para que el usuario pueda inyectarlo directamente en el editor con un toque desde su iPad. Al proponer cambios multi-archivo o crear nuevos archivos, identificá cada bloque indicando la ruta (por ejemplo ```css:styles.css o ```html:index.html o con un comentario inicial // file: src/app.js) para que Studio IDE pueda aplicarlos en lote automáticamente."
    ];

    if (snapshot?.activeFile) {
      const safeActiveContent = truncateCodeContent(snapshot.activeFile.content, budget);
      const cursorLine = snapshot.selection?.cursorLine || 1;
      const activeFence = getSafeBacktickFence(safeActiveContent);
      const activeLang = sanitizePromptLabel(snapshot.activeFile.lang);
      const activeName = sanitizePromptLabel(snapshot.activeFile.name);
      parts.push(
        `\n--- ARCHIVO ACTIVO EN EL EDITOR: ${activeName} (${activeLang}, cursor en línea ${cursorLine}) ---\n${activeFence}${activeLang}\n${safeActiveContent}\n${activeFence}`
      );
    }

    if (snapshot?.selection && snapshot.selection.text) {
      const safeSelection = truncateCodeContent(snapshot.selection.text, 10000);
      const selFence = getSafeBacktickFence(safeSelection);
      parts.push(
        `\n--- FRAGMENTO SELECCIONADO POR EL USUARIO (${snapshot.selection.lineCount} líneas) ---\n${selFence}\n${safeSelection}\n${selFence}`
      );
    }

    for (const { file: extra, source } of collectAttachedFiles(snapshot)) {
      const safeExtraContent = truncateCodeContent(extra.content, 6000);
      const extraFence = getSafeBacktickFence(safeExtraContent);
      const extraLang = sanitizePromptLabel(extra.lang);
      const extraName = sanitizePromptLabel(extra.path || extra.name);
      const label = source === "mention" ? "ARCHIVO MENCIONADO (@archivo)" : "PESTAÑA ADJUNTA DE REFERENCIA";
      parts.push(
        `\n--- ${label}: ${extraName} (${extraLang}) ---\n${extraFence}${extraLang}\n${safeExtraContent}\n${extraFence}`
      );
    }

    const thinkingSpeed = getAiThinkingSpeed();
    if (thinkingSpeed === "baja") {
      parts.push(
        "\n--- PREFERENCIA DE PENSAMIENTO: RÁPIDO ---\nRespondé de forma directa, concisa y rápida, enfocándote en entregar el código necesario sin explicaciones teóricas extensas."
      );
    } else if (thinkingSpeed === "alta") {
      parts.push(
        "\n--- PREFERENCIA DE PENSAMIENTO: PROFUNDO ---\nAnalizá exhaustivamente todos los casos límite, arquitectura, seguridad y rendimiento antes de proponer la solución óptima."
      );
    }

    return parts.join("\n");
  }

  function expandSlashCommand(userText) {
    if (userText.startsWith("/fix")) {
      const rest = userText.slice(4).trim();
      return `[COMANDO RÁPIDO /fix]: Revisá el código del archivo activo, detectá errores de sintaxis, compilación o ejecución, y devolvé la versión corregida con explicación concisa.${rest ? ` Detalle adicional: ${rest}` : ""}`;
    }
    if (userText.startsWith("/explain")) {
      const rest = userText.slice(8).trim();
      return `[COMANDO RÁPIDO /explain]: Explicá de manera didáctica y detallada el funcionamiento de este código, su estructura y sus puntos clave.${rest ? ` Consulta: ${rest}` : ""}`;
    }
    if (userText.startsWith("/test")) {
      const rest = userText.slice(5).trim();
      return `[COMANDO RÁPIDO /test]: Diseñá una suite completa de pruebas unitarias con casos normales, límites y de error para este código.${rest ? ` Requisitos: ${rest}` : ""}`;
    }
    return userText;
  }

  const mentionPopover = createMentionPopover({
    promptInput,
    composerForm,
    getProjectFiles: () => getContextSnapshot?.()?.projectFiles || [],
    getActiveFileId: () => getContextSnapshot?.()?.activeFile?.id || null,
    async onSelectFile(file) {
      if (!file || !file.id) return;
      if (tryAttachFileId(file.id, mentionedFileIds)) {
        if (file.contentLoaded === false && typeof onResolveFileContent === "function") {
          try {
            const resolved = await onResolveFileContent(file.id);
            const latest = getContextSnapshot?.()?.projectFiles?.find((f) => f.id === file.id);
            if (!resolved || latest?.contentLoaded === false) {
              mentionedFileIds.delete(file.id);
              showAttachmentNotice(`No se pudo cargar ${file.path || file.id} desde GitHub.`);
            }
          } catch {
            mentionedFileIds.delete(file.id);
            showAttachmentNotice(`No se pudo cargar ${file.path || file.id} desde GitHub.`);
          }
        }
        if (!isDestroyed()) {
          renderExtraTabChips();
          updateTokenEstimate();
        }
      }
    },
    listenOpts
  });

  return {
    getTotalAttachedCount,
    showAttachmentNotice,
    tryAttachFileId,
    collectAttachedFiles,
    renderExtraTabChips,
    resolveExplicitMentionsInPrompt,
    updateTokenEstimate,
    buildSystemPrompt,
    expandSlashCommand,
    clearMentions() {
      mentionedFileIds.clear();
    },
    closeMentionPopover() {
      mentionPopover.close();
    },
    isMentionPopoverOpen() {
      return mentionPopover.isOpen();
    },
    destroy() {
      if (attachmentNoticeTimer) {
        window.clearTimeout(attachmentNoticeTimer);
        attachmentNoticeTimer = 0;
      }
      mentionPopover.destroy();
    }
  };
}
