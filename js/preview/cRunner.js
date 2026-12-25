/**
 * Compilador y ejecutor interactivo de C y C++ para la Vista Previa.
 * Conecta con la API pública de Wandbox (GCC C17 y GCC C++20) con soporte multi-archivo
 * para proyectos universitarios y profesionales con headers (.h/.hpp) y módulos (.c/.cpp).
 */

import {
  C_EXTENSIONS,
  CPP_EXTENSIONS,
  getFileExtension,
  normalizePath,
  escapeHtml,
  ensureOriginPreconnect
} from "./previewUtils.js";
import { hydrateIcons } from "../ui/icons.js";
import { t } from "../i18n/i18n.js";
import {
  WAIT_INPUT_MARKER,
  sanitizeLoopOutput,
  extractNewOutputDelta,
  trimInitialMenuOutput,
  trimPrematureMenuRepeat,
  createTerminalHistory,
  injectInteractiveInputGuard,
  parseGccErrors,
  loadCStdinHistory,
  saveCStdinHistoryEntry
} from "./c/cInputGuard.js";
import {
  COMPILER_MODES,
  buildWandboxPayload,
  buildClangWasmPayload,
  compileAndRunWithFallback,
  compileAndRunWandboxWithRetry,
  detectRunnerLanguage,
  terminateWasmWorkerRef,
  compileAndRunClangWorker,
  getWandboxAverageLatencyMs,
  wandboxSessionTelemetry,
  recordWandboxSuccess,
  recordWandboxFailure
} from "./c/cCompilerClient.js";

export {
  WAIT_INPUT_MARKER,
  hasMainFunction,
  sanitizeLoopOutput,
  extractNewOutputDelta,
  trimInitialMenuOutput,
  trimPrematureMenuRepeat,
  createTerminalHistory,
  injectInteractiveInputGuard,
  parseGccErrors,
  getCStdinHistoryKey,
  loadCStdinHistory,
  saveCStdinHistoryEntry
} from "./c/cInputGuard.js";

export {
  COMPILER_MODES,
  buildWandboxPayload,
  buildClangWasmPayload,
  clearWandboxResultCache,
  selectAutoCompilerEngine,
  compileAndRunWithFallback,
  isRetryableWandboxError,
  compileAndRunWandboxWithRetry,
  compileAndRunWandbox
} from "./c/cCompilerClient.js";

const mountedRunnerInstances = new WeakMap();

/**
 * Monta la interfaz interactiva nativa del Runner C/C++ directamente en el DOM del modal
 * evitando el uso de iframes sandboxeados para una conectividad sin trabas con Wandbox y CodeMirror.
 * @param {HTMLElement} containerEl
 * @param {{
 *   activeFile: { path: string, shortName?: string, content: string },
 *   companionFiles?: Array<{ path: string, shortName?: string, content: string }>,
 *   onCompilerResult?: (res: { success: boolean, errors: Array<{ line: number, column: number, severity: string, message: string }> }) => void,
 *   onGoToLine?: (lineNum: number, filePath?: string | null) => void,
 *   onConfirmWasmDownload?: ((info: { reason: string, estimatedSizeMb: number }) => Promise<boolean> | boolean) | null,
 *   onOutputEvent?: ((evt: { type: "meta" | "clear" | "log", level?: string, text?: string, source?: string, filePath?: string }) => void) | null,
 *   fetchFn?: typeof fetch
 * }} options
 * @returns {{ destroy: () => void, run: () => Promise<void> }}
 */
