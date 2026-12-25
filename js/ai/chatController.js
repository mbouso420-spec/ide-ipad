import { icon } from "../ui/icons.js";
import {
  getAiThinkingSpeed,
  getApiKey,
  setAiThinkingSpeed,
  isAbortError,
  streamAiCompletion
} from "./providers.js";
import { buildErrorFixPrompt } from "../preview/consoleErrorParser.js";
import {
  AuthLockoutError,
  collectActiveKnownSecrets,
  CREDENTIALS_UPDATED_EVENT,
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

export const MAX_CHAT_THREADS_PER_PROJECT = 5;
export const CHAT_THREADS_STORAGE_PREFIX = "ide.ai.chatThreads.";
export const MAX_CUSTOM_THREAD_TITLE_LEN = 48;
const DEFAULT_THREAD_TITLE = "Nueva conversación";
const MAX_THREAD_TITLE_LEN = 32;
const MAX_THREAD_MESSAGE_CHARS = 16000;
const MAX_THREAD_STORE_CHARS = 180000;
const THREAD_TITLE_CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/g;

let threadIdCounter = 0;

function getThreadsStorage() {
  if (typeof window !== "undefined") {
    try {
      if (window.localStorage) return window.localStorage;
    } catch {
      return null;
    }
  }
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

function getThreadsStorageKey(projectId) {
  if (projectId === null || projectId === undefined) return null;
  const normalized = String(projectId).trim();
  return normalized ? `${CHAT_THREADS_STORAGE_PREFIX}${normalized}` : null;
}

function generateThreadId() {
  threadIdCounter += 1;
  return `thread_${Date.now().toString(36)}_${threadIdCounter.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function sanitizeCustomThreadTitle(rawTitle) {
  if (typeof rawTitle !== "string") return "";
  const cleaned = rawTitle
    .replace(THREAD_TITLE_CONTROL_CHARS_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return cleaned.length > MAX_CUSTOM_THREAD_TITLE_LEN
    ? cleaned.slice(0, MAX_CUSTOM_THREAD_TITLE_LEN).trimEnd()
    : cleaned;
}

export function deriveThreadTitle(messages) {
  if (!Array.isArray(messages)) return DEFAULT_THREAD_TITLE;
  const firstUser = messages.find(
    (m) => m && m.role === "user" && typeof m.content === "string" && m.content.trim().length > 0
  );
  if (!firstUser) return DEFAULT_THREAD_TITLE;
  const singleLine = firstUser.content.replace(/\s+/g, " ").trim();
  if (singleLine.length <= MAX_THREAD_TITLE_LEN) return singleLine;
  return `${singleLine.slice(0, MAX_THREAD_TITLE_LEN - 1).trimEnd()}…`;
}

function sanitizeHistoryMessages(rawMessages, clampChars = false) {
  if (!Array.isArray(rawMessages)) return [];
  return rawMessages
    .filter(
      (item) =>
        item &&
        (item.role === "user" || item.role === "assistant") &&
        typeof item.content === "string"
    )
    .slice(-MAX_STORED_CHAT_TURNS)
    .map((item) => ({
      role: item.role,
      content:
        clampChars && item.content.length > MAX_THREAD_MESSAGE_CHARS
          ? item.content.slice(0, MAX_THREAD_MESSAGE_CHARS)
          : item.content
    }));
}

function createEmptyThread() {
  return {
    id: generateThreadId(),
    title: DEFAULT_THREAD_TITLE,
    customTitle: false,
    updatedAt: Date.now(),
    messages: []
  };
}

function readProjectThreadsFromStorage(projectId) {
  const storageKey = getThreadsStorageKey(projectId);
  const store = getThreadsStorage();
  if (!storageKey || !store) return null;
  try {
    const raw = store.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.threads)) {
      return null;
    }
    const seenIds = new Set();
    const threads = [];
    for (const item of parsed.threads) {
      if (!item || typeof item !== "object") continue;
      const id =
        typeof item.id === "string" && item.id.trim() && !seenIds.has(item.id.trim())
          ? item.id.trim()
          : generateThreadId();
      seenIds.add(id);
      const messages = sanitizeHistoryMessages(item.messages, true);
      const customClean = item.customTitle === true ? sanitizeCustomThreadTitle(item.title) : "";
      const hasCustomTitle = Boolean(customClean);
      threads.push({
        id,
        title: hasCustomTitle ? customClean : deriveThreadTitle(messages),
        customTitle: hasCustomTitle,
        updatedAt: Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : Date.now(),
        messages
      });
      if (threads.length >= MAX_CHAT_THREADS_PER_PROJECT) break;
    }
    if (threads.length === 0) return null;
    const activeThreadId =
      typeof parsed.activeThreadId === "string" && threads.some((t) => t.id === parsed.activeThreadId)
        ? parsed.activeThreadId
        : threads[0].id;
    return { activeThreadId, threads };
  } catch {
    return null;
  }
}

function buildBoundedThreadsPayload(threadsList, activeId) {
  const boundedThreads = threadsList.slice(0, MAX_CHAT_THREADS_PER_PROJECT).map((thread) => {
    const messages = sanitizeHistoryMessages(thread.messages, true);
    const customClean = thread.customTitle === true ? sanitizeCustomThreadTitle(thread.title) : "";
    const hasCustomTitle = Boolean(customClean);
    const entry = {
      id: thread.id,
      title: hasCustomTitle ? customClean : deriveThreadTitle(messages),
      updatedAt: Number.isFinite(Number(thread.updatedAt)) ? Number(thread.updatedAt) : Date.now(),
      messages
    };
    if (hasCustomTitle) {
      entry.customTitle = true;
    }
    return entry;
  });
  const payload = {
    version: 1,
    activeThreadId: boundedThreads.some((t) => t.id === activeId)
      ? activeId
      : boundedThreads[0]?.id || "",
    threads: boundedThreads
  };
  let serialized = JSON.stringify(payload);
  while (serialized.length > MAX_THREAD_STORE_CHARS) {
    // Recortar primero mensajes antiguos de hilos inactivos y luego del hilo activo
    const candidate =
      payload.threads.find((t) => t.id !== payload.activeThreadId && t.messages.length > 2) ||
      payload.threads.find((t) => t.messages.length > 2);
    if (candidate) {
      candidate.messages.shift();
      if (!candidate.customTitle) {
        candidate.title = deriveThreadTitle(candidate.messages);
      }
      serialized = JSON.stringify(payload);
      continue;
    }
    if (payload.threads.length > 1) {
      const dropIdx = payload.threads.findLastIndex((t) => t.id !== payload.activeThreadId);
      payload.threads.splice(dropIdx >= 0 ? dropIdx : payload.threads.length - 1, 1);
      serialized = JSON.stringify(payload);
      continue;
    }
    break;
  }
  return { payload, serialized };
}

function writeProjectThreadsToStorage(projectId, threadsList, activeId) {
  const storageKey = getThreadsStorageKey(projectId);
  const store = getThreadsStorage();
  if (!storageKey || !store) return;
  try {
    const { payload, serialized } = buildBoundedThreadsPayload(threadsList, activeId);
    try {
      store.setItem(storageKey, serialized);
    } catch {
      // Si se excede la cuota de localStorage, conservar solo el hilo activo recortado
      const activeOnly = payload.threads.filter((t) => t.id === payload.activeThreadId).slice(0, 1);
      if (activeOnly.length > 0) {
        activeOnly[0].messages = activeOnly[0].messages.slice(-6);
        store.setItem(
          storageKey,
          JSON.stringify({
            version: 1,
            activeThreadId: activeOnly[0].id,
            threads: activeOnly
          })
        );
      }
    }
  } catch {
    // Entorno restringido o sin cuota disponible
  }
}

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
  onEnsurePanelVisible,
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
  let projectThreads = [createEmptyThread()];
  let activeThreadId = projectThreads[0].id;
  /** @type {Array<{ role: "user" | "assistant", content: string }>} */
  let conversation = projectThreads[0].messages;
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

  function getUndoSignature(info) {
    return `${info.label}::${info.fileCount ?? 1}`;
  }

  function syncUndoBar() {
    if (!undoBarEl || !undoLabelEl) return;
    const info = typeof getLastAiApplyInfo === "function" ? getLastAiApplyInfo() : null;
    if (!info || !info.label) {
      undoDismissedSignature = null;
      undoBarEl.hidden = true;
      return;
    }
    if (undoDismissedSignature === getUndoSignature(info)) {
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
      undoDismissedSignature = info ? getUndoSignature(info) : "__dismissed__";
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

  function refreshTokensOrMarkDirty() {
    if (panelVisible) {
      promptContext?.updateTokenEstimate();
    } else {
      selectionDirty = true;
    }
  }

  function getActiveThread() {
    let found = projectThreads.find((t) => t.id === activeThreadId);
    if (!found) {
      if (projectThreads.length === 0) {
        projectThreads = [createEmptyThread()];
      }
      found = projectThreads[0];
      activeThreadId = found.id;
    }
    return found;
  }

  function syncActiveThreadMeta() {
    const active = getActiveThread();
    active.messages = conversation;
    if (active.customTitle) {
      const clean = sanitizeCustomThreadTitle(active.title);
      if (clean) {
        active.title = clean;
      } else {
        active.customTitle = false;
        active.title = deriveThreadTitle(conversation);
      }
    } else {
      active.title = deriveThreadTitle(conversation);
    }
    return active;
  }

  function syncThreadsUi() {
    syncActiveThreadMeta();
    messageView.renderThreadsBar?.(projectThreads, activeThreadId);
  }

  function persistCurrentProjectThreads() {
    const active = syncActiveThreadMeta();
    active.updatedAt = Date.now();
    if (conversationKey) {
      writeProjectThreadsToStorage(conversationKey, projectThreads, activeThreadId);
    }
  }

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
      refreshTokensOrMarkDirty();
    },
    onSelectThread(threadId) {
      selectThread(threadId);
    },
    onCreateThread() {
      createNewThread();
    },
    onRenameThread(nextTitle) {
      renameThread(nextTitle, activeThreadId);
    },
    onDeleteThread() {
      deleteThread(activeThreadId);
    },
    listenOpts,
    passiveListenOpts
  });

  const settingsPanel = createChatSettingsPanel({
    onKeysImported,
    onOpenKeyVault,
    onAppendErrorBanner: (msg) => messageView.appendErrorBanner(msg),
    onSettingsChanged: refreshTokensOrMarkDirty,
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
    getConversation: () => conversation,
    hasActiveApiKey: () => settingsPanel.hasActiveApiKey(),
    isDestroyed: () => destroyed,
    isPanelVisible: () => panelVisible,
    listenOpts
  });

  messageView.renderConversation(conversation, false);
  syncThreadsUi();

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
    refreshTokensOrMarkDirty();
  }

  clearChatBtn?.addEventListener("click", () => {
    abortProjectStream(conversationKey);
    currentStreamStatus = "";
    const active = getActiveThread();
    active.messages = [];
    active.title = DEFAULT_THREAD_TITLE;
    active.customTitle = false;
    active.updatedAt = Date.now();
    conversation = active.messages;
    persistCurrentProjectThreads();
    messageView.renderConversation(conversation, false);
    setStreamingUiState(false);
    syncThreadsUi();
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
    await sendPrompt(userText, apiKey, { forceFullRender: true });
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

  async function sendPrompt(userText, apiKey, { forceFullRender = false } = {}) {
    if (destroyed) return;
    const key = conversationKey;
    const threadId = activeThreadId;
    const convo = conversation;
    if (activeStreams.has(key)) return;
    const streamProviderId = settingsPanel.getActiveProviderId();
    const streamModelId = settingsPanel.getActiveModelId();
    convo.push({ role: "user", content: userText });
    const assistantEntry = { role: "assistant", content: "" };
    convo.push(assistantEntry);

    if (conversationKey === key && activeThreadId === threadId) {
      persistCurrentProjectThreads();
      syncThreadsUi();
    }

    const stream = {
      controller: new AbortController(),
      convo,
      threadId,
      discarded: false,
      rafId: 0,
      rafPending: false,
      flushNow: null
    };
    activeStreams.set(key, stream);
    const isVisible = () =>
      !destroyed && conversationKey === key && activeThreadId === threadId && conversation === convo;

    messageView.setAutoScrollPinned(true);
    if (forceFullRender || !messageView.appendConversationTurnToDom(userText, convo.length - 1)) {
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
      const rawPromptToSend = promptContext.expandSlashCommand(userText);

      const knownSecretsSet = new Set(collectActiveKnownSecrets());
      if (typeof apiKey === "string" && apiKey.trim().length >= 8) {
        knownSecretsSet.add(apiKey.trim());
      }
      const knownSecrets = Array.from(knownSecretsSet);
      const scrubUserText = (text) => redactSensitiveTokens(String(text ?? ""), knownSecrets);

      const promptToSend = scrubUserText(rawPromptToSend);
      const messagesForAi = cleanHistoryForAi(convo.slice(0, -2)).map((m) => ({
        ...m,
        content: scrubUserText(m.content)
      }));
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
        onReasoning() {
          if (streamSettled || !isVisible() || assistantEntry.content.length > 0) return;
          if (currentStreamStatus !== "Razonando…") {
            currentStreamStatus = "Razonando…";
            scheduleRender();
          }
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
        if (conversationKey === key && activeThreadId === threadId) {
          persistCurrentProjectThreads();
          syncThreadsUi();
        }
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

  function abortAllActiveStreams() {
    for (const key of Array.from(activeStreams.keys())) {
      abortProjectStream(key);
    }
  }

  function createNewThread() {
    if (destroyed) return null;
    abortProjectStream(conversationKey);
    currentStreamStatus = "";
    const current = syncActiveThreadMeta();
    if (current.messages.length === 0) {
      persistCurrentProjectThreads();
      syncThreadsUi();
      promptInput?.focus?.();
      return activeThreadId;
    }
    current.updatedAt = Date.now();
    const nextThread = createEmptyThread();
    projectThreads.unshift(nextThread);
    if (projectThreads.length > MAX_CHAT_THREADS_PER_PROJECT) {
      projectThreads.splice(MAX_CHAT_THREADS_PER_PROJECT);
    }
    activeThreadId = nextThread.id;
    conversation = nextThread.messages;
    persistCurrentProjectThreads();
    messageView.setAutoScrollPinned(true);
    messageView.renderConversation(conversation, false);
    setStreamingUiState(false);
    syncThreadsUi();
    promptContext.updateTokenEstimate();
    onConversationChange?.([], conversationKey);
    promptInput?.focus?.();
    return activeThreadId;
  }

  function selectThread(threadId) {
    if (destroyed || !threadId || threadId === activeThreadId) return false;
    const target = projectThreads.find((t) => t.id === threadId);
    if (!target) return false;
    abortProjectStream(conversationKey);
    currentStreamStatus = "";
    syncActiveThreadMeta();
    activeThreadId = target.id;
    conversation = target.messages;
    persistCurrentProjectThreads();
    messageView.setAutoScrollPinned(true);
    messageView.renderConversation(conversation, false);
    setStreamingUiState(false);
    syncThreadsUi();
    messageView.scrollToBottom(true);
    promptContext.updateTokenEstimate();
    onConversationChange?.(
      conversation.map((m) => ({ role: m.role, content: m.content })),
      conversationKey
    );
    return true;
  }

  function renameThread(newTitle, threadId = activeThreadId) {
    if (destroyed) return false;
    const target = projectThreads.find((t) => t.id === threadId);
    if (!target) return false;
    const clean = sanitizeCustomThreadTitle(newTitle);
    if (clean) {
      target.title = clean;
      target.customTitle = true;
    } else {
      target.customTitle = false;
      target.title = deriveThreadTitle(target.messages);
    }
    target.updatedAt = Date.now();
    persistCurrentProjectThreads();
    syncThreadsUi();
    return true;
  }

  function deleteThread(threadId = activeThreadId) {
    if (destroyed) return false;
    const idx = projectThreads.findIndex((t) => t.id === threadId);
    if (idx === -1) return false;
    abortProjectStream(conversationKey);
    currentStreamStatus = "";
    if (projectThreads.length > 1) {
      projectThreads.splice(idx, 1);
      if (activeThreadId === threadId) {
        activeThreadId = projectThreads[0].id;
        conversation = projectThreads[0].messages;
      }
    } else {
      projectThreads[0].messages = [];
      projectThreads[0].title = DEFAULT_THREAD_TITLE;
      projectThreads[0].customTitle = false;
      projectThreads[0].updatedAt = Date.now();
      activeThreadId = projectThreads[0].id;
      conversation = projectThreads[0].messages;
    }
    persistCurrentProjectThreads();
    messageView.setAutoScrollPinned(true);
    messageView.renderConversation(conversation, false);
    setStreamingUiState(false);
    syncThreadsUi();
    promptContext.updateTokenEstimate();
    onConversationChange?.(
      conversation.map((m) => ({ role: m.role, content: m.content })),
      conversationKey
    );
    return true;
  }

  function loadProjectConversations(nextHistory, key = null, { forceAbort = false } = {}) {
    if (destroyed) return;
    const isProjectSwitch = key !== conversationKey;
    if (isProjectSwitch && conversationKey) {
      persistCurrentProjectThreads();
    }
    if (forceAbort || isProjectSwitch) {
      abortAllActiveStreams();
      currentStreamStatus = "";
    }
    conversationKey = key;
    undoDismissedSignature = null;
    syncUndoBar();
    promptContext.clearMentions();
    promptContext.closeMentionPopover();
    messageView.resetSelectionCache();
    messageView.setAutoScrollPinned(true);

    if (!forceAbort && !isProjectSwitch) {
      const live = activeStreams.get(key);
      if (live && !live.discarded) {
        conversation = live.convo;
        if (live.threadId && projectThreads.some((t) => t.id === live.threadId)) {
          activeThreadId = live.threadId;
        }
        messageView.renderConversation(conversation, true);
        setStreamingUiState(true);
        syncThreadsUi();
        messageView.scrollToBottom(true);
        return;
      }
    }

    setStreamingUiState(false);
    const filteredHistory = sanitizeHistoryMessages(nextHistory, false);
    const stored = readProjectThreadsFromStorage(key);
    if (stored && stored.threads.length > 0) {
      projectThreads = stored.threads;
      const active = projectThreads.find((t) => t.id === stored.activeThreadId) || projectThreads[0];
      activeThreadId = active.id;
      if (projectThreads.length === 1 && active.messages.length === 0 && filteredHistory.length > 0) {
        active.messages = filteredHistory;
        if (!active.customTitle) {
          active.title = deriveThreadTitle(filteredHistory);
        }
        active.updatedAt = Date.now();
        writeProjectThreadsToStorage(key, projectThreads, activeThreadId);
      }
      conversation = active.messages;
    } else {
      const initial = createEmptyThread();
      initial.messages = filteredHistory;
      initial.title = deriveThreadTitle(filteredHistory);
      projectThreads = [initial];
      activeThreadId = initial.id;
      conversation = initial.messages;
      if (key && filteredHistory.length > 0) {
        writeProjectThreadsToStorage(key, projectThreads, activeThreadId);
      }
    }

    messageView.renderConversation(conversation, false);
    syncThreadsUi();
    messageView.scrollToBottom(true);
    promptContext.updateTokenEstimate();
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

  function askAboutError({
    filePath = "",
    line = null,
    column = null,
    message = "",
    code = "",
    autoSend = true
  } = {}) {
    if (destroyed) {
      return { sent: false, prompt: "" };
    }

    let resolvedFilePath = typeof filePath === "string" ? filePath : "";
    let resolvedCode = typeof code === "string" ? code : "";
    if (!resolvedCode && typeof getContextSnapshot === "function") {
      const snap = getContextSnapshot();
      const active = snap?.activeFile;
      const activePath = active?.path || active?.name || "";
      if (active && typeof active.content === "string" && (!resolvedFilePath || activePath === resolvedFilePath)) {
        resolvedCode = active.content;
        if (!resolvedFilePath) {
          resolvedFilePath = activePath;
        }
      } else if (resolvedFilePath && Array.isArray(snap?.projectFiles)) {
        const matched = snap.projectFiles.find(
          (f) => f && f.path === resolvedFilePath && typeof f.content === "string" && f.content.length > 0
        );
        if (matched) {
          resolvedCode = matched.content;
        }
      }
    }

    const prompt = buildErrorFixPrompt({
      filePath: resolvedFilePath,
      line,
      column,
      message,
      code: resolvedCode,
      radiusLines: 25
    });

    onEnsurePanelVisible?.();
    setPanelVisible(true);
    promptContext.closeMentionPopover();

    const activeProvider = settingsPanel.getActiveProviderId();
    const hasConfiguredKey = Boolean(getApiKey(activeProvider));
    const hasActiveStream = activeStreams.has(conversationKey);

    if (autoSend !== false && hasConfiguredKey && !hasActiveStream) {
      const apiKey = settingsPanel.preflightAuthCheck();
      if (apiKey) {
        if (promptInput) {
          promptInput.value = "";
        }
        messageView.setAutoScrollPinned(true);
        void sendPrompt(prompt, apiKey);
        return { sent: true, prompt };
      }
    }

    if (promptInput) {
      promptInput.value = prompt;
      promptInput.focus?.();
    }
    promptContext.updateTokenEstimate();

    if (!hasConfiguredKey) {
      settingsPanel.preflightAuthCheck();
      promptInput?.focus?.();
    }

    return { sent: false, prompt };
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
    CREDENTIALS_UPDATED_EVENT,
    () => {
      if (destroyed) return;
      settingsPanel.onCredentialsUpdated();
      refreshTokensOrMarkDirty();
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
    askAboutError,
    abortProjectStream,
    setProject(projectId, fallbackHistory = []) {
      loadProjectConversations(fallbackHistory, projectId, { forceAbort: true });
    },
    setConversation(nextHistory, key = null) {
      loadProjectConversations(nextHistory, key, { forceAbort: false });
    },
    createNewThread,
    selectThread,
    renameThread,
    deleteThread,
    getThreads() {
      syncActiveThreadMeta();
      return projectThreads.map((t) => ({
        id: t.id,
        title: t.title,
        customTitle: Boolean(t.customTitle),
        updatedAt: t.updatedAt,
        messageCount: t.messages.length,
        active: t.id === activeThreadId
      }));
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
