import { icon } from "../ui/icons.js";
import {
  getAiThinkingSpeed,
  setAiThinkingSpeed,
  isAbortError,
  streamAiCompletion
} from "./providers.js";
import {
  AuthLockoutError,
  redactSensitiveTokens
} from "../security/credentialGuard.js";
import { MAX_STORED_CHAT_TURNS } from "../storage/db/dbCore.js";
import {
  cleanHistoryForAi,
  truncateCodeContent,
  detectFilePathFromCodeSegment,
  parseMarkdownSegments,
  formatProseHtml,
  estimateTokens,
  formatInlineMarkdown
} from "./markdownRenderer.js";
import { MAX_AI_ATTACHMENTS } from "./mentionPopover.js";
import { createChatSettingsPanel } from "./chatSettingsPanel.js";
import { createChatPromptContext } from "./chatPromptContext.js";
import { createChatMessageView } from "./chatMessageView.js";

export {
  cleanHistoryForAi,
  truncateCodeContent,
  detectFilePathFromCodeSegment,
  parseMarkdownSegments,
  formatProseHtml,
  estimateTokens,
  formatInlineMarkdown,
  MAX_AI_ATTACHMENTS
};

/**
 * Orquestador del Asistente IA (APIs gratuitas: Gemini, Groq, OpenRouter y Mistral):
 * coordina el ciclo de vida de streams SSE, eventos del compositor y la visibilidad del panel
 * delegando ajustes/claves, contexto/tokens y renderizado incremental en submódulos cohesivos.
 */