export function mountCRunnerView(containerEl, {
  activeFile,
  companionFiles = [],
  onCompilerResult = () => {},
  onGoToLine = () => {},
  onAskAiFix = null,
  onConfirmWasmDownload = null,
  onOutputEvent = null,
  fetchFn = (typeof window !== "undefined" ? window.fetch : fetch),
  initialMode = COMPILER_MODES.AUTO,
  wasmFn = null,
  workerFactory = null,
  projectId = ""
}) {
  if (!containerEl) return { destroy: () => {}, run: async () => {} };
  mountedRunnerInstances.get(containerEl)?.destroy();
  containerEl.innerHTML = "";

  const listenerAbort = typeof AbortController !== "undefined" ? new AbortController() : null;
  const listenerOpts = listenerAbort ? { signal: listenerAbort.signal } : undefined;
  let focusTimerId = 0;
  const wasmWorkerRef = { current: null, idleTimerId: null };

  const { isC, isCppFamily, langLabel } = detectRunnerLanguage(activeFile.path, companionFiles);
  const initialPayload = buildWandboxPayload({ activeFile, companionFiles, stdin: "" });
  const companionCount = initialPayload.codes.length;
  const companionLabel = companionCount > 0
    ? `+ ${companionCount} archivo(s) vinculado(s): ${initialPayload.codes.map((c) => c.file).join(", ")}`
    : t("cRunner.singleFile");

  const shell = document.createElement("div");
  shell.className = "c-runner-shell";

  // 1. Cabecera con metadatos y botón de compilación
  const header = document.createElement("div");
  header.className = "c-runner-header";

  const meta = document.createElement("div");
  meta.className = "c-runner-meta";
  const title = document.createElement("span");
  title.className = "c-runner-title";
  title.textContent = activeFile.shortName || activeFile.path;
  const badge = document.createElement("span");
  badge.className = "c-runner-badge";
  badge.textContent = langLabel;
  const companionBadge = document.createElement("span");
  companionBadge.className = "c-runner-companion-badge";
  companionBadge.textContent = companionLabel;
  meta.append(title, badge, companionBadge);

  let selectedMode = Object.values(COMPILER_MODES).includes(initialMode)
    ? initialMode
    : COMPILER_MODES.AUTO;

  const headerActions = document.createElement("div");
  headerActions.className = "c-runner-actions";

  let modeSelect = null;
  if (isCppFamily) {
    modeSelect = document.createElement("select");
    modeSelect.className = "field-control c-compiler-select";
    modeSelect.setAttribute("aria-label", t("cRunner.modeAria"));
    modeSelect.title = t("cRunner.modeTitle");
    const opts = [
      { value: COMPILER_MODES.AUTO, label: t("cRunner.modeAuto") },
      { value: COMPILER_MODES.WANDBOX, label: t("cRunner.modeWandbox") },
      { value: COMPILER_MODES.WASM, label: t("cRunner.modeWasm") }
    ];
    for (const optDef of opts) {
      const opt = document.createElement("option");
      opt.value = optDef.value;
      opt.textContent = optDef.label;
      modeSelect.appendChild(opt);
    }
    modeSelect.value = selectedMode;
    modeSelect.addEventListener("change", () => {
      selectedMode = modeSelect.value;
      if (selectedMode === COMPILER_MODES.WANDBOX && !isCompiling) {
        terminateWasmWorkerRef(wasmWorkerRef);
      }
    }, listenerOpts);
    headerActions.appendChild(modeSelect);
  }

  const btnCompile = document.createElement("button");
  btnCompile.type = "button";
  btnCompile.className = "btn btn-primary btn-sm btn-c-compile";
  btnCompile.innerHTML = `<span data-icon="play"></span><span>${escapeHtml(t("cRunner.compileAndRun"))}</span> <span class="c-key-hint" style="opacity:0.75;font-size:11px;">(Ctrl+Enter)</span>`;

  const btnStop = document.createElement("button");
  btnStop.type = "button";
  btnStop.className = "btn btn-ghost btn-sm btn-c-stop";
  btnStop.title = t("cRunner.stop.title");
  btnStop.textContent = t("cRunner.stop");
  btnStop.hidden = true;

  headerActions.append(btnStop, btnCompile);
  header.append(meta, headerActions);

  // 2. Modo avanzado: Tarjeta stdin colapsable para lote
  const hasInteractiveInput = /\b(scanf|cin|getline|getchar|fgets|gets)\b/.test(activeFile.content || "");
  const stdinDetails = document.createElement("details");
  stdinDetails.className = "c-stdin-details";
  const stdinSummary = document.createElement("summary");
  stdinSummary.className = "c-section-label c-stdin-summary";
  stdinSummary.textContent = t("cRunner.batchStdinSummary");
  stdinDetails.appendChild(stdinSummary);

  const stdinCard = document.createElement("div");
  stdinCard.className = "c-stdin-card";

  const stdinHeader = document.createElement("div");
  stdinHeader.className = "c-stdin-header";
  const stdinLabel = document.createElement("label");
  stdinLabel.className = "c-section-label";
  stdinLabel.textContent = t("cRunner.batchStdinLabel");
  const stdinHelp = document.createElement("span");
  stdinHelp.className = "c-stdin-help";
  stdinHelp.textContent = t("cRunner.batchStdinHelp");
  stdinHeader.append(stdinLabel, stdinHelp);

  const stdinTextarea = document.createElement("textarea");
  stdinTextarea.className = "c-stdin-textarea code-font";
  stdinTextarea.placeholder = hasInteractiveInput
    ? t("cRunner.batchStdinPlaceholderInteractive")
    : t("cRunner.batchStdinPlaceholder");
  stdinTextarea.spellcheck = false;
  stdinTextarea.setAttribute("autocorrect", "off");
  stdinTextarea.setAttribute("autocapitalize", "off");
  stdinTextarea.setAttribute("writingsuggestions", "false");
  if (typeof document !== "undefined" && document.body?.dataset?.hardwareKeyboard === "true") {
    stdinTextarea.setAttribute("inputmode", "none");
  }

  const stdinHistoryWrap = document.createElement("div");
  stdinHistoryWrap.className = "c-stdin-history";
  stdinHistoryWrap.hidden = true;
  stdinHistoryWrap.style.display = "flex";
  stdinHistoryWrap.style.flexDirection = "column";
  stdinHistoryWrap.style.gap = "6px";
  stdinHistoryWrap.style.marginTop = "6px";

  const stdinHistoryLabel = document.createElement("span");
  stdinHistoryLabel.className = "c-stdin-history-label";
  stdinHistoryLabel.textContent = t("cRunner.recentInputs");
  stdinHistoryLabel.style.fontSize = "11px";
  stdinHistoryLabel.style.opacity = "0.8";

  const stdinHistoryChips = document.createElement("div");
  stdinHistoryChips.className = "c-stdin-history-chips";
  stdinHistoryChips.style.display = "flex";
  stdinHistoryChips.style.flexWrap = "wrap";
  stdinHistoryChips.style.gap = "6px";

  stdinHistoryWrap.append(stdinHistoryLabel, stdinHistoryChips);

  let stdinHistoryEntries = loadCStdinHistory(projectId);
  let stdinHistoryController = null;
  const resetStdinHistoryListeners = () => {
    stdinHistoryController?.abort();
    stdinHistoryController = null;
  };
  const renderStdinHistory = () => {
    resetStdinHistoryListeners();
    stdinHistoryChips.innerHTML = "";
    if (!stdinHistoryEntries || stdinHistoryEntries.length === 0) {
      stdinHistoryWrap.hidden = true;
      stdinHistoryWrap.style.display = "none";
      return;
    }
    stdinHistoryWrap.hidden = false;
    stdinHistoryWrap.style.display = "flex";
    stdinHistoryController = typeof AbortController === "function" ? new AbortController() : null;
    const chipOpts = stdinHistoryController ? { signal: stdinHistoryController.signal } : listenerOpts;
    for (const entry of stdinHistoryEntries) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "btn btn-ghost btn-xs c-stdin-history-chip code-font";
      const singleLine = entry.replace(/\r?\n/g, " ↵ ");
      chip.textContent = singleLine.length > 36 ? `${singleLine.slice(0, 35)}…` : singleLine;
      chip.title = entry;
      chip.dataset.stdinValue = entry;
      chip.addEventListener("click", () => {
        stdinTextarea.value = entry;
        if (typeof stdinTextarea.focus === "function") stdinTextarea.focus();
      }, chipOpts);
      stdinHistoryChips.appendChild(chip);
    }
  };
  renderStdinHistory();

  const stdinFooter = document.createElement("div");
  stdinFooter.className = "c-stdin-footer";

  const btnClearStdin = document.createElement("button");
  btnClearStdin.type = "button";
  btnClearStdin.className = "btn btn-ghost btn-sm btn-c-clear-stdin";
  btnClearStdin.textContent = t("diagnostics.clear");

  const btnSendStdin = document.createElement("button");
  btnSendStdin.type = "button";
  btnSendStdin.className = "btn btn-primary btn-sm btn-c-send-stdin";
  btnSendStdin.innerHTML = `<span data-icon="play"></span><span>${escapeHtml(t("cRunner.runBatch"))}</span>`;

  stdinFooter.append(btnClearStdin, btnSendStdin);
  stdinCard.append(stdinHeader, stdinTextarea, stdinHistoryWrap, stdinFooter);
  stdinDetails.appendChild(stdinCard);

  // 3. Tarjeta Terminal Interactiva (Paso a Paso)
  const termCard = document.createElement("div");
  termCard.className = "c-terminal-card";
  const termHeader = document.createElement("div");
  termHeader.className = "c-terminal-header";
  const termTitle = document.createElement("span");
  termTitle.className = "c-section-label";
  termTitle.textContent = t("cRunner.terminalTitle");
  const termStatus = document.createElement("span");
  termStatus.className = "c-term-status is-idle";
  termStatus.textContent = t("cRunner.readyToCompile");
  termHeader.append(termTitle, termStatus);

  const termBody = document.createElement("div");
  termBody.className = "c-terminal-body code-font";
  termBody.textContent = t("cRunner.startingWandbox");

  let errLinesController = null;
  const resetErrLineListeners = () => {
    errLinesController?.abort();
    errLinesController = null;
  };

  // 4. Barra de Entrada Interactiva (Paso a Paso)
  const termInputBar = document.createElement("div");
  termInputBar.className = "c-terminal-input-bar";

  const termPrompt = document.createElement("span");
  termPrompt.className = "c-terminal-prompt-sym";
  termPrompt.textContent = ">";

  const termInput = document.createElement("input");
  termInput.type = "text";
  termInput.className = "c-terminal-input code-font";
  termInput.placeholder = hasInteractiveInput
    ? t("cRunner.termPlaceholderInteractive")
    : t("cRunner.termPlaceholder");
  termInput.autocomplete = "off";
  termInput.spellcheck = false;
  termInput.setAttribute("autocorrect", "off");
  termInput.setAttribute("autocapitalize", "off");
  termInput.setAttribute("writingsuggestions", "false");
  if (typeof document !== "undefined" && document.body?.dataset?.hardwareKeyboard === "true") {
    termInput.setAttribute("inputmode", "none");
  }

  const btnSendStep = document.createElement("button");
  btnSendStep.type = "button";
  btnSendStep.className = "btn btn-primary btn-sm btn-c-send-step";
  btnSendStep.innerHTML = `<span data-icon="play"></span><span>${escapeHtml(t("cRunner.send"))}</span>`;

  const btnReset = document.createElement("button");
  btnReset.type = "button";
  btnReset.className = "btn btn-ghost btn-sm btn-c-reset-step";
  btnReset.title = t("cRunner.reset.title");
  btnReset.textContent = t("cRunner.reset");

  termInputBar.append(termPrompt, termInput, btnSendStep, btnReset);
  termCard.append(termHeader, termBody, termInputBar);

  shell.append(header, termCard, stdinDetails);
  containerEl.appendChild(shell);
  hydrateIcons(shell);

  const MAX_SESSION_INPUTS = 200;
  const MAX_TERM_BODY_NODES = 300;
  const terminalHistory = createTerminalHistory();
  let sessionInputs = [];
  let lastRawStdout = "";
  let initialMenuSnapshot = "";
  let isCompiling = false;
  let isDestroyed = false;
  let activeRequestController = null;

  function emitOutput(payload) {
    if (typeof onOutputEvent !== "function" || !payload) return;
    try {
      onOutputEvent({
        source: langLabel,
        filePath: activeFile?.path || "",
        ...payload
      });
    } catch {
      /* callback externo opcional */
    }
  }

  function appendTermNode(node) {
    termBody.appendChild(node);
    while (termBody.children.length > MAX_TERM_BODY_NODES && termBody.firstChild) {
      termBody.removeChild(termBody.firstChild);
    }
  }

  async function executeStep(userInput = null, { forceFresh = false } = {}) {
    if (isDestroyed || isCompiling) return;

    let pushedInput = false;
    if (userInput !== null) {
      if (sessionInputs.length >= MAX_SESSION_INPUTS) {
        const limitDiv = document.createElement("div");
        limitDiv.className = "c-term-stderr";
        limitDiv.textContent = `Se alcanzó el límite de ${MAX_SESSION_INPUTS} entradas interactivas consecutivas. Tocá 'Reiniciar' para comenzar una sesión nueva.`;
        appendTermNode(limitDiv);
        termBody.scrollTop = termBody.scrollHeight;
        emitOutput({ type: "log", level: "error", text: limitDiv.textContent });
        return;
      }
      sessionInputs.push(String(userInput));
      pushedInput = true;
    } else if (sessionInputs.length === 0) {
      emitOutput({ type: "clear" });
      emitOutput({
        type: "meta",
        text: `${langLabel} · ${activeFile.path || activeFile.shortName || ""}`
      });
    }

    isCompiling = true;
    stoppedByUser = false;
    activeRequestController = typeof AbortController !== "undefined" ? new AbortController() : null;
    btnCompile.disabled = true;
    btnStop.hidden = false;
    btnStop.disabled = false;
    btnSendStdin.disabled = true;
    btnSendStep.disabled = true;
    termInput.disabled = true;
    termStatus.className = "c-term-status is-running";
    termStatus.textContent = sessionInputs.length === 0 ? "Compilando en Wandbox..." : "Ejecutando paso...";

    const batchValue = (stdinTextarea.value || "").trim();
    let effectiveStdin = "";
    if (sessionInputs.length > 0) {
      effectiveStdin = sessionInputs.join("\n") + "\n";
    } else if (batchValue) {
      effectiveStdin = batchValue + "\n";
      stdinHistoryEntries = saveCStdinHistoryEntry(projectId, batchValue);
      renderStdinHistory();
    }

    const payload = buildWandboxPayload({
      activeFile,
      companionFiles,
      stdin: effectiveStdin
    });

    if (isCppFamily && !batchValue) {
      payload.code = injectInteractiveInputGuard(
        payload.code,
        activeFile.shortName || activeFile.path,
        isC
      );
      if (Array.isArray(payload.codes)) {
        for (const comp of payload.codes) {
          if (!comp || typeof comp.code !== "string") continue;
          const compExt = getFileExtension(comp.file || "");
          if (C_EXTENSIONS.has(compExt) && compExt === "c") {
            comp.code = injectInteractiveInputGuard(comp.code, comp.file, true);
          } else if (CPP_EXTENSIONS.has(compExt) && (compExt === "cpp" || compExt === "cxx" || compExt === "cc")) {
            comp.code = injectInteractiveInputGuard(comp.code, comp.file, false);
          }
        }
      }
    }

    let cachedWasmPayload = null;
    const getLazyWasmPayload = () => {
      if (!isCppFamily) return null;
      if (!cachedWasmPayload) {
        cachedWasmPayload = buildClangWasmPayload({
          activeFile,
          companionFiles,
          stdin: effectiveStdin
        });
        cachedWasmPayload.files[cachedWasmPayload.mainFileName] = String(payload.code || "");
        if (!batchValue && cachedWasmPayload.files && typeof cachedWasmPayload.files === "object") {
          for (const [fname, fsrc] of Object.entries(cachedWasmPayload.files)) {
            if (fname === cachedWasmPayload.mainFileName || typeof fsrc !== "string") continue;
            const fext = getFileExtension(fname);
            if (fext === "c") {
              cachedWasmPayload.files[fname] = injectInteractiveInputGuard(fsrc, fname, true);
            } else if (fext === "cpp" || fext === "cxx" || fext === "cc") {
              cachedWasmPayload.files[fname] = injectInteractiveInputGuard(fsrc, fname, false);
            }
          }
        }
      }
      return cachedWasmPayload;
    };

    let wasmDownloadProgressTimer = null;
    const stopWasmDownloadProgress = () => {
      if (wasmDownloadProgressTimer) {
        clearInterval(wasmDownloadProgressTimer);
        wasmDownloadProgressTimer = null;
      }
    };

    const runWasm = (wp) => {
      const resolvedPayload = wp || getLazyWasmPayload();
      if (wasmFn) {
        return wasmFn(resolvedPayload);
      }
      const downloadStartedAt = Date.now();
      return compileAndRunClangWorker(resolvedPayload, {
        timeoutMs: 180000,
        signal: activeRequestController?.signal || null,
        workerFactory,
        workerRef: wasmWorkerRef,
        onPhase: (phase) => {
          if (isDestroyed) {
            stopWasmDownloadProgress();
            return;
          }
          if (phase === "loading-toolchain") {
            termStatus.textContent = "Descargando Clang WASM (~100 MB, 1ra vez, 0s / 180s)...";
            stopWasmDownloadProgress();
            wasmDownloadProgressTimer = setInterval(() => {
              if (isDestroyed) {
                stopWasmDownloadProgress();
                return;
              }
              const elapsedSec = Math.min(180, Math.round((Date.now() - downloadStartedAt) / 1000));
              termStatus.textContent = `Descargando Clang WASM (~100 MB, 1ra vez, ${elapsedSec}s / 180s)...`;
            }, 1000);
            if (typeof wasmDownloadProgressTimer?.unref === "function") wasmDownloadProgressTimer.unref();
          } else {
            stopWasmDownloadProgress();
            if (phase === "compiling") {
              termStatus.textContent = "Compilando offline en Clang WASM...";
            } else if (phase === "running-cached") {
              termStatus.textContent = "Ejecutando binario WASM en caché local...";
            } else if (phase === "running") {
              termStatus.textContent = "Ejecutando binario WebAssembly...";
            }
          }
        }
      }).finally(() => {
        stopWasmDownloadProgress();
      });
    };

    ensureOriginPreconnect("https://wandbox.org");
    if (isCppFamily) {
      ensureOriginPreconnect("https://cdn.jsdelivr.net");
    }
    const defaultFetch = typeof window !== "undefined" ? window.fetch : fetch;
    const allowRemoteCache = !forceFresh && fetchFn === defaultFetch;
    const t0 = performance.now();
    try {
      const res = await compileAndRunWithFallback({
        mode: selectedMode,
        isCppFamily,
        wasmWarm: Boolean(wasmWorkerRef.current),
        wandboxAvgMs: getWandboxAverageLatencyMs(),
        wandboxRecentFailureAt: wandboxSessionTelemetry.lastFailureAt,
        wandboxPayload: payload,
        wasmPayload: null,
        wandboxFn: async (wp) => {
          const wStart = performance.now();
          try {
            const wRes = await compileAndRunWandboxWithRetry(wp, {
              fetchFn,
              timeoutMs: 25000,
              signal: activeRequestController?.signal || null,
              maxRetries: 2,
              baseDelayMs: 450,
              useCache: allowRemoteCache,
              forceFresh,
              onRetry: ({ attempt, maxAttempts, compiler: nextComp }) => {
                if (isDestroyed) return;
                const altTag = nextComp && nextComp !== wp.compiler ? ` (${nextComp})` : "";
                termStatus.textContent = `Reintentando compilador remoto (${attempt}/${maxAttempts})${altTag}…`;
              }
            });
            if (!wRes?.cachedRemote) {
              recordWandboxSuccess(performance.now() - wStart);
            }
            return wRes;
          } catch (wErr) {
            if (wErr?.name !== "AbortError") {
              recordWandboxFailure();
            }
            throw wErr;
          }
        },
        wasmFn: runWasm,
        onConfirmWasmDownload,
        signal: activeRequestController?.signal || null,
        onStatus: (msg) => {
          if (!isDestroyed) termStatus.textContent = msg;
        }
      });
      if (isDestroyed) return;
      const ms = Math.round(performance.now() - t0);
      const engineTag = res.engine === "wasm-clang"
        ? (res.cachedBinary ? " • Clang WASM (caché local)" : " • Clang WASM offline")
        : (res.cachedRemote ? " • caché reciente" : "");
      const rawStdoutWithMarker = String(res.stdout || "");
      const waitingForInput = rawStdoutWithMarker.includes(WAIT_INPUT_MARKER);
      const cleanResStdout = waitingForInput
        ? rawStdoutWithMarker.split(WAIT_INPUT_MARKER).join("")
        : rawStdoutWithMarker;

      const compilerErrors = parseGccErrors(`${res.compilerErr}\n${res.compilerOut}`);
      const blockingErrors = compilerErrors.filter((e) => e.severity !== "warning");

      if (blockingErrors.length > 0 || !res.success) {
        const hasCompilerOutput = Boolean((res.compilerErr || res.compilerOut || "").trim());
        const isRuntimeExitFailure =
          !hasCompilerOutput &&
          blockingErrors.length === 0 &&
          Number.isFinite(res.status) &&
          res.status !== 0;
        const fallbackErrMsg = isRuntimeExitFailure
          ? `El programa finalizó en tiempo de ejecución con código de salida ${res.status}.`
          : "Error de compilación desconocido";
        termStatus.className = "c-term-status is-err";
        termStatus.textContent = isRuntimeExitFailure
          ? `Ejecución finalizada con error (código ${res.status}) — ${ms} ms${engineTag}`
          : `Falló compilación / ejecución (código ${res.status}) — ${ms} ms${engineTag}`;
        termBody.innerHTML = "";
        resetErrLineListeners();
        const compBlock = document.createElement("div");
        compBlock.className = "c-term-comp-err";

        const rawErrText = (res.compilerErr || res.compilerOut || res.stderr || "").trim();

        if (compilerErrors.length > 0) {
          errLinesController = typeof AbortController === "function" ? new AbortController() : null;
          const errLineOpts = errLinesController ? { signal: errLinesController.signal } : listenerOpts;
          const banner = document.createElement("div");
          banner.className = "c-term-err-banner";
          banner.textContent = `⚠ Se detectaron ${compilerErrors.length} fallo(s) de compilación. Hacé clic en cualquier línea señalada para saltar al editor:`;
          compBlock.appendChild(banner);

          const resolveCompiledErrorFilePath = (errFile) => {
            const cleanErrFile = String(errFile || "").trim();
            const activePath = activeFile?.path || "";
            if (!cleanErrFile) return activePath;
            if (/^prog\.(?:c|cc|cpp|cxx|rs|go|java|cs|ts)$/i.test(cleanErrFile)) {
              const activeBase = normalizePath(activePath).split("/").pop() || "";
              const matchesCompanion = Array.isArray(companionFiles) && companionFiles.some(
                (c) => (normalizePath(c?.path || "").split("/").pop() || "").toLowerCase() === cleanErrFile.toLowerCase()
              );
              if (activeBase.toLowerCase() !== cleanErrFile.toLowerCase() && !matchesCompanion) {
                return activePath || cleanErrFile;
              }
            }
            return cleanErrFile;
          };

          const errLines = rawErrText ? rawErrText.split("\n") : [];
          for (const lineText of errLines) {
            const trimmed = lineText.trim();
            const matched = compilerErrors.find((e) => {
              if (!e || !(e.line > 0)) return false;
              const hasLoc = trimmed.includes(`:${e.line}:`) || trimmed.includes(`(${e.line},`);
              if (!hasLoc) return false;
              return (
                /(error|warning|fatal error)(?:\s*\[[^\]]+\]|\s+[A-Z]{1,6}\d{1,6})?:/i.test(trimmed) ||
                /^\s*-->/.test(trimmed) ||
                /-\s*(error|warning)\s+[A-Z]{1,6}\d{1,6}:/i.test(trimmed) ||
                Boolean(e.raw && trimmed === e.raw)
              );
            });
            if (matched) {
              const targetLine = matched.line;
              const errLineEl = document.createElement("div");
              errLineEl.className = "c-term-err-line";
              errLineEl.setAttribute("role", "button");
              errLineEl.setAttribute("tabindex", "0");
              errLineEl.dataset.line = String(targetLine);
              errLineEl.title = `Saltar a línea ${targetLine} en el editor`;
              errLineEl.textContent = lineText;
              const resolvedFile = matched.file ? resolveCompiledErrorFilePath(matched.file) : null;
              errLineEl.addEventListener("click", (evt) => {
                evt?.stopPropagation?.();
                onGoToLine(targetLine, resolvedFile);
              }, errLineOpts);
              errLineEl.addEventListener("keydown", (evt) => {
                if (evt.key === "Enter" || evt.key === " ") {
                  evt.preventDefault();
                  evt.stopPropagation();
                  onGoToLine(targetLine, resolvedFile);
                }
              }, errLineOpts);
              if (typeof onAskAiFix === "function") {
                const errRow = document.createElement("div");
                errRow.className = "c-term-err-row";
                errRow.style.display = "flex";
                errRow.style.alignItems = "center";
                errRow.style.gap = "6px";
                errLineEl.style.flex = "1 1 auto";
                errLineEl.style.minWidth = "0";

                const aiBtn = document.createElement("button");
                aiBtn.type = "button";
                aiBtn.className = "btn btn-ghost btn-xs c-err-ai-btn";
                aiBtn.textContent = "IA";
                aiBtn.title = "Explicar y corregir este error con IA";
                aiBtn.setAttribute("aria-label", `Corregir error en línea ${targetLine} con IA`);
                aiBtn.dataset.line = String(targetLine);
                aiBtn.addEventListener("click", (evt) => {
                  evt?.preventDefault?.();
                  evt?.stopPropagation?.();
                  onAskAiFix({
                    filePath: resolveCompiledErrorFilePath(matched.file),
                    line: targetLine,
                    column: matched.column || 1,
                    message: matched.message || trimmed
                  });
                }, errLineOpts);

                errRow.append(errLineEl, aiBtn);
                compBlock.appendChild(errRow);
              } else {
                compBlock.appendChild(errLineEl);
              }
            } else {
              const normalLine = document.createElement("div");
              normalLine.className = "c-term-err-raw-line";
              normalLine.textContent = lineText;
              compBlock.appendChild(normalLine);
            }
          }
        } else {
          compBlock.textContent = rawErrText || fallbackErrMsg;
        }

        if (cleanResStdout.trim()) {
          const sanitizedOut = sanitizeLoopOutput(cleanResStdout);
          const outDiv = document.createElement("div");
          outDiv.className = "c-term-stdout";
          outDiv.textContent = sanitizedOut;
          termBody.appendChild(outDiv);
          emitOutput({ type: "log", level: "log", text: sanitizedOut });
        }
        termBody.appendChild(compBlock);
        emitOutput({ type: "meta", text: `${langLabel} · ${termStatus.textContent}` });
        emitOutput({
          type: "log",
          level: "error",
          text: rawErrText || fallbackErrMsg
        });
        onCompilerResult({ success: false, errors: compilerErrors });
        return;
      }

      onCompilerResult({ success: true, errors: [] });

      // PASO 0: Primer arranque
      if (sessionInputs.length === 0) {
        termBody.innerHTML = "";
        resetErrLineListeners();
        lastRawStdout = cleanResStdout;
        const cleanStdout = trimInitialMenuOutput(sanitizeLoopOutput(lastRawStdout));
        initialMenuSnapshot = cleanStdout;

        if (cleanStdout) {
          const outDiv = document.createElement("div");
          outDiv.className = "c-term-stdout";
          outDiv.textContent = cleanStdout;
          termBody.appendChild(outDiv);
          emitOutput({ type: "log", level: "log", text: cleanStdout });
        } else if (waitingForInput) {
          const waitDiv = document.createElement("div");
          waitDiv.className = "c-term-hint";
          waitDiv.textContent = "(El programa espera que ingreses un valor abajo...)";
          termBody.appendChild(waitDiv);
          emitOutput({ type: "log", level: "info", text: waitDiv.textContent });
        } else {
          const emptyDiv = document.createElement("div");
          emptyDiv.className = "c-term-hint";
          emptyDiv.textContent = "(El programa terminó sin producir salida en stdout ni stderr).";
          termBody.appendChild(emptyDiv);
          if (!res.stderr) {
            emitOutput({ type: "log", level: "info", text: emptyDiv.textContent });
          }
        }

        if (res.stderr) {
          const errDiv = document.createElement("div");
          errDiv.className = "c-term-stderr";
          errDiv.textContent = res.stderr;
          termBody.appendChild(errDiv);
          emitOutput({ type: "log", level: "error", text: res.stderr });
        }
      } else {
        // PASO N: Interacción del usuario
        const userLine = document.createElement("div");
        userLine.className = "c-term-user-line";
        userLine.innerHTML = `<span class="c-term-user-prompt">&gt;</span> <span class="c-term-user-text">${escapeHtml(userInput)}</span>`;
        appendTermNode(userLine);
        emitOutput({ type: "log", level: "info", text: `> ${userInput}` });

        const fullStdout = cleanResStdout;
        const newChunk = extractNewOutputDelta(lastRawStdout, fullStdout);
        lastRawStdout = fullStdout;

        // Truncar reaparición prematura del menú si el programa llegó a un scanf que aún no tiene datos
        const trimmedChunk = trimPrematureMenuRepeat(newChunk, initialMenuSnapshot);
        const cleanNewChunk = sanitizeLoopOutput(trimmedChunk);

        if (cleanNewChunk) {
          const outDiv = document.createElement("div");
          outDiv.className = "c-term-stdout";
          outDiv.textContent = cleanNewChunk;
          appendTermNode(outDiv);
          emitOutput({ type: "log", level: "log", text: cleanNewChunk });
        }

        if (res.stderr) {
          const errDiv = document.createElement("div");
          errDiv.className = "c-term-stderr";
          errDiv.textContent = res.stderr;
          appendTermNode(errDiv);
          emitOutput({ type: "log", level: "error", text: res.stderr });
        }
      }

      termBody.scrollTop = termBody.scrollHeight;

      const scheduleFocus = () => {
        if (focusTimerId) clearTimeout(focusTimerId);
        focusTimerId = setTimeout(() => {
          focusTimerId = 0;
          if (!isDestroyed) termInput.focus();
        }, 60);
      };

      if (waitingForInput) {
        termStatus.className = "c-term-status is-running";
        termStatus.textContent = sessionInputs.length === 0
          ? `Esperando dato en consola (${ms} ms${engineTag})`
          : `Paso ${sessionInputs.length} — Esperando dato (${ms} ms${engineTag})`;
        termInput.placeholder = "Escribí el dato solicitado y presioná Enter...";
        scheduleFocus();
      } else if (res.status === 0 && !hasInteractiveInput) {
        termStatus.className = "c-term-status is-ok";
        termStatus.textContent = `Código de salida: 0 (Éxito) — ${ms} ms${engineTag}`;
        termInput.placeholder = "Programa finalizado. Tocá 'Reiniciar' para volver a ejecutar.";
      } else {
        termStatus.className = "c-term-status is-ok";
        termStatus.textContent = `Paso ${sessionInputs.length} — Finalizado (${ms} ms${engineTag})`;
        termInput.placeholder = "Programa finalizado. Tocá 'Reiniciar' para volver a ejecutar.";
        scheduleFocus();
      }
      emitOutput({ type: "meta", text: `${langLabel} · ${termStatus.textContent}` });
      if (res.usedFallback && sessionInputs.length === 0) {
        const fallbackNote = document.createElement("div");
        fallbackNote.className = "c-term-hint";
        fallbackNote.textContent = res.engine === "wasm-clang"
          ? `ℹ Compilado localmente con Clang WASM (${res.fallbackReason || "modo offline"}).`
          : `ℹ Compilado en Wandbox (${res.fallbackReason || "respaldo automático"}).`;
        if (typeof termBody.prepend === "function") {
          termBody.prepend(fallbackNote);
        } else {
          termBody.appendChild(fallbackNote);
        }
      }
    } catch (err) {
      if (pushedInput && sessionInputs.length > 0) {
        sessionInputs.pop();
      }
      if (isDestroyed) return;
      if (pendingResetAfterAbort && err?.name === "AbortError") {
        return;
      }
      if (stoppedByUser && err?.name === "AbortError") {
        termStatus.className = "c-term-status is-idle";
        termStatus.textContent = "Detenido por el usuario";
        const stopDiv = document.createElement("div");
        stopDiv.className = "c-term-hint";
        stopDiv.textContent = "Ejecución detenida manualmente.";
        appendTermNode(stopDiv);
        emitOutput({ type: "meta", text: `${langLabel} · Detenido por el usuario` });
        emitOutput({ type: "log", level: "info", text: stopDiv.textContent });
        return;
      }
      termStatus.className = "c-term-status is-err";
      termStatus.textContent = "Error de red / API";
      const errDiv = document.createElement("div");
      errDiv.className = "c-term-stderr";
      errDiv.textContent = `Error al conectar con la API de compilación: ${err.message}`;
      termBody.appendChild(errDiv);
      emitOutput({ type: "meta", text: `${langLabel} · Error de red / API` });
      emitOutput({ type: "log", level: "error", text: errDiv.textContent });
      onCompilerResult({ success: false, errors: [] });
    } finally {
      activeRequestController = null;
      isCompiling = false;
      btnCompile.disabled = false;
      btnStop.hidden = true;
      btnStop.disabled = true;
      btnSendStdin.disabled = false;
      btnSendStep.disabled = false;
      termInput.disabled = false;
      if (pendingResetAfterAbort && !isDestroyed) {
        pendingResetAfterAbort = false;
        triggerFreshRun(true);
      }
    }
  }

  let pendingResetAfterAbort = false;
  let stoppedByUser = false;

  btnStop.addEventListener("click", () => {
    if (!isCompiling) return;
    stoppedByUser = true;
    pendingResetAfterAbort = false;
    btnStop.disabled = true;
    try { activeRequestController?.abort(); } catch (_) {}
    terminateWasmWorkerRef(wasmWorkerRef);
  }, listenerOpts);

  function triggerFreshRun(resetTerminal = false) {
    if (isCompiling) {
      if (resetTerminal) {
        pendingResetAfterAbort = true;
        try { activeRequestController?.abort(); } catch (_) {}
      }
      return false;
    }
    sessionInputs = [];
    lastRawStdout = "";
    initialMenuSnapshot = "";
    if (resetTerminal) {
      terminalHistory.clear();
      termInput.value = "";
      resetErrLineListeners();
      termBody.innerHTML = '<span class="c-term-hint">Reiniciando consola...</span>';
    }
    executeStep(null, { forceFresh: true });
    return true;
  }

  btnCompile.addEventListener("click", () => {
    triggerFreshRun(false);
  }, listenerOpts);

  btnSendStdin.addEventListener("click", () => {
    triggerFreshRun(false);
  }, listenerOpts);

  btnReset.addEventListener("click", () => {
    triggerFreshRun(true);
  }, listenerOpts);

  function handleSendInteractiveInput() {
    if (isCompiling) return;
    const text = String(termInput.value ?? "");
    if (text.trim() !== "") {
      terminalHistory.push(text);
    }
    termInput.value = "";
    executeStep(text);
  }

  btnSendStep.addEventListener("click", handleSendInteractiveInput, listenerOpts);

  termInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSendInteractiveInput();
    } else if (e.key === "ArrowUp") {
      if (terminalHistory.getEntries().length > 0) {
        e.preventDefault();
        termInput.value = terminalHistory.navigateUp(termInput.value);
        try {
          const pos = termInput.value.length;
          termInput.setSelectionRange(pos, pos);
        } catch (_) {}
      }
    } else if (e.key === "ArrowDown") {
      if (terminalHistory.getIndex() !== -1) {
        e.preventDefault();
        termInput.value = terminalHistory.navigateDown();
        try {
          const pos = termInput.value.length;
          termInput.setSelectionRange(pos, pos);
        } catch (_) {}
      }
    }
  }, listenerOpts);

  btnClearStdin.addEventListener("click", () => {
    stdinTextarea.value = "";
    stdinTextarea.focus();
  }, listenerOpts);

  stdinTextarea.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      triggerFreshRun(false);
    }
  }, listenerOpts);

  function handleKeydown(e) {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      triggerFreshRun(false);
    }
  }
  containerEl.addEventListener("keydown", handleKeydown, listenerOpts);

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden && !isCompiling) {
        terminateWasmWorkerRef(wasmWorkerRef);
      }
    }, listenerOpts);
  }

  const handlePageHide = () => {
    try { activeRequestController?.abort(); } catch (_) {}
    terminateWasmWorkerRef(wasmWorkerRef);
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", handlePageHide, listenerOpts);
  }

  // Ejecución inicial automática al montar
  executeStep(null);

  const instance = {
    destroy() {
      isDestroyed = true;
      pendingResetAfterAbort = false;
      resetErrLineListeners();
      resetStdinHistoryListeners();
      if (focusTimerId) {
        clearTimeout(focusTimerId);
        focusTimerId = 0;
      }
      try { activeRequestController?.abort(); } catch (_) {}
      terminateWasmWorkerRef(wasmWorkerRef);
      try { listenerAbort?.abort(); } catch (_) {}
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("pagehide", handlePageHide);
      }
      if (!listenerAbort) {
        containerEl.removeEventListener("keydown", handleKeydown);
      }
      if (mountedRunnerInstances.get(containerEl) === instance) {
        mountedRunnerInstances.delete(containerEl);
      }
      containerEl.innerHTML = "";
    },
    run: () => {
      if (isDestroyed) return;
      return executeStep(null);
    }
  };
  mountedRunnerInstances.set(containerEl, instance);
  return instance;
}
