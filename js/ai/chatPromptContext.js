/**
 * Submódulo de contexto del prompt IA: adjuntos de pestañas, menciones `@archivo`,
 * estimador de tokens (optimizado para snapshots ligeros y caché en memoria de claves),
 * construcción del system prompt y expansión de comandos rápidos (/fix, /explain, /test).
 */

import { icon } from "../ui/icons.js";
import { t } from "../i18n/i18n.js";
import { escapeHtml } from "../utils/dom.js";
import {
  AI_PROVIDERS,
  getApiKey,
  getAiContextBudget,
  getAiThinkingSpeed,
  getModelContextWindow
} from "./providers.js";
import {
  collectActiveKnownSecrets,
  redactSensitiveTokens
} from "../security/credentialGuard.js";
import { isSensitivePreviewAssetPath } from "../preview/html/assetResolver.js";
import { cleanHistoryForAi, estimateTokens, truncateCodeContent } from "./markdownRenderer.js";
import { MAX_AI_ATTACHMENTS, createMentionPopover } from "./mentionPopover.js";
import {
  analyzeProjectRelationships,
  buildProjectStructureSummary,
  sanitizePromptLabel
} from "./projectContextGraph.js";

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

const MAX_PRELOAD_RELATED_PER_CLICK = 5;
const BASE_SYSTEM_PROMPT_OVERHEAD_CHARS = 1800;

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
  getConversation,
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
  let isPreloadingRelated = false;

  function getUnloadedRelatedFiles(snapshot) {
    if (!snapshot?.activeFile || typeof onResolveFileContent !== "function") {
      return [];
    }
    const allProjectFiles = snapshot?.projectFiles || [];
    if (allProjectFiles.length === 0) return [];

    const activeId = snapshot.activeFile.id || null;
    const byPath = new Map();
    for (const file of allProjectFiles) {
      if (!file || !file.id || file.id === activeId) continue;
      if (file.isBinary || file.contentLoaded !== false) continue;
      const key = String(file.path || file.id).replace(/^\/+/, "");
      byPath.set(key, file);
    }
    if (byPath.size === 0) return [];

    const analysis = analyzeProjectRelationships(snapshot);
    const orderedPaths = [
      ...(analysis.outgoing || []),
      ...(analysis.paired || []),
      ...(analysis.incoming || [])
    ];
    const seen = new Set();
    const result = [];
    for (const relPath of orderedPaths) {
      const key = String(relPath || "").replace(/^\/+/, "");
      if (!key || seen.has(key)) continue;
      const match = byPath.get(key);
      if (match) {
        seen.add(key);
        result.push(match);
      }
    }
    return result;
  }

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

    const contextBudgetChars = getAiContextBudget();
    const maxRelatedChars = Math.max(2000, Math.min(6000, Math.floor(contextBudgetChars * 0.5)));

    let contextLen = BASE_SYSTEM_PROMPT_OVERHEAD_CHARS;
    let activeFileLen = 0;
    if (snapshot?.activeFile) {
      const selLen =
        typeof snapshot.selection?.textLength === "number"
          ? snapshot.selection.textLength
          : snapshot.selection?.text
            ? snapshot.selection.text.length
            : 0;
      if (typeof snapshot.activeFile.contentLength === "number") {
        activeFileLen = Math.min(contextBudgetChars, snapshot.activeFile.contentLength);
      } else {
        activeFileLen = Math.min(contextBudgetChars, (snapshot.activeFile.content || "").length);
      }
      contextLen += activeFileLen;
      if (selLen > 0) {
        contextLen += Math.min(10000, selLen);
      }
    }

    const attachedIdSet = new Set();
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
          attachedIdSet.add(id);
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
          if (item.file?.id) attachedIdSet.add(item.file.id);
          if (item.file?.path) attachedIdSet.add(item.file.path);
          const len =
            typeof item.file.contentLength === "number"
              ? item.file.contentLength
              : (item.file.content || "").length;
          contextLen += Math.min(6000, len);
        }
      }
    }

    // Estimar archivos relacionados auto-inyectados (hasta maxRelatedChars)
    if (typeof snapshot?.relatedChars === "number") {
      contextLen += Math.min(maxRelatedChars, snapshot.relatedChars);
    } else if (snapshot?.activeFile && typeof snapshot.activeFile.content === "string" && (snapshot.projectFiles?.length || snapshot.otherOpenFiles?.length)) {
      const analysis = analyzeProjectRelationships(snapshot, { excludeIds: attachedIdSet });
      if (analysis.relatedTextFiles.length > 0) {
        const perFileMax = Math.max(800, Math.min(2500, Math.floor(contextBudgetChars * 0.25)));
        let rem = maxRelatedChars;
        for (const { file: rel } of analysis.relatedTextFiles) {
          if (rem < 200) break;
          if (isSensitivePreviewAssetPath(String(rel.path || rel.name || ""))) continue;
          const used = Math.min(perFileMax, rem, (rel.content || "").length);
          contextLen += used;
          rem -= used;
        }
      }
    }

    // Incluir historial de la conversación activa (con el mismo recorte de cleanHistoryForAi)
    let historyLen = 0;
    const rawConvo = typeof getConversation === "function" ? getConversation() : null;
    if (Array.isArray(rawConvo) && rawConvo.length > 0) {
      const trimmedHistory = cleanHistoryForAi(rawConvo);
      for (const msg of trimmedHistory) {
        if (msg && typeof msg.content === "string") {
          historyLen += msg.content.length;
        }
      }
    }

    const totalChars = promptLen + contextLen + historyLen;
    const usedTokens = estimateTokens(totalChars);
    const budgetTokens = estimateTokens(contextBudgetChars);

    const hasKey = Boolean(hasActiveApiKey());
    const modelContext = getModelContextWindow(getActiveProviderId(), getActiveModelId());

    tokenCounterEl.title = `Incluye prompt base, archivo activo (recorte ${contextBudgetChars.toLocaleString()} chars / ~${budgetTokens.toLocaleString()} tok), adjuntos, relacionados e historial. Ventana del modelo: ${modelContext.toLocaleString()} tok.`;
    if (!hasKey) {
      tokenCounterEl.textContent = `~${usedTokens.toLocaleString()} tokens · límite ctx ${budgetTokens.toLocaleString()} (Sin clave de API)`;
    } else {
      tokenCounterEl.textContent = `~${usedTokens.toLocaleString()} / ${modelContext.toLocaleString()} tokens (ctx ${budgetTokens.toLocaleString()})`;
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

    const unloadedRelated = getUnloadedRelatedFiles(snapshot);
    const preloadBatch = unloadedRelated.slice(0, MAX_PRELOAD_RELATED_PER_CLICK);

    if (
      otherOpenFiles.length === 0 &&
      extraMentioned.length === 0 &&
      preloadBatch.length === 0 &&
      !attachmentLimitNotice
    ) {
      extraTabsBar.hidden = true;
      return;
    }

    extraTabsBar.hidden = false;
    const totalCount = getTotalAttachedCount();
    const countLabel = totalCount > 0 ? ` (${totalCount}/${MAX_AI_ATTACHMENTS})` : "";
    const barLabel =
      otherOpenFiles.length > 0 || extraMentioned.length > 0
        ? t("assistant.attach.label", { count: countLabel })
        : t("assistant.attach.context");
    extraTabsBar.innerHTML = `<span class="chat-extra-label">${escapeHtml(barLabel)}</span>`;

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

    if (preloadBatch.length > 0) {
      const preloadChip = document.createElement("button");
      preloadChip.type = "button";
      preloadChip.className = "context-chip is-preload-related";
      preloadChip.disabled = isPreloadingRelated;
      const count = preloadBatch.length;
      const chipText = isPreloadingRelated
        ? "Cargando relacionados..."
        : count === 1
          ? "Cargar 1 relacionado"
          : `Cargar ${count} relacionados`;
      preloadChip.title = `Precargar desde GitHub: ${preloadBatch.map((f) => f.path || f.id).join(", ")}`;
      preloadChip.innerHTML = `${icon("cloudDownload")}<span>${escapeHtml(chipText)}</span>`;
      preloadChip.addEventListener("click", async () => {
        if (isPreloadingRelated || isDestroyed()) return;
        isPreloadingRelated = true;
        preloadChip.disabled = true;
        const settled = await Promise.allSettled(
          preloadBatch.map((f) => Promise.resolve().then(() => onResolveFileContent(f.id)))
        );
        isPreloadingRelated = false;
        if (isDestroyed()) return;

        const latestFiles = getContextSnapshot?.()?.projectFiles || [];
        let loadedCount = 0;
        for (let i = 0; i < preloadBatch.length; i += 1) {
          const res = settled[i];
          const target = preloadBatch[i];
          const fresh = latestFiles.find((f) => f.id === target.id);
          if (res.status === "fulfilled" && Boolean(res.value) && (!fresh || fresh.contentLoaded !== false)) {
            loadedCount += 1;
          }
        }
        updateTokenEstimate();
        if (loadedCount === 1) {
          showAttachmentNotice("1 archivo relacionado cargado");
        } else if (loadedCount > 1) {
          showAttachmentNotice(`${loadedCount} archivos relacionados cargados`);
        } else {
          showAttachmentNotice("No se pudieron cargar los archivos relacionados desde GitHub.");
        }
      });
      extraTabsBar.appendChild(preloadChip);
    }

    if (attachmentLimitNotice) {
      const warn = document.createElement("span");
      warn.className = "chat-extra-limit-warn";
      warn.textContent = attachmentLimitNotice;
      extraTabsBar.appendChild(warn);
    }
  }

  async function resolveLazyFileContent(fileId) {
    if (typeof onResolveFileContent !== "function") return false;
    try {
      const resolved = await onResolveFileContent(fileId);
      const fresh = getContextSnapshot?.()?.projectFiles?.find((f) => f.id === fileId);
      return Boolean(resolved) && fresh?.contentLoaded !== false;
    } catch {
      return false;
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
        const ok = await resolveLazyFileContent(matched.id);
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
      "Respondé en español claro, directo y técnico.",
      "REGLAS DE USO DEL CONTEXTO:",
      "- La estructura del proyecto, la carpeta actual, la correlatividad entre archivos y los archivos adjuntos abajo son CONTEXTO PASIVO DE REFERENCIA.",
      "- Si el usuario solo saluda (por ejemplo \"hola\", \"buenas\", \"qué tal\", \"gracias\") o hace una pregunta general o conceptual no relacionada con el archivo activo ni con el proyecto (por ejemplo \"¿cómo funciona printf?\", dudas generales de sintaxis, teoría o temas externos), respondé ÚNICAMENTE ese saludo o pregunta de forma breve, clara y natural. NO menciones, resumas, analices ni reenvíes el archivo activo ni el proyecto, y NO ofrezcas modificar código que no te pidieron tocar.",
      "- Usá el archivo activo, el proyecto y los archivos relacionados solo cuando la consulta se refiera a este código, a este proyecto, a errores/mejoras sobre él, o mediante comandos como /fix, /explain, /test o @archivo.",
      "- Cuando la consulta SÍ trate sobre el proyecto o archivo activo, aprovechá la estructura de carpetas y la correlatividad entre archivos para mantener coherencia entre módulos, estilos, HTML o cabeceras, y evitá repetir código sin cambios innecesariamente.",
      "Cuando propongas código, encerralo siempre en bloques Markdown con su lenguaje (por ejemplo ```python, ```cpp, ```rust, ```go, ```html, ```css, ```js, ```sql, ```markdown) para que el usuario pueda inyectarlo directamente en el editor con un toque desde su iPad. Al proponer cambios multi-archivo o crear nuevos archivos, identificá cada bloque indicando la ruta (por ejemplo ```css:styles.css o ```html:index.html o con un comentario inicial // file: src/app.js) para que Studio IDE pueda aplicarlos en lote automáticamente."
    ];

    const attachedFiles = collectAttachedFiles(snapshot);
    const attachedIdSet = new Set();
    for (const { file } of attachedFiles) {
      if (file?.id) attachedIdSet.add(file.id);
      if (file?.path) attachedIdSet.add(file.path);
    }

    const analysis = analyzeProjectRelationships(snapshot, { excludeIds: attachedIdSet });
    const projectSummary = buildProjectStructureSummary(snapshot, analysis);
    const hasWorkspaceContext = Boolean(
      projectSummary ||
        snapshot?.activeFile ||
        snapshot?.selection?.text ||
        attachedFiles.length > 0 ||
        analysis.relatedTextFiles.length > 0
    );

    if (hasWorkspaceContext) {
      parts.push("\n=== CONTEXTO PASIVO DEL ESPACIO DE TRABAJO (solo referencia si la consulta lo requiere) ===");
    }

    if (projectSummary) {
      parts.push(projectSummary);
    }

    const activeSecretsSet = new Set(collectActiveKnownSecrets());
    for (const providerId of Object.keys(AI_PROVIDERS)) {
      const k = getApiKey(providerId);
      if (typeof k === "string" && k.trim().length >= 8) {
        activeSecretsSet.add(k.trim());
      }
    }
    const activeSecrets = Array.from(activeSecretsSet);
    const scrubPromptCode = (raw) => redactSensitiveTokens(String(raw ?? ""), activeSecrets);

    if (snapshot?.activeFile) {
      const safeActiveContent = truncateCodeContent(scrubPromptCode(snapshot.activeFile.content), budget);
      const cursorLine = snapshot.selection?.cursorLine || 1;
      const activeFence = getSafeBacktickFence(safeActiveContent);
      const activeLang = sanitizePromptLabel(snapshot.activeFile.lang);
      const activeName = sanitizePromptLabel(
        snapshot.activeFile.path || snapshot.activeFile.name || snapshot.activeFile.id
      );
      parts.push(
        `\n--- ARCHIVO ACTIVO EN EL EDITOR: ${activeName} (${activeLang}, cursor en línea ${cursorLine}) ---\n${activeFence}${activeLang}\n${safeActiveContent}\n${activeFence}`
      );
    }

    if (snapshot?.selection && snapshot.selection.text) {
      const safeSelection = truncateCodeContent(scrubPromptCode(snapshot.selection.text), 10000);
      const selFence = getSafeBacktickFence(safeSelection);
      parts.push(
        `\n--- FRAGMENTO SELECCIONADO POR EL USUARIO (${snapshot.selection.lineCount} líneas) ---\n${selFence}\n${safeSelection}\n${selFence}`
      );
    }

    for (const { file: extra, source } of attachedFiles) {
      const safeExtraContent = truncateCodeContent(scrubPromptCode(extra.content), 6000);
      const extraFence = getSafeBacktickFence(safeExtraContent);
      const extraLang = sanitizePromptLabel(extra.lang);
      const extraName = sanitizePromptLabel(extra.path || extra.name);
      const label = source === "mention" ? "ARCHIVO MENCIONADO (@archivo)" : "PESTAÑA ADJUNTA DE REFERENCIA";
      parts.push(
        `\n--- ${label}: ${extraName} (${extraLang}) ---\n${extraFence}${extraLang}\n${safeExtraContent}\n${extraFence}`
      );
    }

    if (analysis.relatedTextFiles.length > 0) {
      const perFileMax = Math.max(800, Math.min(2500, Math.floor(budget * 0.25)));
      let remainingRelatedBudget = Math.max(2000, Math.min(6000, Math.floor(budget * 0.5)));
      for (const { file: rel, relation } of analysis.relatedTextFiles) {
        if (remainingRelatedBudget < 200) break;
        const relPathRaw = String(rel.path || rel.name || "");
        if (isSensitivePreviewAssetPath(relPathRaw)) continue;
        const sliceLimit = Math.min(perFileMax, remainingRelatedBudget);
        const safeRelContent = truncateCodeContent(scrubPromptCode(rel.content), sliceLimit);
        remainingRelatedBudget -= safeRelContent.length;
        const relFence = getSafeBacktickFence(safeRelContent);
        const relLang = sanitizePromptLabel(rel.lang);
        const relName = sanitizePromptLabel(relPathRaw);
        const relLabel = sanitizePromptLabel(relation);
        parts.push(
          `\n--- ARCHIVO RELACIONADO (${relLabel}): ${relName} (${relLang}) ---\n${relFence}${relLang}\n${safeRelContent}\n${relFence}`
        );
      }
    }

    const thinkingSpeed = getAiThinkingSpeed();
    if (thinkingSpeed === "baja") {
      parts.push(
        "\n--- PREFERENCIA DE PENSAMIENTO: RÁPIDO ---\nRespondé de forma directa, concisa y rápida, enfocándote en resolver la consulta puntual sin explicaciones teóricas extensas."
      );
    } else if (thinkingSpeed === "alta") {
      parts.push(
        "\n--- PREFERENCIA DE PENSAMIENTO: PROFUNDO ---\nSolo cuando trabajes en código, arquitectura o depuración del proyecto, analizá exhaustivamente casos límite, arquitectura, seguridad y rendimiento antes de proponer la solución óptima. Para saludos o preguntas simples no relacionadas al proyecto, mantené una respuesta breve y natural."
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
          const ok = await resolveLazyFileContent(file.id);
          if (!ok) {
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

  const handleLanguageChange = () => {
    renderExtraTabChips();
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("studio:language-change", handleLanguageChange);
  }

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
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("studio:language-change", handleLanguageChange);
      }
      if (attachmentNoticeTimer) {
        window.clearTimeout(attachmentNoticeTimer);
        attachmentNoticeTimer = 0;
      }
      mentionPopover.destroy();
    }
  };
}
