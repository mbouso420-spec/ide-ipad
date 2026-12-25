import { inferFileMeta } from "../storage/workspaceDb.js";
import { readStoredBool, readStoredValue, saveStoredValue } from "../utils/storage.js";
import { createMinimapController, isDocumentThemeLight } from "./minimap.js";
import { computeSmartReplacement } from "./smartReplace.js";
import {
  ASSET_IMAGE_EXTENSIONS,
  computeRelativeAssetPath,
  extractAssetPathContext,
  extractWordBeforeCursor,
  extractDocumentIdentifiers,
  getLanguageCompletions,
  getEditorCompletions,
  createAutocompleteBarController
} from "./autocompleteCatalog.js";
import { getIndentSize, getPathExtension } from "./languageConfig.js";
import { createErrorMarkersController } from "./errorMarkersController.js";

const LIVE_LINT_DEBOUNCE_MS = 500;
const MAX_LIVE_LINT_CHARS = 350000;
const LOCAL_LIVE_LINT_EXTENSIONS = new Set([
  "js", "mjs", "cjs", "jsx", "ts", "tsx", "mts", "cts",
  "json", "html", "htm", "css",
  "c", "h", "cpp", "cxx", "cc", "hpp", "hxx", "hh",
  "rs", "go", "java", "cs",
  "py", "pyw", "sql", "md", "markdown"
]);
let lazyLiveLinterPromise = null;

function isLiveLintablePath(filePath) {
  return LOCAL_LIVE_LINT_EXTENSIONS.has(getPathExtension(filePath));
}

function loadLiveLinter() {
  if (!lazyLiveLinterPromise) {
    lazyLiveLinterPromise = import("./liveLinter.js").catch((err) => {
      lazyLiveLinterPromise = null;
      throw err;
    });
  }
  return lazyLiveLinterPromise;
}

export { scoreLineSimilarity, computeSmartReplacement } from "./smartReplace.js";
export {
  computeRelativeAssetPath,
  extractAssetPathContext,
  extractWordBeforeCursor,
  scoreCompletionMatch,
  getLanguageCompletions,
  getEditorCompletions
} from "./autocompleteCatalog.js";

const MAX_IDENT_SLICE_CHARS = 120000;

const CM_LANG_IMPORTERS = {
  cpp: () => import("@codemirror/lang-cpp").then((m) => m?.cpp ?? null),
  rust: () => import("https://esm.sh/@codemirror/lang-rust@6.0.1?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@lezer/common@1.2.1,@lezer/highlight@1.2.0").then((m) => m?.rust ?? null),
  go: () => import("https://esm.sh/@codemirror/lang-go@6.0.1?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@lezer/common@1.2.1,@lezer/highlight@1.2.0").then((m) => m?.go ?? null),
  java: () => import("https://esm.sh/@codemirror/lang-java@6.0.1?deps=@codemirror/state@6.4.1,@codemirror/view@6.26.3,@codemirror/language@6.10.1,@lezer/common@1.2.1,@lezer/highlight@1.2.0").then((m) => m?.java ?? null),
  html: () => import("@codemirror/lang-html").then((m) => m?.html ?? null),
  css: () => import("@codemirror/lang-css").then((m) => m?.css ?? null),
  javascript: () => import("@codemirror/lang-javascript").then((m) => m?.javascript ?? null),
  python: () => import("@codemirror/lang-python").then((m) => m?.python ?? null),
  markdown: () => import("@codemirror/lang-markdown").then((m) => m?.markdown ?? null),
  json: () => import("@codemirror/lang-json").then((m) => m?.json ?? null),
  sql: () => import("@codemirror/lang-sql").then((m) => m?.sql ?? null)
};
const C_FAMILY_FALLBACK_KEYS = new Set(["rust", "go", "java"]);
const loadedLangFactories = new Map();
const pendingLangFactories = new Map();

function resolveEditorLang(fileId, explicitLang = "") {
  const baseLang = explicitLang || inferFileMeta(fileId).lang || "js";
  if (baseLang === "js" && fileId) {
    const ext = getPathExtension(fileId);
    if (ext === "tsx") return "tsx";
    if (ext === "jsx") return "jsx";
  }
  return baseLang;
}

function resolveLangKeyForFile(lang) {
  switch (lang) {
    case "python":
      return "python";
    case "markdown":
      return "markdown";
    case "text":
      return null;
    case "json":
      return "json";
    case "rust":
      return "rust";
    case "go":
      return "go";
    case "java":
      return "java";
    case "csharp":
    case "cpp":
    case "c":
      return "cpp";
    case "html":
      return "html";
    case "css":
      return "css";
    case "sql":
      return "sql";
    case "ts":
    case "tsx":
    case "jsx":
    case "js":
    default:
      return "javascript";
  }
}

function buildLoadedLangExtension(lang) {
  const key = resolveLangKeyForFile(lang);
  if (!key) return [];
  const factory = loadedLangFactories.get(key);
  if (typeof factory === "function") {
    if (lang === "tsx") {
      return factory({ typescript: true, jsx: true });
    }
    if (lang === "ts") {
      return factory({ typescript: true, jsx: false });
    }
    if (lang === "jsx") {
      return factory({ jsx: true });
    }
    return factory();
  }
  if (C_FAMILY_FALLBACK_KEYS.has(key)) {
    const cppFactory = loadedLangFactories.get("cpp");
    if (typeof cppFactory === "function") return cppFactory();
  }
  if (key === "json") {
    const jsFactory = loadedLangFactories.get("javascript");
    if (typeof jsFactory === "function") return jsFactory();
  }
  return [];
}

function ensureLangFactoryLoaded(lang) {
  const key = resolveLangKeyForFile(lang);
  if (!key || loadedLangFactories.has(key)) {
    return Promise.resolve(loadedLangFactories.get(key) ?? null);
  }
  if (pendingLangFactories.has(key)) {
    return pendingLangFactories.get(key);
  }
  const importer = CM_LANG_IMPORTERS[key];
  if (!importer) return Promise.resolve(null);
  const promise = importer()
    .then((factory) => {
      pendingLangFactories.delete(key);
      if (typeof factory === "function") {
        loadedLangFactories.set(key, factory);
        return factory;
      }
      return null;
    })
    .catch(() => {
      pendingLangFactories.delete(key);
      if (C_FAMILY_FALLBACK_KEYS.has(key)) {
        return ensureLangFactoryLoaded("cpp");
      }
      return null;
    });
  pendingLangFactories.set(key, promise);
  return promise;
}

/**
 * Helper compartido para procesar ediciones de documento desde el editor principal y el Split View,
 * actualizando contenido, estado sucio y autoguardado sin duplicar lógica.
 */
export function applyDocumentEdit({
  filePath,
  newContent,
  getFilesOnly,
  isFileDirtyForProject,
  renderTabs,
  onDirtyChange,
  getActiveProject,
  scheduleAutosave,
  onAfterEdit
}) {
  const target = getFilesOnly?.().find((f) => f.id === filePath);
  if (!target) return false;
  const wasDirty = Boolean(isFileDirtyForProject?.(target));
  target.content = newContent;
  const nowDirty = Boolean(isFileDirtyForProject?.(target));
  if (wasDirty !== nowDirty) {
    if (typeof onDirtyChange === "function") {
      onDirtyChange(target, nowDirty);
    } else {
      renderTabs?.();
    }
  }
  const activeProject = getActiveProject?.();
  if (activeProject) {
    scheduleAutosave?.(activeProject.id, filePath, newContent);
  }
  onAfterEdit?.(filePath, newContent, target);
  return true;
}
const PREF_KEYS = {
  wordWrap: "ide.editor.wordWrap",
  fontSize: "ide.editor.fontSize",
  hardwareKeyboard: "ide.editor.hardwareKeyboard"
};

