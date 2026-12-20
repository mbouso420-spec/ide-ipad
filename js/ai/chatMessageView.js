/**
 * Submódulo de vista del flujo de mensajes del Asistente IA:
 * motor incremental DOM durante streaming SSE, promoción de párrafos, planes multi-archivo,
 * bloques de código con acciones táctiles y sincronización de estado de botones.
 */

import { icon } from "../ui/icons.js";
import { t } from "../i18n/i18n.js";
import { escapeHtml } from "../utils/dom.js";
import {
  copyToClipboardSafe,
  formatProseHtml,
  parseMarkdownSegments,
  parseMarkdownSegmentsIncremental
} from "./markdownRenderer.js";
import { MAX_AI_ATTACHMENTS } from "./mentionPopover.js";

export function createChatMessageView({
  streamContainer,
  scrollBody,
  promptInput,
  composerForm,
  getSelectionSnapshot,
  getCurrentStreamStatus,
  onInsertAtCursor,
  onReplaceSelection,
  onApplyWholeFile,
  onApplyToFile,
  onApplyMultiFile,
  onAfterTurnDomChange,
  onSelectThread,
  onCreateThread,
  onRenameThread,
  onDeleteThread,
  listenOpts,
  passiveListenOpts
}) {
  const streamDomState = new WeakMap();
  const transientTimers = new Set();
  let autoScrollPinned = true;
  let lastHasSelection = null;
  let destroyed = false;
  let threadsBarEl = null;
  let threadSelectEl = null;
  let actionsWrapEl = null;
  let renameWrapEl = null;
  let renameInputEl = null;
  let renameConfirmBtn = null;
  let renameCancelBtn = null;
  let renameThreadBtn = null;
  let newThreadBtn = null;
  let deleteThreadBtn = null;
  let isRenamingThread = false;
  let lastRenderedThreads = [];
  let lastRenderedActiveThreadId = "";

  function closeInlineRename(restoreFocus = false) {
    if (!isRenamingThread) return;
    isRenamingThread = false;
    if (renameWrapEl) renameWrapEl.hidden = true;
    if (threadSelectEl) threadSelectEl.hidden = false;
    if (actionsWrapEl) actionsWrapEl.hidden = false;
    if (restoreFocus) {
      renameThreadBtn?.focus?.();
    }
  }

  function confirmInlineRename() {
    if (!isRenamingThread || destroyed) return;
    const nextValue = renameInputEl ? renameInputEl.value : "";
    closeInlineRename(false);
    onRenameThread?.(nextValue);
    threadSelectEl?.focus?.();
  }

  function openInlineRename() {
    if (destroyed || !renameWrapEl || !renameInputEl) return;
    const active = lastRenderedThreads.find((t) => t.id === lastRenderedActiveThreadId) || lastRenderedThreads[0];
    const currentTitle =
      active && (active.customTitle || active.title !== "Nueva conversación") ? active.title || "" : "";
    isRenamingThread = true;
    renameInputEl.value = currentTitle;
    if (threadSelectEl) threadSelectEl.hidden = true;
    if (actionsWrapEl) actionsWrapEl.hidden = true;
    renameWrapEl.hidden = false;
    renameInputEl.focus?.();
    renameInputEl.select?.();
  }

  function mountThreadsBar() {
    if (typeof document === "undefined" || typeof document.createElement !== "function") return;
    const anchor = scrollBody || streamContainer;
    const parent = anchor?.parentElement || null;
    if (!parent) return;

    threadsBarEl = document.createElement("div");
    threadsBarEl.id = "chat-threads-bar";
    threadsBarEl.className = "chat-threads-bar";
    threadsBarEl.setAttribute("role", "region");
    threadsBarEl.setAttribute("aria-label", "Conversaciones del proyecto");

    threadSelectEl = document.createElement("select");
    threadSelectEl.id = "chat-thread-select";
    threadSelectEl.className = "chat-thread-select";
    threadSelectEl.setAttribute("aria-label", "Seleccionar conversación");
    threadSelectEl.addEventListener(
      "change",
      () => {
        if (destroyed) return;
        closeInlineRename(false);
        onSelectThread?.(threadSelectEl.value);
      },
      listenOpts
    );

    renameWrapEl = document.createElement("div");
    renameWrapEl.className = "chat-thread-rename-wrap";
    renameWrapEl.hidden = true;

    renameInputEl = document.createElement("input");
    renameInputEl.id = "chat-thread-rename-input";
    renameInputEl.type = "text";
    renameInputEl.className = "chat-thread-rename-input";
    renameInputEl.maxLength = 48;
    renameInputEl.setAttribute("maxlength", "48");
    renameInputEl.setAttribute("aria-label", "Renombrar conversación");
    renameInputEl.placeholder = "Nombre (vacío = automático)";
    renameInputEl.addEventListener(
      "keydown",
      (event) => {
        if (destroyed) return;
        if (event.key === "Enter") {
          event.preventDefault();
          confirmInlineRename();
        } else if (event.key === "Escape") {
          event.preventDefault();
          closeInlineRename(true);
        }
      },
      listenOpts
    );

    renameConfirmBtn = document.createElement("button");
    renameConfirmBtn.id = "btn-chat-rename-confirm";
    renameConfirmBtn.type = "button";
    renameConfirmBtn.className = "btn btn-xs chat-thread-btn chat-thread-rename-confirm-btn";
    renameConfirmBtn.title = "Guardar nombre";
    renameConfirmBtn.setAttribute("aria-label", "Guardar nombre");
    renameConfirmBtn.innerHTML = icon("check");
    renameConfirmBtn.addEventListener(
      "click",
      () => {
        if (destroyed) return;
        confirmInlineRename();
      },
      listenOpts
    );

    renameCancelBtn = document.createElement("button");
    renameCancelBtn.id = "btn-chat-rename-cancel";
    renameCancelBtn.type = "button";
    renameCancelBtn.className = "btn btn-xs chat-thread-btn chat-thread-rename-cancel-btn";
    renameCancelBtn.title = "Cancelar renombrado";
    renameCancelBtn.setAttribute("aria-label", "Cancelar renombrado");
    renameCancelBtn.innerHTML = icon("x");
    renameCancelBtn.addEventListener(
      "click",
      () => {
        if (destroyed) return;
        closeInlineRename(true);
      },
      listenOpts
    );

    renameWrapEl.appendChild(renameInputEl);
    renameWrapEl.appendChild(renameConfirmBtn);
    renameWrapEl.appendChild(renameCancelBtn);

    actionsWrapEl = document.createElement("div");
    actionsWrapEl.className = "chat-threads-actions";

    renameThreadBtn = document.createElement("button");
    renameThreadBtn.id = "btn-chat-rename-thread";
    renameThreadBtn.type = "button";
    renameThreadBtn.className = "btn btn-xs chat-thread-btn chat-thread-rename-btn";
    renameThreadBtn.title = t("assistant.threads.renameTitle");
    renameThreadBtn.setAttribute("aria-label", t("assistant.threads.renameTitle"));
    renameThreadBtn.innerHTML = icon("edit");
    renameThreadBtn.addEventListener(
      "click",
      () => {
        if (destroyed) return;
        openInlineRename();
      },
      listenOpts
    );

    newThreadBtn = document.createElement("button");
    newThreadBtn.id = "btn-chat-new-thread";
    newThreadBtn.type = "button";
    newThreadBtn.className = "btn btn-xs chat-thread-btn chat-thread-new-btn";
    newThreadBtn.title = t("assistant.threads.newBtnTitle");
    newThreadBtn.setAttribute("aria-label", t("assistant.threads.newBtnTitle"));
    newThreadBtn.innerHTML = `${icon("plus")}<span>${escapeHtml(t("assistant.threads.newBtn"))}</span>`;
    newThreadBtn.addEventListener(
      "click",
      () => {
        if (destroyed) return;
        closeInlineRename(false);
        onCreateThread?.();
      },
      listenOpts
    );

    deleteThreadBtn = document.createElement("button");
    deleteThreadBtn.id = "btn-chat-delete-thread";
    deleteThreadBtn.type = "button";
    deleteThreadBtn.className = "btn btn-xs chat-thread-btn chat-thread-delete-btn";
    deleteThreadBtn.title = t("assistant.threads.deleteTitle");
    deleteThreadBtn.setAttribute("aria-label", t("assistant.threads.deleteTitle"));
    deleteThreadBtn.innerHTML = icon("trash");
    deleteThreadBtn.addEventListener(
      "click",
      () => {
        if (destroyed) return;
        closeInlineRename(false);
        onDeleteThread?.();
      },
      listenOpts
    );

    actionsWrapEl.appendChild(renameThreadBtn);
    actionsWrapEl.appendChild(newThreadBtn);
    actionsWrapEl.appendChild(deleteThreadBtn);
    threadsBarEl.appendChild(threadSelectEl);
    threadsBarEl.appendChild(renameWrapEl);
    threadsBarEl.appendChild(actionsWrapEl);

    if (typeof parent.insertBefore === "function") {
      parent.insertBefore(threadsBarEl, anchor);
    } else if (typeof parent.appendChild === "function") {
      parent.appendChild(threadsBarEl);
    }
  }

  function renderThreadsBar(threads = [], activeThreadId = "") {
    if (!threadsBarEl || !threadSelectEl) return;
    const list = Array.isArray(threads) ? threads : [];
    if (isRenamingThread && activeThreadId && activeThreadId !== lastRenderedActiveThreadId) {
      closeInlineRename(false);
    }
    lastRenderedThreads = list;
    lastRenderedActiveThreadId = activeThreadId;
    threadSelectEl.innerHTML = "";
    for (const thread of list) {
      const opt = document.createElement("option");
      opt.value = thread.id;
      const isDefaultTitle = !thread.title || thread.title === "Nueva conversación";
      opt.textContent = isDefaultTitle ? t("assistant.threads.newTitle") : thread.title;
      threadSelectEl.appendChild(opt);
    }
    if (activeThreadId) {
      threadSelectEl.value = activeThreadId;
    }
    if (renameThreadBtn) {
      const renameLbl = t("assistant.threads.renameTitle");
      renameThreadBtn.title = renameLbl;
      renameThreadBtn.setAttribute("aria-label", renameLbl);
    }
    if (newThreadBtn) {
      const newTitle = t("assistant.threads.newBtnTitle");
      newThreadBtn.title = newTitle;
      newThreadBtn.setAttribute("aria-label", newTitle);
      newThreadBtn.innerHTML = `${icon("plus")}<span>${escapeHtml(t("assistant.threads.newBtn"))}</span>`;
    }
    if (deleteThreadBtn) {
      const actionLabel = list.length > 1 ? t("assistant.threads.deleteTitle") : t("assistant.threads.clearTitle");
      deleteThreadBtn.title = actionLabel;
      deleteThreadBtn.setAttribute("aria-label", actionLabel);
    }
  }

  mountThreadsBar();

  function scheduleTransientReset(fn, delayMs) {
    if (destroyed) return;
    let timerId = 0;
    timerId = window.setTimeout(() => {
      transientTimers.delete(timerId);
      if (destroyed) return;
      fn();
    }, delayMs);
    transientTimers.add(timerId);
  }

  function clearTransientTimers() {
    for (const id of transientTimers) {
      window.clearTimeout(id);
    }
    transientTimers.clear();
  }

  scrollBody?.addEventListener?.(
    "scroll",
    () => {
      const gap = (scrollBody.scrollHeight || 0) - (scrollBody.scrollTop || 0) - (scrollBody.clientHeight || 0);
      autoScrollPinned = gap <= 48;
    },
    passiveListenOpts
  );

  function scrollToBottom(force = false) {
    if (scrollBody && (force || autoScrollPinned)) {
      scrollBody.scrollTop = scrollBody.scrollHeight;
    }
  }

  function createCodeActionButton(iconName, label, title, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-ghost btn-sm";
    btn.title = title;
    btn.innerHTML = `${icon(iconName)}<span>${escapeHtml(label)}</span>`;
    btn.addEventListener("click", onClick);
    return btn;
  }

  function buildMultiFilePlanElement(multiFiles) {
    const planEl = document.createElement("div");
    planEl.className = "chat-multi-file-plan";

    const planHeader = document.createElement("div");
    planHeader.className = "chat-multi-file-plan-header";

    const planBadge = document.createElement("span");
    planBadge.className = "chat-multi-file-plan-badge";
    planBadge.innerHTML = `${icon("sparkles")}<span>Plan multi-archivo detectado (${multiFiles.length} archivos)</span>`;

    const defaultApplyAllHtml = `${icon("gitCompare")}<span>Revisar y aplicar cambios</span>`;
    const btnApplyAll = document.createElement("button");
    btnApplyAll.type = "button";
    btnApplyAll.className = "btn btn-primary btn-sm chat-multi-apply-all-btn";
    btnApplyAll.innerHTML = defaultApplyAllHtml;
    btnApplyAll.addEventListener("click", async () => {
      btnApplyAll.disabled = true;
      btnApplyAll.innerHTML = `${icon("refreshCw")}<span>Revisando lote…</span>`;
      if (typeof onApplyMultiFile === "function") {
        try {
          const applied = await onApplyMultiFile(
            multiFiles.map((m) => ({ path: m.filePath, code: m.code, lang: m.lang }))
          );
          if (applied === false || applied === 0) {
            btnApplyAll.disabled = false;
            btnApplyAll.innerHTML = `${icon("x")}<span>Sin cambios aplicados</span>`;
            scheduleTransientReset(() => {
              if (!btnApplyAll.isConnected) return;
              btnApplyAll.innerHTML = defaultApplyAllHtml;
            }, 1500);
          } else {
            const countLabel = typeof applied === "number" ? applied : multiFiles.length;
            btnApplyAll.innerHTML = `${icon("check")}<span>¡${countLabel} archivo(s) aplicados!</span>`;
            scheduleTransientReset(() => {
              if (!btnApplyAll.isConnected) return;
              btnApplyAll.disabled = false;
              btnApplyAll.innerHTML = defaultApplyAllHtml;
            }, 2500);
          }
        } catch {
          btnApplyAll.disabled = false;
          btnApplyAll.innerHTML = `${icon("x")}<span>Error al aplicar</span>`;
          scheduleTransientReset(() => {
            if (!btnApplyAll.isConnected) return;
            btnApplyAll.innerHTML = defaultApplyAllHtml;
          }, 1500);
        }
      } else {
        btnApplyAll.disabled = false;
      }
    });

    planHeader.append(planBadge, btnApplyAll);

    const chipsTrack = document.createElement("div");
    chipsTrack.className = "chat-multi-file-chips";
    for (const mf of multiFiles) {
      const chip = document.createElement("span");
      chip.className = "chat-multi-file-chip";
      chip.innerHTML = `${icon("fileCode")}<span>${escapeHtml(mf.filePath)}</span>`;
      chipsTrack.appendChild(chip);
    }

    planEl.append(planHeader, chipsTrack);
    return planEl;
  }

  function buildCodeBlockElement(lang, code, filePath = null, contextHint = null) {
    const block = document.createElement("div");
    block.className = "chat-code-block";

    const header = document.createElement("div");
    header.className = "chat-code-header-wrap";

    const infoWrap = document.createElement("div");
    infoWrap.style.display = "flex";
    infoWrap.style.alignItems = "center";
    infoWrap.style.gap = "var(--space-2xs)";

    const langSpan = document.createElement("span");
    langSpan.className = "code-font";
    langSpan.textContent = lang || "código";
    infoWrap.appendChild(langSpan);

    if (filePath) {
      const pathBadge = document.createElement("span");
      pathBadge.className = "chat-code-filepath";
      pathBadge.innerHTML = `${icon("fileCode")}<span>${escapeHtml(filePath)}</span>`;
      infoWrap.appendChild(pathBadge);
    }

    const pre = document.createElement("pre");
    pre.className = "chat-code-pre code-font";
    const codeEl = document.createElement("code");
    codeEl.textContent = code;
    pre.appendChild(codeEl);
    const getLiveCode = () => codeEl.textContent || "";

    const actions = document.createElement("div");
    actions.className = "chat-code-actions-wrap";

    const btnInsert = createCodeActionButton(
      "arrowDownLeft",
      "En cursor",
      "Insertar en la posición del cursor",
      async () => {
        btnInsert.disabled = true;
        let inserted = false;
        try {
          inserted = (await onInsertAtCursor?.(getLiveCode(), lang)) !== false;
        } catch {
          inserted = false;
        } finally {
          btnInsert.disabled = false;
        }
        btnInsert.innerHTML = inserted
          ? `${icon("check")}<span>Insertado</span>`
          : `${icon("x")}<span>Sin archivo abierto</span>`;
        scheduleTransientReset(() => {
          if (!btnInsert.isConnected) return;
          btnInsert.innerHTML = `${icon("arrowDownLeft")}<span>En cursor</span>`;
        }, inserted ? 1300 : 2200);
      }
    );

    const hasSelNow = Boolean(getSelectionSnapshot?.()?.selection?.lineCount > 0);
    const btnReplace = createCodeActionButton(
      "replace",
      "Reemplazar código",
      hasSelNow
        ? "Reemplazar las líneas seleccionadas"
        : "Reemplazar línea o bloque correspondiente en el editor",
      async () => {
        if (typeof onReplaceSelection !== "function") return;
        btnReplace.disabled = true;
        let applied = false;
        try {
          applied = (await onReplaceSelection(getLiveCode(), contextHint)) !== false;
        } catch {
          applied = false;
        } finally {
          btnReplace.disabled = false;
        }
        btnReplace.innerHTML = applied
          ? `${icon("check")}<span>Reemplazado</span>`
          : `${icon("x")}<span>No aplicado</span>`;
        scheduleTransientReset(() => {
          if (!btnReplace.isConnected) return;
          btnReplace.innerHTML = `${icon("replace")}<span>Reemplazar código</span>`;
        }, applied ? 1300 : 2000);
      }
    );
    btnReplace.dataset.action = "replace-selection";

    let btnApplyAction;
    if (filePath && typeof onApplyToFile === "function") {
      const baseName = filePath.split("/").pop();
      btnApplyAction = createCodeActionButton(
        "fileCheck",
        `Aplicar a ${baseName}`,
        `Aplicar o crear archivo ${filePath}`,
        async () => {
          btnApplyAction.disabled = true;
          try {
            const applied = await onApplyToFile(filePath, getLiveCode(), lang);
            btnApplyAction.innerHTML =
              applied === false
                ? `${icon("x")}<span>Cancelado</span>`
                : `${icon("check")}<span>Guardado</span>`;
          } catch {
            btnApplyAction.innerHTML = `${icon("x")}<span>Error</span>`;
          }
          scheduleTransientReset(() => {
            if (!btnApplyAction.isConnected) return;
            btnApplyAction.disabled = false;
            btnApplyAction.innerHTML = `${icon("fileCheck")}<span>Aplicar a ${escapeHtml(baseName)}</span>`;
          }, 1500);
        }
      );
    } else {
      btnApplyAction = createCodeActionButton(
        "fileCheck",
        "Aplicar cambios",
        "Revisar diferencias y aplicar al archivo (reversible con Deshacer)",
        () => {
          onApplyWholeFile?.(getLiveCode(), lang, contextHint);
        }
      );
    }

    const btnCopy = createCodeActionButton("copy", "Copiar", "Copiar bloque al portapapeles", async () => {
      const copied = await copyToClipboardSafe(getLiveCode());
      btnCopy.innerHTML = copied
        ? `${icon("check")}<span>Copiado</span>`
        : `${icon("x")}<span>Sin acceso</span>`;
      scheduleTransientReset(() => {
        if (!btnCopy.isConnected) return;
        btnCopy.innerHTML = `${icon("copy")}<span>Copiar</span>`;
      }, 1400);
    });

    actions.append(btnInsert, btnReplace, btnApplyAction, btnCopy);
    header.append(infoWrap, actions);

    block.append(header, pre);
    return block;
  }

  function appendSegmentNodes(targetParent, seg, contextHint, insertBeforeNode = null) {
    if (seg.type === "prose") {
      const wrapper = document.createElement("div");
      wrapper.innerHTML = formatProseHtml(seg.content);
      while (wrapper.firstChild) {
        targetParent.insertBefore(wrapper.firstChild, insertBeforeNode);
      }
      return;
    }
    const block = buildCodeBlockElement(seg.lang, seg.code, seg.filePath, contextHint);
    targetParent.insertBefore(block, insertBeforeNode);
  }

  function appendClosedSegmentsRange(container, state, segments, targetCount) {
    for (let i = 0; i < targetCount; i += 1) {
      const seg = segments[i];
      if (seg.type === "prose") {
        state.lastProseContent += (state.lastProseContent ? "\n" : "") + (seg.content || "");
        appendSegmentNodes(container, seg, null, state.tailHost);
      } else {
        const contextHint = {
          precedingProse: state.lastProseContent,
          previousCodeBlock: state.previousCodeBlock
        };
        appendSegmentNodes(container, seg, contextHint, state.tailHost);
        state.previousCodeBlock = seg.code || "";
        state.lastProseContent = "";
        if (seg.filePath) {
          state.closedFileSegments.push(seg);
        }
      }
      state.closedCount += 1;
    }
  }

  function populateAssistantNode(container, markdownText, isStreaming) {
    let state = streamDomState.get(container);
    const hasValidState =
      Boolean(state) &&
      state.tailHost.parentNode === container &&
      markdownText.length >= state.closedOffset &&
      (state.closedOffset === 0 ||
        markdownText.slice(Math.max(0, state.closedOffset - 32), state.closedOffset) === state.closedAnchor);

    if (!hasValidState) {
      streamDomState.delete(container);
      state = null;
    }

    if (isStreaming) {
      const parsed = parseMarkdownSegmentsIncremental(
        markdownText,
        state ? state.closedOffset : 0,
        state ? state.lastProseContent : ""
      );
      const tailSegs = parsed.segments;
      const tailOffsets = parsed.segmentOffsets;

      if ((!state || state.closedCount === 0) && tailSegs.length === 0) {
        streamDomState.delete(container);
        container.innerHTML = "";
        const waiting = document.createElement("p");
        waiting.className = "chat-streaming-note";
        waiting.textContent = getCurrentStreamStatus?.() || "Generando respuesta…";
        container.appendChild(waiting);
        return;
      }

      if (!state) {
        container.innerHTML = "";
        const tailHost = document.createElement("div");
        tailHost.className = "chat-streaming-tail";
        const indicator = document.createElement("span");
        indicator.className = "chat-streaming-note";
        indicator.textContent = "Escribiendo…";
        container.append(tailHost, indicator);
        state = {
          closedCount: 0,
          closedOffset: 0,
          closedAnchor: "",
          closedFileSegments: [],
          lastProseContent: "",
          previousCodeBlock: "",
          tailHost,
          indicator,
          lastTailKey: "",
          lastCodeText: ""
        };
        streamDomState.set(container, state);
      }

      const localClosedCount = Math.max(0, tailSegs.length - 1);
      if (localClosedCount > 0) {
        appendClosedSegmentsRange(container, state, tailSegs, localClosedCount);
        if (tailOffsets.length > localClosedCount) {
          state.closedOffset = tailOffsets[localClosedCount];
          state.closedAnchor = markdownText.slice(Math.max(0, state.closedOffset - 32), state.closedOffset);
        }
        state.lastTailKey = "";
        state.lastCodeText = "";
      }

      const activeSeg = tailSegs[tailSegs.length - 1];
      if (activeSeg) {
        if (activeSeg.type === "code") {
          const tailKey = `code:${state.closedCount}:${activeSeg.lang || ""}:${activeSeg.filePath || ""}`;
          const existingCodeEl =
            state.lastTailKey === tailKey ? state.tailHost.querySelector(".chat-code-pre code") : null;
          if (existingCodeEl) {
            if (
              state.lastCodeText &&
              activeSeg.code.startsWith(state.lastCodeText) &&
              existingCodeEl.firstChild &&
              typeof existingCodeEl.firstChild.appendData === "function"
            ) {
              const delta = activeSeg.code.slice(state.lastCodeText.length);
              if (delta) {
                existingCodeEl.firstChild.appendData(delta);
              }
            } else {
              existingCodeEl.textContent = activeSeg.code;
            }
            state.lastCodeText = activeSeg.code;
          } else {
            state.tailHost.innerHTML = "";
            const contextHint = {
              precedingProse: state.lastProseContent,
              previousCodeBlock: state.previousCodeBlock
            };
            appendSegmentNodes(state.tailHost, activeSeg, contextHint, null);
            state.lastTailKey = tailKey;
            state.lastCodeText = activeSeg.code;
          }
        } else {
          // Promocionar párrafos de prosa ya completados (delimitados por \n\n) para evitar re-parseo O(N²) en respuestas largas
          const rawTail = markdownText.slice(state.closedOffset);
          const paraSplitIdx = tailSegs.length === 1 ? rawTail.lastIndexOf("\n\n") : -1;
          if (paraSplitIdx > 0) {
            const stableText = rawTail.slice(0, paraSplitIdx).trim();
            if (stableText) {
              appendClosedSegmentsRange(container, state, [{ type: "prose", content: stableText }], 1);
            }
            state.closedOffset += paraSplitIdx + 2;
            state.closedAnchor = markdownText.slice(Math.max(0, state.closedOffset - 32), state.closedOffset);
            const remProse = rawTail.slice(paraSplitIdx + 2).trim();
            state.tailHost.innerHTML = "";
            state.lastTailKey = `prose:${state.closedCount}`;
            state.lastCodeText = "";
            if (remProse) {
              appendSegmentNodes(state.tailHost, { type: "prose", content: remProse }, null, null);
            }
          } else {
            state.tailHost.innerHTML = "";
            state.lastTailKey = `prose:${state.closedCount}`;
            state.lastCodeText = "";
            appendSegmentNodes(state.tailHost, activeSeg, null, null);
          }
        }
      }
      return;
    }

    if (state) {
      const parsed = parseMarkdownSegmentsIncremental(
        markdownText,
        state.closedOffset,
        state.lastProseContent
      );
      appendClosedSegmentsRange(container, state, parsed.segments, parsed.segments.length);
      state.tailHost.remove();
      state.indicator.remove();
      streamDomState.delete(container);

      if (state.closedFileSegments.length >= 2) {
        container.insertBefore(buildMultiFilePlanElement(state.closedFileSegments), container.firstChild);
      }
      return;
    }

    const segments = parseMarkdownSegments(markdownText);
    streamDomState.delete(container);
    container.innerHTML = "";

    const multiFiles = segments.filter((s) => s.type === "code" && s.filePath);
    if (multiFiles.length >= 2) {
      container.appendChild(buildMultiFilePlanElement(multiFiles));
    }

    const freshState = {
      closedCount: 0,
      closedFileSegments: [],
      lastProseContent: "",
      previousCodeBlock: "",
      tailHost: null
    };
    appendClosedSegmentsRange(container, freshState, segments, segments.length);
  }

  function appendConversationTurnToDom(userText, assistantIndex) {
    if (!streamContainer) return false;
    if (streamContainer.children.length === 0 || streamContainer.querySelector?.(".chat-empty-welcome")) {
      return false;
    }
    const capsule = document.createElement("div");
    capsule.className = "chat-user-capsule";
    capsule.textContent = userText;
    const aiNode = document.createElement("div");
    aiNode.className = "chat-ai-response";
    aiNode.dataset.assistantIndex = String(assistantIndex);
    populateAssistantNode(aiNode, "", true);
    streamContainer.append(capsule, aiNode);
    onAfterTurnDomChange?.();
    return true;
  }

  function renderConversation(conversation, isLiveStreamActive) {
    if (!streamContainer) return;
    clearTransientTimers();
    streamContainer.innerHTML = "";

    if (conversation.length === 0) {
      const welcome = document.createElement("div");
      welcome.className = "chat-empty-welcome";
      const descText = escapeHtml(t("assistant.welcome.desc", { max: MAX_AI_ATTACHMENTS })).replace(
        /@([a-zA-Z0-9áéíóúñ]+)/,
        "<code>@$1</code>"
      );
      welcome.innerHTML = `
        <div class="chat-empty-title">${escapeHtml(t("assistant.welcome.title"))}</div>
        <p>${descText}</p>
        <div class="chat-quick-prompts">
          <button type="button" class="btn btn-sm" data-quick-prompt="${escapeHtml(t("assistant.welcome.reviewPrompt"))}">${escapeHtml(t("assistant.welcome.reviewBtn"))}</button>
          <button type="button" class="btn btn-sm" data-quick-prompt="${escapeHtml(t("assistant.welcome.explainPrompt"))}">${escapeHtml(t("assistant.welcome.explainBtn"))}</button>
        </div>
      `;
      welcome.querySelectorAll("[data-quick-prompt]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const text = btn.getAttribute("data-quick-prompt") || "";
          if (promptInput) {
            promptInput.value = text;
            composerForm?.requestSubmit();
          }
        });
      });
      streamContainer.appendChild(welcome);
      return;
    }

    conversation.forEach((msg, index) => {
      if (msg.role === "user") {
        const capsule = document.createElement("div");
        capsule.className = "chat-user-capsule";
        capsule.textContent = msg.content;
        streamContainer.appendChild(capsule);
      } else {
        const aiNode = document.createElement("div");
        aiNode.className = "chat-ai-response";
        aiNode.dataset.assistantIndex = String(index);
        const isLiveTail = index === conversation.length - 1 && isLiveStreamActive;
        populateAssistantNode(aiNode, msg.content, isLiveTail);
        streamContainer.appendChild(aiNode);
      }
    });

    onAfterTurnDomChange?.();
  }

  function updateLastAssistantMessage(markdownText, isStreaming) {
    if (!streamContainer) return;
    const nodes = streamContainer.querySelectorAll(".chat-ai-response");
    const lastNode = nodes[nodes.length - 1];
    if (lastNode && (typeof HTMLElement === "undefined" || lastNode instanceof HTMLElement)) {
      populateAssistantNode(lastNode, markdownText, isStreaming);
    }
  }

  function appendErrorBanner(message) {
    if (!streamContainer) return;
    const banner = document.createElement("div");
    banner.className = "chat-error-banner";
    banner.setAttribute("role", "alert");
    banner.textContent = message;
    streamContainer.appendChild(banner);
    scrollToBottom(true);
  }

  function syncReplaceButtonsState(providedSnapshot = null) {
    if (!streamContainer) return;
    const snapshot = providedSnapshot || getSelectionSnapshot?.();
    const hasSel = Boolean(snapshot?.selection?.lineCount > 0);
    if (lastHasSelection === hasSel) return;
    lastHasSelection = hasSel;
    const buttons = streamContainer.querySelectorAll('button[data-action="replace-selection"]');
    for (const btn of buttons) {
      if (btn instanceof HTMLButtonElement) {
        btn.disabled = false;
        btn.title = hasSel
          ? "Reemplazar las líneas seleccionadas"
          : "Reemplazar línea o bloque correspondiente en el editor";
      }
    }
  }

  const handleLanguageChange = () => {
    if (destroyed) return;
    renderThreadsBar(lastRenderedThreads, lastRenderedActiveThreadId);
    if (streamContainer && streamContainer.querySelector?.(".chat-empty-welcome")) {
      renderConversation([], false);
    }
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("studio:language-change", handleLanguageChange);
  }

  return {
    appendConversationTurnToDom,
    renderConversation,
    renderThreadsBar,
    updateLastAssistantMessage,
    appendErrorBanner,
    scrollToBottom,
    syncReplaceButtonsState,
    setAutoScrollPinned(pinned) {
      autoScrollPinned = Boolean(pinned);
    },
    resetSelectionCache() {
      lastHasSelection = null;
    },
    destroy() {
      destroyed = true;
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("studio:language-change", handleLanguageChange);
      }
      clearTransientTimers();
      threadsBarEl?.remove?.();
      threadsBarEl = null;
      threadSelectEl = null;
      actionsWrapEl = null;
      renameWrapEl = null;
      renameInputEl = null;
      renameConfirmBtn = null;
      renameCancelBtn = null;
      renameThreadBtn = null;
      newThreadBtn = null;
      deleteThreadBtn = null;
      isRenamingThread = false;
      lastRenderedThreads = [];
      lastRenderedActiveThreadId = "";
    }
  };
}