export function initChatController({
  getContextSnapshot,
  getTokenContextSnapshot,
  onResolveFileContent,
  onInsertAtCursor,
  onReplaceSelection,
  onApplyWholeFile,
  onApplyToFile,
  onApplyMultiFile,
  getLastAiApplyInfo,
  onUndoLastAiApply,
  onConversationChange,
  onKeysImported,
  onOpenKeyVault,
  initialPanelVisible
}) {
  const clearChatBtn = document.getElementById("btn-ai-clear-chat");
  const extraTabsBar = document.getElementById("chat-extra-tabs");
  const streamContainer = document.getElementById("chat-stream");
  const scrollBody = document.getElementById("chat-scroll-body");
  const composerForm = document.getElementById("chat-composer-form");
  const promptInput = document.getElementById("chat-prompt-input");
  const submitBtn = document.getElementById("chat-submit-btn");
  const tokenCounterEl = document.getElementById("chat-token-counter");
  const regenerateBtn = document.getElementById("btn-chat-regenerate");
  const toggleToolsBtn = document.getElementById("btn-toggle-composer-tools");
  const toolsDrawer = document.getElementById("chat-tools-drawer");

  const activeStreams = new Map();
  let conversationKey = null;
  /** @type {Array<{ role: "user" | "assistant", content: string }>} */
  let conversation = [];
  let currentStreamStatus = "";
  let destroyed = false;

  const chatPanelEl = document.getElementById("panel-assistant") || null;
  let panelVisible = (() => {
    if (typeof initialPanelVisible === "boolean") return initialPanelVisible;
    if (chatPanelEl && chatPanelEl.hidden) return false;
    const bodyDataset = document.body?.dataset;
    if (bodyDataset) {
      if (bodyDataset.zenMode === "true") return false;
      if (bodyDataset.rightOpen === "false") return false;
    }
    return true;
  })();

  let selectionDirty = false;
  let workspaceDirty = false;

  const listenerAbort = typeof AbortController === "function" ? new AbortController() : null;
  const listenOpts = listenerAbort ? { signal: listenerAbort.signal } : undefined;
  const passiveListenOpts = listenerAbort ? { signal: listenerAbort.signal, passive: true } : { passive: true };

  let undoBarEl = null;
  let undoLabelEl = null;
  let undoActionBtn = null;
  let undoDismissedSignature = null;
  let undoInFlight = false;

  function syncUndoBar() {
    if (!undoBarEl || !undoLabelEl) return;
    const info = typeof getLastAiApplyInfo === "function" ? getLastAiApplyInfo() : null;
    if (!info || !info.label) {
      undoDismissedSignature = null;
      undoBarEl.hidden = true;
      return;
    }
    const sig = `${info.label}::${info.fileCount ?? 1}`;
    if (undoDismissedSignature === sig) {
      undoBarEl.hidden = true;
      return;
    }
    undoLabelEl.textContent = `Cambio IA aplicado (${info.label})`;
    undoBarEl.hidden = false;
  }

  if (composerForm && typeof document !== "undefined") {
    undoBarEl = document.createElement("div");
    undoBarEl.className = "chat-ai-undo-bar";
    undoBarEl.hidden = true;

    undoLabelEl = document.createElement("span");
    undoLabelEl.className = "chat-ai-undo-label";

    const actionsWrap = document.createElement("div");
    actionsWrap.className = "chat-ai-undo-actions";

    undoActionBtn = document.createElement("button");
    undoActionBtn.type = "button";
    undoActionBtn.className = "btn btn-xs chat-ai-undo-btn";
    undoActionBtn.textContent = "Deshacer";
    undoActionBtn.addEventListener("click", async () => {
      if (undoInFlight || destroyed || typeof onUndoLastAiApply !== "function") return;
      undoInFlight = true;
      undoActionBtn.disabled = true;
      try {
        await onUndoLastAiApply();
      } finally {
        undoInFlight = false;
        if (undoActionBtn) undoActionBtn.disabled = false;
        if (!destroyed) syncUndoBar();
      }
    }, listenOpts);

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "btn btn-xs chat-ai-undo-dismiss";
    dismissBtn.setAttribute("aria-label", "Ocultar barra de deshacer");
    dismissBtn.title = "Ocultar";
    dismissBtn.textContent = "×";
    dismissBtn.addEventListener("click", () => {
      const info = typeof getLastAiApplyInfo === "function" ? getLastAiApplyInfo() : null;
      undoDismissedSignature = info ? `${info.label}::${info.fileCount ?? 1}` : "__dismissed__";
      if (undoBarEl) undoBarEl.hidden = true;
    }, listenOpts);

    actionsWrap.appendChild(undoActionBtn);
    actionsWrap.appendChild(dismissBtn);
    undoBarEl.appendChild(undoLabelEl);
    undoBarEl.appendChild(actionsWrap);

    const parent = composerForm.parentElement;
    if (parent && typeof parent.insertBefore === "function") {
      parent.insertBefore(undoBarEl, composerForm);
    } else if (parent && typeof parent.appendChild === "function") {
      parent.appendChild(undoBarEl);
    } else {
      composerForm.appendChild(undoBarEl);
    }
    syncUndoBar();
  }

  function getLightSnapshot() {
    if (typeof getTokenContextSnapshot === "function") {
      return getTokenContextSnapshot();
    }
    return getContextSnapshot ? getContextSnapshot() : null;
  }

  function syncRegenerateButton() {
    if (!regenerateBtn) return;
    const hasAssistantResponse = conversation.some((m) => m.role === "assistant");
    const isStreaming = activeStreams.has(conversationKey);
    regenerateBtn.hidden = !hasAssistantResponse || isStreaming;
  }

  let promptContext = null;

  const messageView = createChatMessageView({
    streamContainer,
    scrollBody,
    promptInput,
    composerForm,
    getSelectionSnapshot: getLightSnapshot,
    getCurrentStreamStatus: () => currentStreamStatus,
    onInsertAtCursor,
    onReplaceSelection,
    onApplyWholeFile,
    onApplyToFile,
    onApplyMultiFile,
    onAfterTurnDomChange() {
      syncRegenerateButton();
      if (panelVisible) {
        promptContext?.updateTokenEstimate();
      } else {
        selectionDirty = true;
      }
    },
    passiveListenOpts
  });

  const settingsPanel = createChatSettingsPanel({
    onKeysImported,
    onOpenKeyVault,
    onAppendErrorBanner: (msg) => messageView.appendErrorBanner(msg),
    onSettingsChanged() {
      if (panelVisible) {
        promptContext?.updateTokenEstimate();
      } else {
        selectionDirty = true;
      }
    },
    isDestroyed: () => destroyed,
    isPanelVisible: () => panelVisible,
    listenOpts
  });

  promptContext = createChatPromptContext({
    extraTabsBar,
    promptInput,
    composerForm,
    tokenCounterEl,
    getContextSnapshot,
    getTokenContextSnapshot,
    onResolveFileContent,
    getActiveProviderId: () => settingsPanel.getActiveProviderId(),
    getActiveModelId: () => settingsPanel.getActiveModelId(),
    hasActiveApiKey: () => settingsPanel.hasActiveApiKey(),
    isDestroyed: () => destroyed,
    isPanelVisible: () => panelVisible,
    listenOpts
  });

  messageView.renderConversation(conversation, false);

  function cancelStreamRaf(stream) {
    if (!stream) return;
    if (stream.rafId && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(stream.rafId);
    }
    stream.rafId = 0;
    stream.rafPending = false;
  }

  function setStreamingUiState(streaming) {
    if (submitBtn) {
      if (streaming) {
        submitBtn.setAttribute("aria-label", "Detener respuesta");
        submitBtn.title = "Detener respuesta";
        submitBtn.innerHTML = icon("square");
      } else {
        submitBtn.setAttribute("aria-label", "Enviar consulta");
        submitBtn.title = "Enviar consulta";
        submitBtn.innerHTML = icon("send");
      }
    }
    syncRegenerateButton();
    if (panelVisible) {
      promptContext.updateTokenEstimate();
    } else {
      selectionDirty = true;
    }
  }

  clearChatBtn?.addEventListener("click", () => {
    const running = activeStreams.get(conversationKey);
    if (running) {
      running.discarded = true;
      cancelStreamRaf(running);
      activeStreams.delete(conversationKey);
      running.controller.abort();
    }
    currentStreamStatus = "";
    conversation = [];
    messageView.renderConversation(conversation, false);
    setStreamingUiState(false);
    promptContext.updateTokenEstimate();
    onConversationChange?.([], conversationKey);
  }, listenOpts);

  promptInput?.addEventListener(
    "input",
    () => {
      if (!panelVisible) {
        selectionDirty = true;
        return;
      }
      promptContext.updateTokenEstimate();
    },
    listenOpts
  );

  toggleToolsBtn?.addEventListener("click", () => {
    if (!toolsDrawer) return;
    const willShow = toolsDrawer.hidden;
    toolsDrawer.hidden = !willShow;
    toggleToolsBtn.setAttribute("aria-expanded", String(willShow));
    toggleToolsBtn.classList.toggle("is-active", willShow);
  }, listenOpts);

  const actionChips = composerForm?.querySelectorAll(".chat-action-chip");
  actionChips?.forEach((btn) => {
    btn.addEventListener("click", () => {
      const cmd = btn.dataset?.command || btn.getAttribute("data-command");
      if (!promptInput) return;
      if (cmd === "/fix") {
        promptInput.value = "/fix Analizá y corregí los errores en el código activo.";
      } else if (cmd === "/explain") {
        promptInput.value = "/explain Explicá cómo funciona este código y su lógica paso a paso.";
      } else if (cmd === "/test") {
        promptInput.value = "/test Generá una suite de pruebas unitarias exhaustiva para este código.";
      } else if (cmd) {
        promptInput.value = `${cmd} `;
      }
      promptInput.focus();
      promptContext.updateTokenEstimate();
    }, listenOpts);
  });

  const thinkingButtons = composerForm?.querySelectorAll(".chat-thinking-btn");
  function syncThinkingSpeedUi(speed = getAiThinkingSpeed()) {
    thinkingButtons?.forEach((btn) => {
      const active = btn.dataset?.speed === speed || btn.getAttribute("data-speed") === speed;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-checked", String(active));
    });
  }
  syncThinkingSpeedUi();

  thinkingButtons?.forEach((btn) => {
    btn.addEventListener("click", () => {
      const chosen = btn.dataset?.speed || btn.getAttribute("data-speed");
      if (chosen === "baja" || chosen === "media" || chosen === "alta") {
        setAiThinkingSpeed(chosen);
        syncThinkingSpeedUi(chosen);
      }
    }, listenOpts);
  });

  regenerateBtn?.addEventListener("click", async () => {
    const running = activeStreams.get(conversationKey);
    if (running) return;

    let lastUserIdx = -1;
    for (let i = conversation.length - 1; i >= 0; i -= 1) {
      if (conversation[i].role === "user") {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx === -1) return;

    const apiKey = settingsPanel.preflightAuthCheck();
    if (!apiKey) return;

    const userText = conversation[lastUserIdx].content;
    conversation.splice(lastUserIdx);
    await sendPrompt(userText, apiKey);
  }, listenOpts);

  promptInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !promptContext.isMentionPopoverOpen()) {
      event.preventDefault();
      composerForm?.requestSubmit();
    }
  }, listenOpts);

  composerForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    promptContext.closeMentionPopover();

    const running = activeStreams.get(conversationKey);
    if (running) {
      cancelStreamRaf(running);
      running.controller.abort();
      return;
    }

    const userText = (promptInput?.value || "").trim();
    if (!userText) {
      return;
    }

    const apiKey = settingsPanel.preflightAuthCheck();
    if (!apiKey) {
      return;
    }

    if (promptInput) {
      promptInput.value = "";
    }
    messageView.setAutoScrollPinned(true);

    await sendPrompt(userText, apiKey);
  }, listenOpts);

  async function sendPrompt(userText, apiKey) {
    if (destroyed) return;
    const key = conversationKey;
    const convo = conversation;
    if (activeStreams.has(key)) return;
    const streamProviderId = settingsPanel.getActiveProviderId();
    const streamModelId = settingsPanel.getActiveModelId();
    convo.push({ role: "user", content: userText });
    const assistantEntry = { role: "assistant", content: "" };
    convo.push(assistantEntry);

    const stream = {
      controller: new AbortController(),
      convo,
      discarded: false,
      rafId: 0,
      rafPending: false,
      flushNow: null
    };
    activeStreams.set(key, stream);
    const isVisible = () => !destroyed && conversationKey === key && conversation === convo;

    messageView.setAutoScrollPinned(true);
    if (!messageView.appendConversationTurnToDom(userText, convo.length - 1)) {
      messageView.renderConversation(convo, true);
    }
    messageView.scrollToBottom(true);

    currentStreamStatus = "";
    setStreamingUiState(true);

    let streamSettled = false;
    const cancelQueuedRender = () => {
      streamSettled = true;
      cancelStreamRaf(stream);
    };
    const scheduleRender = () => {
      if (destroyed || streamSettled || stream.rafPending || !isVisible()) return;
      if (typeof document !== "undefined" && document.hidden) return;
      stream.rafPending = true;
      const rafId = window.requestAnimationFrame(() => {
        stream.rafId = 0;
        stream.rafPending = false;
        if (destroyed || streamSettled || !isVisible()) return;
        messageView.updateLastAssistantMessage(assistantEntry.content, true);
        messageView.scrollToBottom();
      });
      if (stream.rafPending) {
        stream.rafId = rafId;
      }
    };
    stream.flushNow = () => {
      if (destroyed || streamSettled || !isVisible()) return;
      scheduleRender();
    };

    try {
      let snapshot = getContextSnapshot();
      await promptContext.resolveExplicitMentionsInPrompt(userText, snapshot, stream.controller.signal);
      if (stream.controller.signal.aborted || stream.discarded || destroyed) {
        const abortErr = new Error("AbortError");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      if (isVisible()) {
        snapshot = getContextSnapshot();
      }
      const systemPrompt = promptContext.buildSystemPrompt(snapshot);
      const promptToSend = promptContext.expandSlashCommand(userText);

      const messagesForAi = cleanHistoryForAi(convo.slice(0, -2));
      messagesForAi.push({ role: "user", content: promptToSend });

      await streamAiCompletion({
        providerId: streamProviderId,
        model: streamModelId,
        apiKey,
        systemPrompt,
        history: messagesForAi,
        signal: stream.controller.signal,
        onModelsSynced(syncedProviderId, liveModels) {
          settingsPanel.handleLiveModelsSynced(syncedProviderId, liveModels);
        },
        onFallbackNotice(noticeText) {
          if (streamSettled || !isVisible()) return;
          const safeNotice = redactSensitiveTokens(noticeText, [apiKey]);
          currentStreamStatus = safeNotice;
          settingsPanel.handleFallbackNotice(streamProviderId, safeNotice);
          scheduleRender();
        },
        onChunk(delta) {
          if (streamSettled) return;
          if (isVisible()) {
            currentStreamStatus = "";
          }
          assistantEntry.content += delta;
          scheduleRender();
        }
      });

      cancelQueuedRender();
      if (isVisible()) {
        messageView.updateLastAssistantMessage(
          assistantEntry.content || "Sin contenido devuelto por el modelo.",
          false
        );
      }
    } catch (error) {
      cancelQueuedRender();
      if (isAbortError(error)) {
        if (!stream.discarded) {
          assistantEntry.content += "\n\n*(Generación detenida)*";
          if (isVisible()) {
            messageView.updateLastAssistantMessage(assistantEntry.content, false);
          }
        }
      } else {
        const rawMessage =
          error instanceof Error ? error.message : "Error de red al conectar con el proveedor gratuito.";
        const message = redactSensitiveTokens(rawMessage, [apiKey]);
        if (
          error instanceof AuthLockoutError ||
          error?.httpStatus === 401 ||
          (error?.httpStatus === 403 && !error?.nonKeyForbidden)
        ) {
          settingsPanel.recordStreamAuthError(streamProviderId, apiKey, message, isVisible());
        }
        if (assistantEntry.content.trim()) {
          assistantEntry.content += `\n\n*(Respuesta interrumpida: ${message})*`;
          if (isVisible()) {
            messageView.updateLastAssistantMessage(assistantEntry.content, false);
          }
        } else {
          const idx = convo.indexOf(assistantEntry);
          if (idx !== -1) {
            convo.splice(idx, 1);
          }
          if (isVisible()) {
            messageView.renderConversation(convo, false);
            messageView.appendErrorBanner(message);
          }
        }
      }
    } finally {
      if (activeStreams.get(key) === stream) {
        activeStreams.delete(key);
      }
      let pruned = false;
      if (!stream.discarded && convo.length > MAX_STORED_CHAT_TURNS) {
        convo.splice(0, convo.length - MAX_STORED_CHAT_TURNS);
        pruned = true;
      }
      if (isVisible()) {
        currentStreamStatus = "";
        setStreamingUiState(false);
        if (pruned) {
          messageView.renderConversation(convo, false);
        } else {
          promptContext.updateTokenEstimate();
        }
        messageView.scrollToBottom();
      }
      if (!stream.discarded && !destroyed) {
        onConversationChange?.(
          convo.map((m) => ({ role: m.role, content: m.content })),
          key
        );
      }
    }
  }

  function abortProjectStream(projectId) {
    const running = activeStreams.get(projectId);
    if (!running) return;
    running.discarded = true;
    cancelStreamRaf(running);
    activeStreams.delete(projectId);
    running.controller.abort();
    if (conversationKey === projectId && !destroyed) {
      currentStreamStatus = "";
      setStreamingUiState(false);
    }
  }

  function setPanelVisible(visible) {
    const next = Boolean(visible);
    if (panelVisible === next) return;
    panelVisible = next;
    if (!panelVisible) {
      promptContext.closeMentionPopover();
      settingsPanel.onPanelVisibilityChange(false);
      return;
    }
    if (destroyed) return;
    const hadPendingDirty = selectionDirty || workspaceDirty;
    selectionDirty = false;
    workspaceDirty = false;
    settingsPanel.onPanelVisibilityChange(true);
    const snapshot = getContextSnapshot ? getContextSnapshot() : null;
    promptContext.renderExtraTabChips(snapshot);
    messageView.syncReplaceButtonsState(snapshot);
    promptContext.updateTokenEstimate(snapshot);
    syncUndoBar();
    if (hadPendingDirty || activeStreams.has(conversationKey)) {
      activeStreams.get(conversationKey)?.flushNow?.();
    }
  }

  document?.addEventListener?.(
    "visibilitychange",
    () => {
      if (destroyed) return;
      if (document.hidden) {
        settingsPanel.onDocumentHidden();
        for (const stream of activeStreams.values()) {
          cancelStreamRaf(stream);
        }
      } else {
        activeStreams.get(conversationKey)?.flushNow?.();
      }
    },
    listenOpts
  );

  window?.addEventListener?.(
    "pagehide",
    () => {
      if (destroyed) return;
      settingsPanel.onPageHide();
      for (const stream of activeStreams.values()) {
        cancelStreamRaf(stream);
        stream.controller.abort();
      }
    },
    listenOpts
  );

  window?.addEventListener?.(
    "studio-credentials-updated",
    () => {
      if (destroyed) return;
      settingsPanel.onCredentialsUpdated();
      if (panelVisible) {
        promptContext.updateTokenEstimate();
      } else {
        selectionDirty = true;
      }
    },
    listenOpts
  );

  return {
    notifyWorkspaceChanged() {
      if (destroyed) return;
      syncUndoBar();
      if (!panelVisible) {
        workspaceDirty = true;
        return;
      }
      const snapshot = getContextSnapshot ? getContextSnapshot() : null;
      promptContext.renderExtraTabChips(snapshot);
      messageView.syncReplaceButtonsState(snapshot);
      promptContext.updateTokenEstimate(snapshot);
    },
    notifySelectionChanged() {
      if (destroyed) return;
      if (!panelVisible) {
        selectionDirty = true;
        return;
      }
      const snapshot = getLightSnapshot();
      messageView.syncReplaceButtonsState(snapshot);
      promptContext.updateTokenEstimate(snapshot);
    },
    setPanelVisible,
    abortProjectStream,
    setConversation(nextHistory, key = null) {
      if (destroyed) return;
      conversationKey = key;
      undoDismissedSignature = null;
      syncUndoBar();
      promptContext.clearMentions();
      promptContext.closeMentionPopover();
      messageView.resetSelectionCache();
      messageView.setAutoScrollPinned(true);
      const live = activeStreams.get(key);
      if (live && !live.discarded) {
        conversation = live.convo;
        messageView.renderConversation(conversation, true);
        setStreamingUiState(true);
        messageView.scrollToBottom(true);
        return;
      }
      setStreamingUiState(false);
      const filteredHistory = Array.isArray(nextHistory)
        ? nextHistory
            .filter(
              (item) =>
                item &&
                (item.role === "user" || item.role === "assistant") &&
                typeof item.content === "string"
            )
            .slice(-MAX_STORED_CHAT_TURNS)
            .map((item) => ({ role: item.role, content: item.content }))
        : [];
      conversation = filteredHistory;
      messageView.renderConversation(conversation, false);
      messageView.scrollToBottom(true);
    },
    switchProvider(providerId) {
      settingsPanel.switchProvider(providerId);
    },
    destroy() {
      destroyed = true;
      for (const stream of activeStreams.values()) {
        stream.discarded = true;
        cancelStreamRaf(stream);
        stream.controller.abort();
      }
      activeStreams.clear();
      undoBarEl?.remove?.();
      undoBarEl = null;
      messageView.destroy?.();
      settingsPanel.destroy();
      promptContext.destroy();
      listenerAbort?.abort();
    }
  };
}