const MIN_FONT_SIZE = 12;
const MAX_FONT_SIZE = 22;
const DEFAULT_FONT_SIZE = 14;

/**
 * Construye los atributos DOM de la superficie editable para desactivar corrección automática,
 * capitalización, sugerencias de iPadOS y suprimir el teclado virtual en pantalla cuando se usa teclado físico.
 * @param {boolean} hardwareKeyboard
 * @returns {Record<string, string>}
 */
export function buildContentAttributes(hardwareKeyboard = true) {
  return {
    autocorrect: "off",
    autocapitalize: "off",
    spellcheck: "false",
    autocomplete: "off",
    writingsuggestions: "false",
    enterkeyhint: "enter",
    inputmode: hardwareKeyboard ? "none" : "text"
  };
}

/**
 * Aplica los atributos de teclado físico / táctil a un elemento DOM editable y a los controles auxiliares del IDE.
 * @param {boolean} hardwareKeyboard
 * @param {HTMLElement|null} [targetEl]
 */
function applyHardwareKeyboardAttributes(hardwareKeyboard, targetEl = null, includeGlobal = true) {
  const attrs = buildContentAttributes(hardwareKeyboard);
  if (targetEl && typeof targetEl.setAttribute === "function") {
    for (const [k, v] of Object.entries(attrs)) {
      targetEl.setAttribute(k, v);
    }
  }
  if (includeGlobal && typeof document !== "undefined" && document.body) {
    if (document.body.dataset) {
      document.body.dataset.hardwareKeyboard = String(Boolean(hardwareKeyboard));
    }
    const auxIds = ["chat-prompt-input", "quick-open-input", "global-search-input", "gh-commit-msg"];
    for (const id of auxIds) {
      const el = document.getElementById(id);
      if (el && typeof el.setAttribute === "function") {
        for (const [k, v] of Object.entries(attrs)) {
          el.setAttribute(k, v);
        }
      }
    }
  }
}


/**
 * Envuelve un texto seleccionado entre delimitadores de apertura y cierre
 * calculados a partir de la longitud del texto y la distancia de retroceso del cursor.
 * @param {string} text
 * @param {string} selectedText
 * @param {number} cursorBack
 * @returns {{ text: string, selectFrom: number, selectTo: number }}
 */
export function wrapTextWithDelimiters(text, selectedText, cursorBack) {
  const openDelim = text.slice(0, text.length - cursorBack);
  const closeDelim = text.slice(text.length - cursorBack);
  return {
    text: `${openDelim}${selectedText}${closeDelim}`,
    selectFrom: openDelim.length,
    selectTo: openDelim.length + selectedText.length
  };
}


function resolveProjectPathsList(getProjectFilePaths) {
  if (typeof getProjectFilePaths !== "function") return null;
  try {
    const list = getProjectFilePaths();
    return Array.isArray(list) ? list : null;
  } catch (_) {
    return null;
  }
}

function isImageFileCandidate(file) {
  if (!file) return false;
  const type = String(file.type || "").toLowerCase();
  if (type.startsWith("image/")) return true;
  const name = String(file.name || "").toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return false;
  return ASSET_IMAGE_EXTENSIONS.has(name.slice(dot + 1));
}

function extractImageFilesFromDataTransfer(dataTransfer) {
  if (!dataTransfer) return [];
  const out = [];
  const seen = new Set();
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    for (const file of dataTransfer.files) {
      if (isImageFileCandidate(file) && !seen.has(file)) {
        seen.add(file);
        out.push(file);
      }
    }
  }
  if (out.length === 0 && dataTransfer.items && dataTransfer.items.length > 0) {
    for (const item of dataTransfer.items) {
      if (item?.kind === "file" && typeof item.getAsFile === "function") {
        const file = item.getAsFile();
        if (isImageFileCandidate(file) && !seen.has(file)) {
          seen.add(file);
          out.push(file);
        }
      }
    }
  }
  return out;
}

function formatImageInsertSnippet(savedPath, activeFilePath, lang, fallbackName = "") {
  const rawSaved = String(savedPath || "").trim();
  if (!rawSaved) return "";
  const isAlreadyRelative = rawSaved.startsWith("./") || rawSaved.startsWith("../") || rawSaved.startsWith("/");
  const relPath = isAlreadyRelative
    ? rawSaved
    : (computeRelativeAssetPath(activeFilePath || "", rawSaved) || rawSaved);
  const safePath = relPath.replace(/"/g, "&quot;");
  const baseName = String(fallbackName || rawSaved.split("/").pop() || "imagen")
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/"/g, "&quot;")
    .trim() || "imagen";
  const lowerLang = String(lang || "").toLowerCase();
  if (lowerLang === "html" || lowerLang === "htm") {
    return `<img src="${safePath}" alt="${baseName}">`;
  }
  if (lowerLang === "css") {
    return `url("${safePath}")`;
  }
  if (lowerLang === "markdown" || lowerLang === "md") {
    return `![${baseName}](${relPath})`;
  }
  return `"${safePath}"`;
}

function bindImageDropAndPaste({
  targetEl,
  mountEl,
  listenerOpts,
  onImportDroppedImage,
  getActiveFileId,
  getActiveLang,
  isReady,
  onInsertText
}) {
  if (!targetEl || typeof targetEl.addEventListener !== "function") return;

  const handleImportedImages = async (imgFiles) => {
    const fileId = getActiveFileId();
    if (typeof onImportDroppedImage !== "function" || !fileId || imgFiles.length === 0) return;
    const snippets = [];
    for (const imgFile of imgFiles) {
      try {
        const savedPath = await onImportDroppedImage(imgFile);
        if (!isReady() || !getActiveFileId()) return;
        if (savedPath) {
          const snippet = formatImageInsertSnippet(savedPath, getActiveFileId(), getActiveLang(), imgFile.name);
          if (snippet) snippets.push(snippet);
        }
      } catch (_) {
        /* error ya reportado por onImportDroppedImage */
      }
    }
    if (snippets.length > 0 && isReady()) {
      onInsertText(snippets.join("\n"));
    }
  };

  targetEl.addEventListener("dragover", (event) => {
    if (typeof onImportDroppedImage !== "function" || !getActiveFileId()) return;
    const dt = event.dataTransfer;
    const hasImage =
      extractImageFilesFromDataTransfer(dt).length > 0 ||
      (dt?.types && Array.from(dt.types).includes("Files"));
    if (!hasImage) return;
    event.preventDefault();
    if (dt) dt.dropEffect = "copy";
    mountEl?.classList?.add("is-image-drag-over");
  }, listenerOpts);

  targetEl.addEventListener("dragleave", (event) => {
    if (!targetEl.contains?.(event.relatedTarget)) {
      mountEl?.classList?.remove("is-image-drag-over");
    }
  }, listenerOpts);

  targetEl.addEventListener("drop", async (event) => {
    mountEl?.classList?.remove("is-image-drag-over");
    if (typeof onImportDroppedImage !== "function" || !getActiveFileId()) return;
    const imgFiles = extractImageFilesFromDataTransfer(event.dataTransfer);
    if (imgFiles.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    await handleImportedImages(imgFiles);
  }, listenerOpts);

  targetEl.addEventListener("paste", async (event) => {
    if (typeof onImportDroppedImage !== "function" || !getActiveFileId()) return;
    const imgFiles = extractImageFilesFromDataTransfer(event.clipboardData);
    if (imgFiles.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    await handleImportedImages(imgFiles);
  }, listenerOpts);
}

/**
 * Gestor del motor de código principal basado en CodeMirror 6 vía ES Modules,
 * con caché de estado (historial Undo/Redo y cursor por archivo), indentación inteligente,
 * controles táctiles y respaldo resiliente si no hay red en la primera carga.
 *
 * @param {{
 *   mountEl: HTMLElement,
 *   onDocChange: (fileId: string, content: string) => void,
 *   onSelectionChange: (selection: { text: string, lineCount: number }) => void,
 *   getProjectFilePaths?: () => string[],
 *   onImportDroppedImage?: (file: File) => Promise<string | null>
 * }} config
 */
export async function createEditorManager({
  mountEl,
  onDocChange,
  onSelectionChange,
  onDiagnosticsChange = null,
  onOpenDiagnosticsPanel = null,
  getProjectFilePaths = null,
  onImportDroppedImage = null,
  enableMinimap = true,
  isSplitInstance = false,
  enableGlobalRuler = !isSplitInstance,
  enableAutocomplete = !isSplitInstance,
  minimapParent = mountEl
}) {
  let wordWrap = readStoredBool(PREF_KEYS.wordWrap, true);
  let fontSize = clampFontSize(Number(readStoredValue(PREF_KEYS.fontSize)) || DEFAULT_FONT_SIZE);
  let hardwareKeyboard = readStoredBool(PREF_KEYS.hardwareKeyboard, true);
  let activeFileId = null;

  applyFontSize(fontSize);
  applyHardwareKeyboardAttributes(hardwareKeyboard, null, !isSplitInstance);

  let cm = null;
  try {
    cm = await loadCodeMirrorModules();
  } catch (error) {
    console.warn("CodeMirror 6 no pudo cargarse desde la red; activando superficie local de respaldo.", error);
  }

  if (!cm) {
    const { createFallbackEditor } = await import("./fallbackEditor.js");
    return createFallbackEditor({
      mountEl,
      initialWrap: wordWrap,
      initialFontSize: fontSize,
      initialHardwareKeyboard: hardwareKeyboard,
      prefKeys: PREF_KEYS,
      clampFontSize,
      applyFontSize,
      applyHardwareKeyboardAttributes,
      wrapTextWithDelimiters,
      resolveProjectPathsList,
      bindImageDropAndPaste,
      isDocumentThemeLight,
      onDocChange,
      onSelectionChange,
      onDiagnosticsChange,
      onOpenDiagnosticsPanel,
      getProjectFilePaths,
      onImportDroppedImage,
      enableMinimap,
      isSplitInstance,
      enableGlobalRuler,
      enableAutocomplete,
      minimapParent
    });
  }

  const {
    EditorState,
    Compartment,
    Transaction,
    EditorView,
    keymap,
    lineNumbers,
    highlightActiveLine,
    highlightActiveLineGutter,
    drawSelection,
    syntaxHighlighting,
    HighlightStyle,
    foldGutter,
    foldKeymap,
    bracketMatching,
    indentOnInput,
    indentUnit,
    defaultKeymap,
    history,
    historyKeymap,
    isolateHistory,
    indentWithTab,
    undo,
    redo,
    search,
    searchKeymap,
    openSearchPanel,
    autocompletion,
    completionKeymap,
    acceptCompletion,
    closeBrackets,
    closeBracketsKeymap,
    tags,
    StateEffect,
    StateField,
    Decoration
  } = cm;

  const wrapCompartment = new Compartment();
  const contentAttrsCompartment = new Compartment();
  const languageCompartment = new Compartment();
  const themeCompartment = new Compartment();
  const statesByFile = new Map();
  const MAX_CACHED_STATES = isSplitInstance ? 4 : 15;
  const stateCompartmentPrefs = new WeakMap();
  let isLightTheme = isDocumentThemeLight();
  let isDestroyed = false;

  function resolveProjectPaths() {
    return resolveProjectPathsList(getProjectFilePaths);
  }

  function setCachedState(fileId, state, prefs = { wordWrap, hardwareKeyboard, isLightTheme }) {
    if (!fileId || !state) return;
    if (statesByFile.has(fileId)) {
      statesByFile.delete(fileId);
    } else if (statesByFile.size >= MAX_CACHED_STATES) {
      for (const candidateKey of statesByFile.keys()) {
        if (candidateKey !== activeFileId && candidateKey !== fileId) {
          statesByFile.delete(candidateKey);
          break;
        }
      }
    }
    statesByFile.set(fileId, state);
    if (prefs) {
      stateCompartmentPrefs.set(state, prefs);
    }
  }

  function hydrateLanguageForFile(fileId, lang) {
    const key = resolveLangKeyForFile(lang);
    if (!key || loadedLangFactories.has(key)) return;
    void ensureLangFactoryLoaded(lang).then((factory) => {
      if (isDestroyed || typeof factory !== "function") return;
      const ext = buildLoadedLangExtension(lang);
      if (activeFileId === fileId && view) {
        const prevPrefs = stateCompartmentPrefs.get(view.state) || { wordWrap, hardwareKeyboard, isLightTheme };
        try {
          view.dispatch({ effects: languageCompartment.reconfigure(ext) });
          stateCompartmentPrefs.set(view.state, prevPrefs);
          if (statesByFile.has(fileId)) {
            statesByFile.set(fileId, view.state);
          }
        } catch (_) {
          /* vista destruida o estado ya reemplazado */
        }
      } else if (statesByFile.has(fileId)) {
        const cached = statesByFile.get(fileId);
        const prevPrefs = stateCompartmentPrefs.get(cached) || null;
        try {
          const updated = cached.update({ effects: languageCompartment.reconfigure(ext) }).state;
          statesByFile.set(fileId, updated);
          if (prevPrefs) stateCompartmentPrefs.set(updated, prevPrefs);
        } catch (_) {
          /* estado ya evictado */
        }
      }
    });
  }

  function getCachedState(fileId) {
    const state = statesByFile.get(fileId);
    if (!state) return undefined;
    statesByFile.delete(fileId);
    statesByFile.set(fileId, state);
    return state;
  }

  const buildCmContentAttrsExtension = (hwKb) =>
    EditorView.contentAttributes && typeof EditorView.contentAttributes.of === "function"
      ? EditorView.contentAttributes.of(buildContentAttributes(hwKb))
      : [];

  const resolvedMinimapParent = minimapParent || mountEl;
  if (mountEl) {
    mountEl.innerHTML = "";
  }

  const minimap = enableMinimap
    ? createMinimapController({
        mountEl: resolvedMinimapParent,
        getLineCount: () => view?.state?.doc?.lines || 0,
        getLine: (index) => {
          const doc = view?.state?.doc;
          if (!doc || index < 0 || index >= doc.lines) return "";
          return doc.line(index + 1).text;
        },
        getViewport: () => {
          const scroller = view?.scrollDOM;
          if (scroller) {
            return {
              top: scroller.scrollTop,
              height: scroller.clientHeight,
              totalHeight: scroller.scrollHeight
            };
          }
          return { top: 0, height: 100, totalHeight: 100 };
        },
        onScrollToRatio: (ratio) => {
          const scroller = view?.scrollDOM;
          if (scroller) {
            scroller.scrollTop = ratio * (scroller.scrollHeight - scroller.clientHeight);
          }
        }
      })
    : null;

  // Marcadores de error de sintaxis / compilación (GCC / Clang / Linters)
  const addErrorEffect = StateEffect?.define ? StateEffect.define() : null;
  const clearErrorEffect = StateEffect?.define ? StateEffect.define() : null;

  const errorLineDeco = (msg, severity) =>
    Decoration?.line
      ? Decoration.line({
          attributes: {
            class:
              severity === "warning" || (severity !== "error" && /warning/i.test(String(msg || "")))
                ? "cm-error-line cm-warning-line"
                : "cm-error-line",
            title: msg || "Error de compilación"
          }
        })
      : null;

  const errorMarkerField =
    StateField?.define && addErrorEffect && Decoration?.line
      ? StateField.define({
          create() {
            return Decoration.none;
          },
          update(underlying, tr) {
            let markers = underlying.map(tr.changes);
            for (const effect of tr.effects) {
              if (effect.is(addErrorEffect)) {
                const { lineNum, errorMessage, severity } = effect.value;
                const totalLines = tr.state.doc.lines;
                const targetLine = Math.min(Math.max(1, lineNum), totalLines);
                const lineObj = tr.state.doc.line(targetLine);
                const deco = errorLineDeco(errorMessage, severity);
                if (deco) {
                  markers = markers.update({
                    add: [deco.range(lineObj.from)],
                    sort: true
                  });
                }
              } else if (effect.is(clearErrorEffect)) {
                markers = Decoration.none;
              }
            }
            return markers;
          },
          provide: (f) => EditorView.decorations.from(f)
        })
      : null;

  const errorMarkers = createErrorMarkersController({
    enableGlobalRuler,
    onJump: goToLine,
    onOpenDiagnosticsPanel
  });

  const editorListenerController = typeof AbortController === "function" ? new AbortController() : null;
  const editorListenOpts = editorListenerController ? { signal: editorListenerController.signal } : undefined;
  let selectionRafId = 0;
  let pendingSelectionState = null;

  function cancelPendingSelectionEmit() {
    if (selectionRafId && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(selectionRafId);
    }
    selectionRafId = 0;
    pendingSelectionState = null;
  }

  function notifyDiagnosticsChange(fileId = activeFileId) {
    if (typeof onDiagnosticsChange !== "function") return;
    const diags = fileId ? errorMarkers.getDiagnostics(fileId) : [];
    onDiagnosticsChange(diags, fileId || "");
  }

  let liveLintTimer = null;
  let liveLintSeq = 0;

  function cancelLiveLint() {
    liveLintSeq += 1;
    if (liveLintTimer) {
      clearTimeout(liveLintTimer);
      liveLintTimer = null;
    }
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (isDestroyed || !document.hidden) return;
      cancelLiveLint();
      cancelPendingSelectionEmit();
      if (docVocabTimer) {
        clearTimeout(docVocabTimer);
        docVocabTimer = null;
      }
      // Liberar estados de CodeMirror de archivos inactivos en segundo plano para reducir RAM en iPadOS
      for (const cachedKey of [...statesByFile.keys()]) {
        if (cachedKey !== activeFileId) {
          statesByFile.delete(cachedKey);
        }
      }
    }, editorListenOpts);
  }

  function scheduleLiveLint(targetFileId = activeFileId, delayMs = LIVE_LINT_DEBOUNCE_MS) {
    cancelLiveLint();
    if (!targetFileId || !isLiveLintablePath(targetFileId)) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const seq = liveLintSeq;
    liveLintTimer = setTimeout(async () => {
      liveLintTimer = null;
      if (seq !== liveLintSeq || targetFileId !== activeFileId || !view) return;
      if (typeof document !== "undefined" && document.hidden) return;
      if (view.state.doc.length > MAX_LIVE_LINT_CHARS) return;
      const docText = view.state.doc.toString();
      try {
        const linterMod = await loadLiveLinter();
        if (seq !== liveLintSeq || targetFileId !== activeFileId || !view) return;
        const issues = await linterMod.lintDocument(targetFileId, docText, {
          projectPaths: resolveProjectPaths()
        });
        if (seq !== liveLintSeq || targetFileId !== activeFileId || !view) return;
        setLiveMarkers(targetFileId, issues);
      } catch (_) {
        /* diagnóstico en vivo nunca debe interrumpir al usuario */
      }
    }, delayMs);
  }

  function setLiveMarkers(fileId, issues = []) {
    if (!fileId || fileId !== activeFileId) return;
    const { changed, markers } = errorMarkers.replaceLiveMarkers(fileId, issues);
    if (!changed) return;

    const effects = [];
    if (clearErrorEffect) {
      effects.push(clearErrorEffect.of(null));
    }
    if (addErrorEffect) {
      for (const marker of markers) {
        effects.push(addErrorEffect.of({
          lineNum: marker.lineNum,
          errorMessage: marker.errorMessage,
          severity: marker.severity
        }));
      }
    }
    if (view && effects.length > 0) {
      view.dispatch({ effects });
    }
    syncErrorRuler(view?.state?.doc?.lines || 1);
    notifyDiagnosticsChange(fileId);
  }

  function syncErrorRuler(totalLines = view?.state?.doc?.lines || 1) {
    errorMarkers.syncRuler(activeFileId, totalLines);
  }

  // Tema sintáctico acoplado 100% a nuestros tokens CSS (:root)
  const highlightRules = [
    { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.moduleKeyword], color: "var(--syn-keyword)", fontWeight: "500" },
    { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--syn-type)" },
    { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "var(--syn-fn)" },
    { tag: [tags.string, tags.special(tags.string)], color: "var(--syn-string)" },
    { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--syn-number)" },
    { tag: [tags.operator, tags.punctuation], color: "var(--syn-operator)" },
    { tag: [tags.tagName], color: "var(--syn-tag)" },
    { tag: [tags.attributeName, tags.propertyName], color: "var(--syn-attr)" },
    { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--syn-comment)", fontStyle: "italic" }
  ];
  if (tags.heading) {
    highlightRules.push({ tag: [tags.heading], color: "var(--syn-keyword)", fontWeight: "600" });
  }
  if (tags.strong) {
    highlightRules.push({ tag: [tags.strong], color: "var(--color-ink)", fontWeight: "600" });
  }
  if (tags.emphasis) {
    highlightRules.push({ tag: [tags.emphasis], fontStyle: "italic" });
  }
  if (tags.link) {
    highlightRules.push({ tag: [tags.link], color: "var(--syn-attr)" });
  }
  if (tags.monospace) {
    highlightRules.push({ tag: [tags.monospace], color: "var(--syn-string)" });
  }
  const studioHighlightStyle = HighlightStyle.define(highlightRules);

  const buildStudioBaseTheme = (isLight) =>
    EditorView.theme(
      {
        "&": {
          backgroundColor: "var(--color-editor-bg)",
          color: "var(--color-ink)"
        },
        ".cm-content": {
          caretColor: "var(--color-accent-text)",
          paddingBlock: "var(--space-sm)"
        },
        ".cm-gutters": {
          backgroundColor: "var(--color-editor-gutter)",
          color: "var(--color-gutter-ink)",
          borderRight: "var(--rule-hair) solid var(--color-rule)"
        },
        ".cm-matchingBracket": {
          backgroundColor: "var(--color-accent-soft)",
          outline: "1px solid var(--color-rule-strong)"
        }
      },
      { dark: !isLight }
    );

  function setThemeMode(isLight) {
    isLightTheme = Boolean(isLight);
    if (view && activeFileId) {
      try {
        view.dispatch({
          effects: themeCompartment.reconfigure(buildStudioBaseTheme(isLightTheme))
        });
        stateCompartmentPrefs.set(view.state, { wordWrap, hardwareKeyboard, isLightTheme });
      } catch (_) {
        /* vista aún no montada o destruida */
      }
    }
    minimap?.render();
    return isLightTheme;
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("studio-theme-changed", (event) => {
      if (isDestroyed) return;
      const nextIsLight =
        typeof event?.detail?.isLight === "boolean"
          ? event.detail.isLight
          : isDocumentThemeLight();
      setThemeMode(nextIsLight);
    }, editorListenOpts);
  }

  let view = null;
  let scrollHandler = null;
  let isSyncingExternal = false;
  let activeLang = "js";

  const autocompleteBar = createAutocompleteBarController({
    mountEl,
    enabled: enableAutocomplete,
    sharedGlobalBar: enableAutocomplete,
    onAccept(item, wordRange) {
      if (!view) return;
      const docLen = view.state.doc.length;
      const from = Math.min(Math.max(0, wordRange.from), docLen);
      const to = Math.min(Math.max(from, wordRange.to), docLen);
      const insertText = item.apply || item.label;
      view.dispatch({
        changes: { from, to, insert: insertText },
        selection: { anchor: from + insertText.length },
        scrollIntoView: true
      });
      autocompleteBar.hide();
      view.focus();
    }
  });

  // Caché con debounce del vocabulario de identificadores del archivo activo
  let docVocabFileId = null;
  let docVocabWords = [];
  let docVocabDocRef = null;
  let docVocabTimer = null;
  let docVocabHasComputed = false;

  function computeDocWordsNow(doc) {
    if (!doc) return [];
    const sliceLen = Math.min(doc.length, MAX_IDENT_SLICE_CHARS);
    const sample = doc.sliceString(0, sliceLen);
    return extractDocumentIdentifiers(sample);
  }

  function getCachedDocWords(doc, { immediate = false } = {}) {
    if (!doc) return [];
    if (docVocabFileId === activeFileId && docVocabDocRef === doc) {
      return docVocabWords;
    }
    if (immediate || docVocabFileId !== activeFileId || !docVocabHasComputed) {
      if (docVocabTimer) {
        clearTimeout(docVocabTimer);
        docVocabTimer = null;
      }
      docVocabFileId = activeFileId;
      docVocabDocRef = doc;
      docVocabWords = computeDocWordsNow(doc);
      docVocabHasComputed = true;
      return docVocabWords;
    }
    // Reutilizar vocabulario reciente mientras el usuario teclea y refrescar tras breve pausa
    if (!docVocabTimer) {
      docVocabTimer = setTimeout(() => {
        docVocabTimer = null;
        const currentDoc = view?.state?.doc;
        if (currentDoc) {
          docVocabFileId = activeFileId;
          docVocabDocRef = currentDoc;
          docVocabWords = computeDocWordsNow(currentDoc);
          docVocabHasComputed = true;
        }
      }, 180);
    }
    return docVocabWords;
  }

  function extractPrefixWordFromDoc(doc, pos) {
    const winStart = Math.max(0, pos - 128);
    const prefixSlice = doc.sliceString(winStart, pos);
    const rel = extractWordBeforeCursor(prefixSlice, prefixSlice.length);
    return {
      word: rel.word,
      from: winStart + rel.from,
      to: winStart + rel.to
    };
  }

  function resolveCmCompletions(state, pos, lang, { limit = 8, explicit = false } = {}) {
    const doc = state.doc;
    const winStart = Math.max(0, pos - 240);
    const sliceBefore = doc.sliceString(winStart, pos);
    const projectPaths = resolveProjectPaths();
    if (projectPaths && projectPaths.length > 0) {
      const assetCtx = extractAssetPathContext(sliceBefore, sliceBefore.length, lang);
      if (assetCtx) {
        const res = getEditorCompletions({
          lang,
          docText: sliceBefore,
          cursorOffset: sliceBefore.length,
          projectPaths,
          activeFilePath: activeFileId || "",
          limit,
          explicit
        });
        if (res.isAssetPath && res.items.length > 0) {
          return {
            from: winStart + res.from,
            to: winStart + res.to,
            word: res.word,
            isAssetPath: true,
            items: res.items
          };
        }
      }
    }
    const wordRange = extractPrefixWordFromDoc(doc, pos);
    if (!wordRange.word || (wordRange.word.length < 2 && !explicit)) {
      return { from: wordRange.from, to: wordRange.to, word: wordRange.word, isAssetPath: false, items: [] };
    }
    const docWords = getCachedDocWords(doc, { immediate: Boolean(explicit) });
    const items = getLanguageCompletions(lang, wordRange.word, docWords, limit);
    return { from: wordRange.from, to: wordRange.to, word: wordRange.word, isAssetPath: false, items };
  }

  function refreshAutocompleteBar(state) {
    if (!enableAutocomplete) return;
    if (!state) {
      autocompleteBar.hide();
      return;
    }
    const main = state.selection.main;
    if (!main.empty) {
      autocompleteBar.hide();
      return;
    }
    const resolved = resolveCmCompletions(state, main.head, activeLang, { limit: 6, explicit: false });
    if (resolved.items.length === 0) {
      autocompleteBar.hide();
      return;
    }
    autocompleteBar.update(resolved.items, { word: resolved.word, from: resolved.from, to: resolved.to });
  }

  function createCmCompletionSource(lang) {
    return (context) => {
      const resolved = resolveCmCompletions(context.state, context.pos, lang, {
        limit: 12,
        explicit: Boolean(context.explicit)
      });
      if (resolved.items.length === 0) {
        return null;
      }
      return {
        from: resolved.from,
        to: resolved.to,
        filter: false,
        options: resolved.items.map((it, idx) => ({
          label: it.label,
          apply: it.apply,
          detail: it.detail ? ` ${it.detail}` : "",
          type: it.type,
          boost: 50 - idx
        }))
      };
    };
  }

  function buildEditorState(file) {
    const resolvedLang = resolveEditorLang(file.id, file.lang);
    const spaces = getIndentSize(resolvedLang);
    const indentStr = " ".repeat(spaces);
    const langExt = buildLoadedLangExtension(resolvedLang);

    return EditorState.create({
      doc: file.content,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        drawSelection(),
        foldGutter(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        ...(enableAutocomplete
          ? [
              autocompletion({
                activateOnTyping: true,
                icons: false,
                override: [createCmCompletionSource(resolvedLang)]
              })
            ]
          : []),
        history(),
        search({ top: true }),
        EditorState.tabSize.of(spaces),
        indentUnit.of(indentStr),
        wrapCompartment.of(wordWrap ? EditorView.lineWrapping : []),
        contentAttrsCompartment.of(buildCmContentAttrsExtension(hardwareKeyboard)),
        languageCompartment.of(langExt),
        syntaxHighlighting(studioHighlightStyle),
        themeCompartment.of(buildStudioBaseTheme(isLightTheme)),
        ...(errorMarkerField ? [errorMarkerField] : []),
        keymap.of([
          ...(enableAutocomplete
            ? [
                {
                  key: "Tab",
                  run(v) {
                    if (typeof acceptCompletion === "function" && acceptCompletion(v)) {
                      autocompleteBar.hide();
                      return true;
                    }
                    if (autocompleteBar.isOpen() && autocompleteBar.acceptCurrent()) {
                      return true;
                    }
                    return false;
                  }
                },
                {
                  key: "Escape",
                  run() {
                    if (autocompleteBar.isOpen()) {
                      autocompleteBar.hide();
                      return true;
                    }
                    return false;
                  }
                },
                ...completionKeymap
              ]
            : []),
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          indentWithTab
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && activeFileId && !isSyncingExternal) {
            onDocChange(activeFileId, update.state.doc.toString());
            minimap?.render({ debounced: true });
            if (enableAutocomplete) refreshAutocompleteBar(update.state);
            if (isLiveLintablePath(activeFileId)) {
              scheduleLiveLint(activeFileId);
            } else if (errorMarkers.getMarkers(activeFileId).length > 0) {
              // Limpiar marcadores de compilación anteriores (C/C++/Python) apenas el usuario edita el archivo
              clearErrorMarkers();
            }
          } else if (update.docChanged && isSyncingExternal) {
            minimap?.render({ debounced: true });
            if (enableAutocomplete) autocompleteBar.hide();
          } else if (update.selectionSet && !update.docChanged) {
            if (enableAutocomplete) autocompleteBar.hide();
          }
          if (update.selectionSet || update.docChanged) {
            scheduleEmitSelection(update.state);
          }
        })
      ]
    });
  }

  function emitSelection(state) {
    if (!state) return;
    const main = state.selection.main;
    const headLine = state.doc.lineAt(main.head);
    const cursorLine = headLine.number;
    const cursorCol = main.head - headLine.from + 1;

    if (main.empty) {
      onSelectionChange({ text: "", lineCount: 0, cursorLine, cursorCol });
      return;
    }
    const selectedText = state.sliceDoc(main.from, main.to);
    const fromLine = state.doc.lineAt(main.from).number;
    const toLine = state.doc.lineAt(main.to).number;
    onSelectionChange({
      text: selectedText,
      lineCount: Math.max(1, toLine - fromLine + 1),
      cursorLine,
      cursorCol
    });
  }

  function scheduleEmitSelection(state) {
    pendingSelectionState = state;
    if (selectionRafId) return;
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      selectionRafId = window.requestAnimationFrame(() => {
        selectionRafId = 0;
        const target = pendingSelectionState;
        pendingSelectionState = null;
        if (!isDestroyed && target) {
          emitSelection(target);
        }
      });
    } else {
      const target = pendingSelectionState;
      pendingSelectionState = null;
      emitSelection(target);
    }
  }

  function openFile(file) {
    if (!file || file.isBinary || file.encoding === "base64") {
      return;
    }
    if (view && activeFileId) {
      setCachedState(activeFileId, view.state);
    }

    activeFileId = file.id;
    activeLang = resolveEditorLang(file.id, file.lang);
    autocompleteBar.hide();
    let nextState = getCachedState(file.id);

    if (!nextState) {
      nextState = buildEditorState(file);
      if (addErrorEffect) {
        const existingMarkers = errorMarkers.getMarkers(file.id);
        if (existingMarkers.length > 0) {
          const markerEffects = existingMarkers.map((m) =>
            addErrorEffect.of({
              lineNum: m.lineNum,
              errorMessage: m.errorMessage,
              severity: m.severity
            })
          );
          nextState = nextState.update({ effects: markerEffects }).state;
        }
      }
      setCachedState(file.id, nextState);
    } else {
      // Sincronizar Word Wrap, teclado físico y modo claro/oscuro solo si cambiaron desde el último uso
      const prevPrefs = stateCompartmentPrefs.get(nextState);
      const effects = [];
      if (!prevPrefs || prevPrefs.wordWrap !== wordWrap) {
        effects.push(wrapCompartment.reconfigure(wordWrap ? EditorView.lineWrapping : []));
      }
      if (!prevPrefs || prevPrefs.hardwareKeyboard !== hardwareKeyboard) {
        effects.push(contentAttrsCompartment.reconfigure(buildCmContentAttrsExtension(hardwareKeyboard)));
      }
      if (!prevPrefs || prevPrefs.isLightTheme !== isLightTheme) {
        effects.push(themeCompartment.reconfigure(buildStudioBaseTheme(isLightTheme)));
      }
      if (effects.length > 0) {
        nextState = nextState.update({ effects }).state;
        setCachedState(file.id, nextState);
      }
    }

    if (!view) {
      view = new EditorView({
        state: nextState,
        parent: mountEl
      });
      if (view.scrollDOM) {
        scrollHandler = () => {
          minimap?.updateSlider();
        };
        view.scrollDOM.addEventListener("scroll", scrollHandler, { passive: true });
      }
      if (view.dom && typeof view.dom.addEventListener === "function") {
        view.dom.addEventListener("click", (event) => {
          if (typeof onOpenDiagnosticsPanel !== "function" || !activeFileId) return;
          const gutterEl = event.target?.closest?.(".cm-lineNumbers .cm-gutterElement");
          if (!gutterEl) return;
          const lineNum = parseInt(gutterEl.textContent, 10);
          if (!Number.isFinite(lineNum) || lineNum <= 0) return;
          const markers = errorMarkers.getMarkers(activeFileId);
          if (markers.some((m) => m.lineNum === lineNum)) {
            onOpenDiagnosticsPanel();
          }
        }, editorListenOpts);

        bindImageDropAndPaste({
          targetEl: view.dom,
          mountEl,
          listenerOpts: editorListenOpts,
          onImportDroppedImage,
          getActiveFileId: () => activeFileId,
          getActiveLang: () => activeLang,
          isReady: () => !isDestroyed && Boolean(view),
          onInsertText: (snippet) => insertAtCursor(snippet, 0)
        });
      }
    } else {
      view.setState(nextState);
    }

    if (view?.contentDOM) {
      applyHardwareKeyboardAttributes(hardwareKeyboard, view.contentDOM, !isSplitInstance);
    }

    syncErrorRuler(view?.state?.doc?.lines || 1);
    notifyDiagnosticsChange(file.id);
    minimap?.render();
    minimap?.updateSlider();
    cancelPendingSelectionEmit();
    emitSelection(view.state);
    if (isLiveLintablePath(file.id)) {
      scheduleLiveLint(file.id, 180);
    } else {
      cancelLiveLint();
    }
    hydrateLanguageForFile(file.id, activeLang);
  }

  function purgeViewDocument() {
    if (!view) return;
    try {
      // Reemplaza el documento por un estado neutro de 0 bytes para liberar AST de Lezer y buffers en RAM
      const emptyState = EditorState.create({ doc: "", extensions: [] });
      view.setState(emptyState);
    } catch {
      try {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: "" } });
      } catch {
        /* fallback al destruir */
      }
    }
  }

  function resetDocVocab() {
    if (docVocabTimer) {
      clearTimeout(docVocabTimer);
      docVocabTimer = null;
    }
    docVocabFileId = null;
    docVocabWords = [];
    docVocabDocRef = null;
    docVocabHasComputed = false;
  }

  function resetActiveFileView() {
    cancelLiveLint();
    cancelPendingSelectionEmit();
    autocompleteBar.hide();
    clearErrorMarkers();
    activeFileId = null;
    notifyDiagnosticsChange(null);
    purgeViewDocument();
    minimap?.render();
    minimap?.updateSlider();
    onSelectionChange({ text: "", lineCount: 0, cursorLine: 1, cursorCol: 1 });
  }

  function clearActiveFile() {
    resetDocVocab();
    resetActiveFileView();
  }

  function dropFileState(fileId, isFolder = false) {
    statesByFile.delete(fileId);
    errorMarkers.dropFile(fileId, isFolder);
    const folderPrefix = isFolder && typeof fileId === "string" && fileId ? `${fileId}/` : null;
    if (folderPrefix) {
      for (const cachedKey of [...statesByFile.keys()]) {
        if (cachedKey.startsWith(folderPrefix)) {
          statesByFile.delete(cachedKey);
        }
      }
    }
    const affectsVocab = docVocabFileId === fileId || Boolean(folderPrefix && docVocabFileId?.startsWith(folderPrefix));
    if (affectsVocab) {
      resetDocVocab();
    }
    const affectsActive = activeFileId === fileId || Boolean(folderPrefix && activeFileId?.startsWith(folderPrefix));
    if (affectsActive) {
      resetActiveFileView();
    }
  }

  function renameFileStates(oldPath, newPath, isFolder) {
    if (view && activeFileId) {
      const activePrefs = stateCompartmentPrefs.get(view.state) || { wordWrap, hardwareKeyboard, isLightTheme };
      setCachedState(activeFileId, view.state, activePrefs);
    }

    errorMarkers.renamePaths(oldPath, newPath, isFolder);

    const updates = [];
    for (const [key, stateVal] of statesByFile.entries()) {
      if (key === oldPath) {
        updates.push([key, newPath, stateVal, stateCompartmentPrefs.get(stateVal) || null]);
      } else if (isFolder && key.startsWith(`${oldPath}/`)) {
        updates.push([key, `${newPath}${key.slice(oldPath.length)}`, stateVal, stateCompartmentPrefs.get(stateVal) || null]);
      }
    }

    for (const [fromKey, toKey, stateVal, prevPrefs] of updates) {
      statesByFile.delete(fromKey);
      const oldLang = resolveEditorLang(fromKey);
      const newLang = resolveEditorLang(toKey);
      if (oldLang === newLang) {
        setCachedState(toKey, stateVal, prevPrefs);
        continue;
      }
      // Cambió la extensión: reconstruir con el nuevo lenguaje e indentación conservando texto y cursor
      const rebuilt = buildEditorState({
        id: toKey,
        lang: newLang,
        content: stateVal.doc.toString()
      });
      const head = Math.min(stateVal.selection.main.head, rebuilt.doc.length);
      const anchor = Math.min(stateVal.selection.main.anchor, rebuilt.doc.length);
      setCachedState(toKey, rebuilt.update({ selection: { anchor, head } }).state);
      hydrateLanguageForFile(toKey, newLang);
    }

    let activeRenamed = false;
    if (activeFileId === oldPath) {
      activeFileId = newPath;
      activeLang = resolveEditorLang(newPath);
      activeRenamed = true;
    } else if (isFolder && activeFileId && activeFileId.startsWith(`${oldPath}/`)) {
      activeFileId = `${newPath}${activeFileId.slice(oldPath.length)}`;
      activeLang = resolveEditorLang(activeFileId);
      activeRenamed = true;
    }

    if (view && activeFileId && statesByFile.get(activeFileId) !== view.state) {
      const refreshed = getCachedState(activeFileId);
      if (refreshed) {
        view.setState(refreshed);
        emitSelection(view.state);
      }
    }

    if (activeRenamed && activeFileId) {
      if (isLiveLintablePath(activeFileId)) {
        scheduleLiveLint(activeFileId, 180);
      } else {
        cancelLiveLint();
      }
      syncErrorRuler(view?.state?.doc?.lines || 1);
      notifyDiagnosticsChange(activeFileId);
    }
  }

  function insertAtCursor(text, cursorBack = 0) {
    if (!view) {
      return;
    }
    const range = view.state.selection.main;
    const hasSelection = range.from < range.to;
    if (hasSelection && cursorBack > 0 && cursorBack < text.length) {
      const selectedText = view.state.sliceDoc(range.from, range.to);
      const wrapped = wrapTextWithDelimiters(text, selectedText, cursorBack);
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: wrapped.text },
        selection: { anchor: range.from + wrapped.selectFrom, head: range.from + wrapped.selectTo },
        scrollIntoView: true
      });
      view.focus();
      return;
    }

    const nextAnchor = Math.max(0, range.from + text.length - cursorBack);
    view.dispatch({
      changes: { from: range.from, to: range.to, insert: text },
      selection: { anchor: nextAnchor },
      scrollIntoView: true
    });
    view.focus();
  }

  function goToLine(lineNo) {
    if (!view) return;
    const doc = view.state.doc;
    const targetLine = Math.min(Math.max(1, lineNo), doc.lines);
    const lineObj = doc.line(targetLine);
    const effects = [];
    if (EditorView && typeof EditorView.scrollIntoView === "function") {
      effects.push(EditorView.scrollIntoView(lineObj.from, { y: "center" }));
    }
    view.dispatch({
      selection: { anchor: lineObj.from },
      effects,
      scrollIntoView: true
    });
    view.focus();
    emitSelection(view.state);
  }

  function replaceSelection(text, contextHint = null) {
    if (!view) return;
    const range = view.state.selection.main;
    if (range.from < range.to) {
      insertAtCursor(text, 0);
      return;
    }
    const currentDoc = view.state.doc.toString();
    const cursorLine = view.state.doc.lineAt(range.head).number;
    const smart = computeSmartReplacement(currentDoc, text, {
      cursorLine,
      selectionFrom: range.from,
      selectionTo: range.to,
      contextHint
    });
    if (smart.mode === "full") {
      replaceEntireDocument(smart.insertedText);
      return;
    }
    view.dispatch({
      changes: { from: smart.from, to: smart.to, insert: smart.insertedText },
      selection: { anchor: smart.from, head: smart.from + smart.insertedText.length },
      scrollIntoView: true
    });
    view.focus();
    emitSelection(view.state);
  }

  function replaceEntireDocument(text, { preserveCursorLine = false } = {}) {
    if (!view) {
      return;
    }
    const nextText = String(text ?? "");
    let targetOffset = 0;
    if (preserveCursorLine) {
      const prevLine = view.state.doc.lineAt(view.state.selection.main.head).number;
      if (prevLine > 1) {
        let lineNo = 1;
        let idx = 0;
        while (lineNo < prevLine) {
          const nl = nextText.indexOf("\n", idx);
          if (nl === -1) break;
          idx = nl + 1;
          lineNo += 1;
        }
        targetOffset = idx;
      }
    }
    // Reemplaza el documento y sitúa el cursor en una única transacción atómica aislada en el historial (1 paso de Undo)
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: nextText },
      selection: { anchor: targetOffset, head: targetOffset },
      scrollIntoView: true,
      ...(isolateHistory && typeof isolateHistory.of === "function"
        ? { annotations: isolateHistory.of("full") }
        : {})
    });
    view.focus();
    emitSelection(view.state);
  }

  function addErrorMarker(lineNum, errorMessage, { jumpToLine = true, severity = undefined, column = undefined } = {}) {
    const { marker, isFirstForFile, isDuplicate } = errorMarkers.addMarker(activeFileId, lineNum, errorMessage, {
      severity,
      column
    });

    if (view && addErrorEffect && !isDuplicate) {
      view.dispatch({
        effects: addErrorEffect.of({
          lineNum: marker.lineNum,
          errorMessage: marker.errorMessage,
          severity: marker.severity
        })
      });
      if (jumpToLine && isFirstForFile) {
        goToLine(marker.lineNum);
      }
    }
    syncErrorRuler(view?.state?.doc?.lines || 1);
    notifyDiagnosticsChange(activeFileId);
  }

  function clearErrorMarkers() {
    errorMarkers.clearFile(activeFileId);
    if (view && clearErrorEffect) {
      view.dispatch({
        effects: clearErrorEffect.of(null)
      });
    }
    syncErrorRuler(1);
    notifyDiagnosticsChange(activeFileId);
  }

  function getErrorMarkers() {
    return errorMarkers.getMarkers(activeFileId);
  }

  function triggerUndo() {
    if (view) {
      undo(view);
      view.focus();
    }
  }

  function triggerRedo() {
    if (view) {
      redo(view);
      view.focus();
    }
  }

  function triggerSearch() {
    if (view) {
      openSearchPanel(view);
    }
  }

  function toggleWordWrap() {
    wordWrap = !wordWrap;
    saveStoredValue(PREF_KEYS.wordWrap, String(wordWrap));
    if (view && activeFileId) {
      view.dispatch({
        effects: wrapCompartment.reconfigure(wordWrap ? EditorView.lineWrapping : [])
      });
      stateCompartmentPrefs.set(view.state, { wordWrap, hardwareKeyboard, isLightTheme });
    }
    return wordWrap;
  }

  function stepFontSize(delta) {
    fontSize = clampFontSize(fontSize + delta);
    saveStoredValue(PREF_KEYS.fontSize, String(fontSize));
    applyFontSize(fontSize);
    if (view) {
      view.requestMeasure();
    }
    return fontSize;
  }

  function setHardwareKeyboardMode(nextState) {
    hardwareKeyboard = Boolean(nextState);
    saveStoredValue(PREF_KEYS.hardwareKeyboard, String(hardwareKeyboard));
    applyHardwareKeyboardAttributes(hardwareKeyboard, view?.contentDOM || null, !isSplitInstance);
    if (view && activeFileId) {
      try {
        view.dispatch({
          effects: contentAttrsCompartment.reconfigure(buildCmContentAttrsExtension(hardwareKeyboard))
        });
        stateCompartmentPrefs.set(view.state, { wordWrap, hardwareKeyboard, isLightTheme });
      } catch (_) {}
      if (view.contentDOM) {
        applyHardwareKeyboardAttributes(hardwareKeyboard, view.contentDOM, !isSplitInstance);
      }
    }
    return hardwareKeyboard;
  }

  function toggleHardwareKeyboardMode() {
    return setHardwareKeyboardMode(!hardwareKeyboard);
  }

  function syncDoc(fileId, newContent) {
    if (activeFileId === fileId && view) {
      const cur = view.state.doc.toString();
      if (cur !== newContent) {
        // Calcular diferencia mínima por prefijo/sufijo para evitar re-parsear todo el AST en Lezer
        let prefix = 0;
        const minLen = Math.min(cur.length, newContent.length);
        while (prefix < minLen && cur.charCodeAt(prefix) === newContent.charCodeAt(prefix)) {
          prefix += 1;
        }
        let curEnd = cur.length;
        let nextEnd = newContent.length;
        while (curEnd > prefix && nextEnd > prefix && cur.charCodeAt(curEnd - 1) === newContent.charCodeAt(nextEnd - 1)) {
          curEnd -= 1;
          nextEnd -= 1;
        }
        const insertedSlice = newContent.slice(prefix, nextEnd);
        const delta = insertedSlice.length - (curEnd - prefix);
        const mapPos = (pos) => {
          if (pos <= prefix) return pos;
          if (pos >= curEnd) return Math.max(0, Math.min(newContent.length, pos + delta));
          return Math.min(newContent.length, prefix + insertedSlice.length);
        };
        const prevMain = view.state.selection.main;
        const nextAnchor = mapPos(prevMain.anchor);
        const nextHead = mapPos(prevMain.head);
        const spec = {
          changes: { from: prefix, to: curEnd, insert: insertedSlice },
          selection: { anchor: nextAnchor, head: nextHead }
        };
        if (Transaction?.addToHistory?.of) {
          spec.annotations = Transaction.addToHistory.of(false);
        }
        isSyncingExternal = true;
        try {
          view.dispatch(spec);
        } finally {
          isSyncingExternal = false;
        }
        if (isLiveLintablePath(fileId)) {
          scheduleLiveLint(fileId);
        } else if (errorMarkers.getMarkers(fileId).length > 0) {
          clearErrorMarkers();
        }
      }
    } else {
      const cached = statesByFile.get(fileId);
      if (cached && cached.doc.toString() !== newContent) {
        statesByFile.delete(fileId);
      }
    }
  }

  return {
    openFile,
    clearActiveFile,
    dropFileState,
    purgeViewDocument,
    renameFileStates,
    insertAtCursor,
    replaceSelection,
    replaceEntireDocument,
    addErrorMarker,
    clearErrorMarkers,
    getErrorMarkers,
    goToLine,
    triggerUndo,
    triggerRedo,
    triggerSearch,
    toggleWordWrap,
    isWordWrapEnabled: () => wordWrap,
    stepFontSize,
    getFontSize: () => fontSize,
    toggleMinimap: (force) => minimap?.toggle(force),
    isMinimapVisible: () => (minimap ? minimap.isVisible() : false),
    setThemeMode,
    isLightThemeMode: () => isLightTheme,
    setHardwareKeyboardMode,
    toggleHardwareKeyboardMode,
    isHardwareKeyboardMode: () => hardwareKeyboard,
    getActiveFileId: () => activeFileId,
    getValue: () => (view ? view.state.doc.toString() : ""),
    getCompletions: (prefix) => {
      if (prefix === undefined && view) {
        return resolveCmCompletions(view.state, view.state.selection.main.head, activeLang, {
          limit: 8,
          explicit: true
        }).items;
      }
      const query = prefix ?? "";
      const words = view ? getCachedDocWords(view.state.doc, { immediate: true }) : [];
      return getLanguageCompletions(activeLang, query, words);
    },
    acceptTopCompletion: () => autocompleteBar.acceptCurrent(),
    syncDoc,
    focus: () => view?.focus(),
    destroy() {
      isDestroyed = true;
      cancelLiveLint();
      cancelPendingSelectionEmit();
      editorListenerController?.abort();
      resetDocVocab();
      errorMarkers.destroy();
      if (view && clearErrorEffect) {
        try {
          view.dispatch({ effects: clearErrorEffect.of(null) });
        } catch (_) {
          /* vista ya cerrada */
        }
      }
      autocompleteBar.destroy();
      minimap?.destroy?.();
      if (view) {
        if (view.scrollDOM && scrollHandler && typeof view.scrollDOM.removeEventListener === "function") {
          view.scrollDOM.removeEventListener("scroll", scrollHandler);
          scrollHandler = null;
        }
        try {
          view.destroy();
        } catch (_) {
          /* vista ya destruida */
        }
        view = null;
      }
      statesByFile.clear();
      activeFileId = null;
    }
  };
}

async function loadCodeMirrorModules() {
  let timeoutId = null;
  const loadPromise = Promise.all([
    import("@codemirror/state"),
    import("@codemirror/view"),
    import("@codemirror/language"),
    import("@codemirror/commands"),
    import("@codemirror/search"),
    import("@codemirror/autocomplete"),
    import("@lezer/highlight")
  ]);
  const timeoutPromise = new Promise((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error("Tiempo de espera agotado al cargar módulos CodeMirror 6."));
    }, 8000);
    if (typeof timeoutId?.unref === "function") timeoutId.unref();
  });

  const [
    stateMod,
    viewMod,
    langMod,
    cmdMod,
    searchMod,
    autoMod,
    hiMod
  ] = await Promise.race([loadPromise, timeoutPromise]).finally(() => {
    if (timeoutId) {
      clearTimeout(timeoutId);
      timeoutId = null;
    }
  });

  return {
    EditorState: stateMod.EditorState,
    Compartment: stateMod.Compartment,
    Transaction: stateMod.Transaction ?? null,
    StateEffect: stateMod.StateEffect,
    StateField: stateMod.StateField,
    EditorView: viewMod.EditorView,
    Decoration: viewMod.Decoration,
    keymap: viewMod.keymap,
    lineNumbers: viewMod.lineNumbers,
    highlightActiveLine: viewMod.highlightActiveLine,
    highlightActiveLineGutter: viewMod.highlightActiveLineGutter,
    drawSelection: viewMod.drawSelection,
    syntaxHighlighting: langMod.syntaxHighlighting,
    HighlightStyle: langMod.HighlightStyle,
    foldGutter: langMod.foldGutter,
    foldKeymap: langMod.foldKeymap,
    bracketMatching: langMod.bracketMatching,
    indentOnInput: langMod.indentOnInput,
    indentUnit: langMod.indentUnit,
    defaultKeymap: cmdMod.defaultKeymap,
    history: cmdMod.history,
    historyKeymap: cmdMod.historyKeymap,
    isolateHistory: cmdMod.isolateHistory ?? null,
    indentWithTab: cmdMod.indentWithTab,
    undo: cmdMod.undo,
    redo: cmdMod.redo,
    search: searchMod.search,
    searchKeymap: searchMod.searchKeymap,
    openSearchPanel: searchMod.openSearchPanel,
    autocompletion: autoMod.autocompletion,
    completionKeymap: autoMod.completionKeymap,
    acceptCompletion: autoMod.acceptCompletion,
    closeBrackets: autoMod.closeBrackets,
    closeBracketsKeymap: autoMod.closeBracketsKeymap,
    tags: hiMod.tags
  };
}

function applyFontSize(px) {
  document.documentElement.style.setProperty("--editor-font-size", `${px}px`);
}

function clampFontSize(px) {
  return Math.min(Math.max(Math.round(px), MIN_FONT_SIZE), MAX_FONT_SIZE);
}
