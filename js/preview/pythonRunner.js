/**
 * Generador de vista previa HTML interactiva para scripts Python 3 reales usando Pyodide WebAssembly,
 * con soporte para módulos locales vecinos, entrada `input()` asíncrona sin bloqueos y Mini-REPL.
 */

import { normalizePath } from "../storage/workspaceDb.js";
import {
  getFileExtension,
  escapeHtmlText,
  escapeJsonForInlineScript,
  isIgnoredPreviewPath,
  PYTHON_EXTENSIONS
} from "./previewUtils.js";
import { isSensitivePreviewAssetPath } from "./html/assetResolver.js";

export const PYTHON_FS_SAFE_EXTENSIONS = new Set([
  "py", "pyw", "txt", "csv", "json", "tsv", "md", "ini", "cfg", "yaml", "yml", "sql", "xml"
]);

export const MAX_PYTHON_FS_FILES = 40;
export const MAX_PYTHON_FS_FILE_BYTES = 256 * 1024; // 256 KB por archivo
export const MAX_PYTHON_FS_TOTAL_BYTES = 2 * 1024 * 1024; // 2 MB total

function getUtf8ByteLength(text) {
  const str = String(text || "");
  if (typeof TextEncoder === "function") {
    return new TextEncoder().encode(str).length;
  }
  return str.length;
}

/**
 * Recolecta archivos de texto seguros del proyecto para montarlos en el sistema de archivos
 * virtual de Pyodide, excluyendo rutas sensibles, binarios y respetando límites de tamaño/cantidad.
 */
export function collectPythonProjectFiles(projectFiles = [], entryPath = "", baseFolder = "", limits = {}) {
  if (!Array.isArray(projectFiles) || projectFiles.length === 0) {
    return { modules: [], modPrefixes: [], totalBytes: 0 };
  }
  const maxFiles = Number.isFinite(limits.maxFiles) ? Math.max(0, limits.maxFiles) : MAX_PYTHON_FS_FILES;
  const maxFileBytes = Number.isFinite(limits.maxFileBytes) ? Math.max(0, limits.maxFileBytes) : MAX_PYTHON_FS_FILE_BYTES;
  const maxTotalBytes = Number.isFinite(limits.maxTotalBytes) ? Math.max(0, limits.maxTotalBytes) : MAX_PYTHON_FS_TOTAL_BYTES;

  const cleanEntryPath = normalizePath(entryPath || "");
  const cleanBaseFolder = typeof baseFolder === "string" ? normalizePath(baseFolder) : "";
  const prefix = cleanBaseFolder ? `${cleanBaseFolder}/` : "";

  const seenPaths = new Set();
  const sameFolderPy = [];
  const sameFolderData = [];
  const otherPy = [];
  const otherData = [];

  for (const candidate of projectFiles) {
    if (!candidate || typeof candidate !== "object" || !candidate.path || candidate.isFolder) continue;
    if (candidate.isBinary === true) continue;
    if (candidate.contentLoaded === false || candidate.isLoaded === false) continue;
    if (typeof candidate.content !== "string") continue;

    const cleanPath = normalizePath(candidate.path);
    if (!cleanPath || cleanPath.startsWith("..") || cleanPath === cleanEntryPath) continue;
    if (seenPaths.has(cleanPath)) continue;
    if (isIgnoredPreviewPath(cleanPath)) continue;
    if (isSensitivePreviewAssetPath(cleanPath)) continue;

    const ext = getFileExtension(cleanPath);
    if (!PYTHON_FS_SAFE_EXTENSIONS.has(ext)) continue;

    seenPaths.add(cleanPath);
    const isPy = PYTHON_EXTENSIONS.has(ext);
    const inSameFolder = !prefix || cleanPath.startsWith(prefix);
    const entry = { cleanPath, isPy, inSameFolder, content: candidate.content };

    if (inSameFolder) {
      if (isPy) sameFolderPy.push(entry);
      else sameFolderData.push(entry);
    } else if (isPy) {
      otherPy.push(entry);
    } else {
      otherData.push(entry);
    }
  }

  const prioritized = [...sameFolderPy, ...sameFolderData, ...otherPy, ...otherData];
  const modules = [];
  const modPrefixes = new Set();
  let totalBytes = 0;

  for (const item of prioritized) {
    if (modules.length >= maxFiles) break;
    const bytes = getUtf8ByteLength(item.content);
    if (bytes > maxFileBytes) continue;
    if (totalBytes + bytes > maxTotalBytes) continue;

    const relPath = prefix && item.cleanPath.startsWith(prefix)
      ? item.cleanPath.slice(prefix.length)
      : item.cleanPath;
    if (!relPath || relPath.startsWith("..")) continue;

    totalBytes += bytes;
    const modRecord = { path: relPath, content: item.content };
    if (item.cleanPath !== relPath) {
      modRecord.projectPath = item.cleanPath;
    }
    modules.push(modRecord);

    if (item.isPy) {
      const topMod = relPath.split("/")[0].replace(/\.(py|pyw)$/i, "");
      if (topMod) modPrefixes.add(topMod);
    }
  }

  return { modules, modPrefixes: [...modPrefixes], totalBytes };
}

export function buildStandalonePythonPreview(pyFile, sameFolderFiles = [], baseFolder = "", options = {}) {
  const bridgeNonce = typeof options?.bridgeNonce === "string" ? options.bridgeNonce : "";
  const serializedBridgeNonce = escapeJsonForInlineScript(bridgeNonce);
  const isLegacyString = typeof pyFile === "string";
  const pyPath = isLegacyString
    ? String(typeof sameFolderFiles === "string" && sameFolderFiles ? sameFolderFiles : "main.py")
    : String(pyFile?.path || "main.py");
  const pyShortName = isLegacyString
    ? pyPath.split("/").pop() || "main.py"
    : String(pyFile?.shortName || pyPath.split("/").pop() || "main.py");
  const pyCode = isLegacyString ? pyFile : String(pyFile?.content || "");
  const cleanBaseFolder = typeof baseFolder === "string" ? normalizePath(baseFolder) : "";
  const candidateFiles = Array.isArray(sameFolderFiles) ? sameFolderFiles : [];
  const { modules, modPrefixes } = collectPythonProjectFiles(candidateFiles, pyPath, cleanBaseFolder, options?.fsLimits);

  const pythonBootstrap = [
    "import builtins, gc, json, os, random, sys, time, traceback",
    "_studio_root = '/workspace'",
    "_studio_base = str(globals().get('__studio_base_folder', '') or '').strip('/')",
    "_studio_cwd = os.path.join(_studio_root, _studio_base) if _studio_base else _studio_root",
    "if os.path.isdir(_studio_cwd):",
    "    os.chdir(_studio_cwd)",
    "for _p in (_studio_root, _studio_cwd, '.'):",
    "    if _p and _p not in sys.path:",
    "        sys.path.insert(0, _p)",
    "class _StudioPauseForInput(BaseException):",
    "    def __init__(self, prompt_text):",
    "        self.prompt_text = prompt_text",
    "class _StudioTimeoutError(BaseException):",
    "    pass",
    "for _mod_prefix in json.loads(__studio_mod_prefixes_json):",
    "    for _loaded in list(sys.modules.keys()):",
    "        if _loaded == _mod_prefix or _loaded.startswith(_mod_prefix + '.'):",
    "            sys.modules.pop(_loaded, None)",
    "random.seed(int(__studio_seed))",
    "_inputs = json.loads(__studio_inputs_json)",
    "_idx = 0",
    "def __studio_input(prompt=''):",
    "    global _idx",
    "    texto = str(prompt) if prompt is not None else ''",
    "    if _idx < len(_inputs):",
    "        item = _inputs[_idx]",
    "        _idx += 1",
    "        if item.get('cancelled'):",
    "            print(f'{texto}(cancelado)')",
    "            raise EOFError('Entrada cancelada por el usuario.')",
    "        val = str(item.get('value', ''))",
    "        print(f'{texto}{val}')",
    "        return val",
    "    raise _StudioPauseForInput(texto)",
    "builtins.input = __studio_input",
    "_result = {'status': 'ok'}",
    "global _studio_repl_ns",
    "if '_studio_repl_ns' in globals() and isinstance(globals().get('_studio_repl_ns'), dict):",
    "    globals()['_studio_repl_ns'].clear()",
    "    gc.collect()",
    "_studio_repl_ns = {'__name__': '__main__', '__file__': __studio_entry_name}",
    "_studio_limit_sec = float(globals().get('__studio_exec_limit_sec', 0) or 0)",
    "_studio_trace_n = 0",
    "_studio_start_t = time.monotonic()",
    "def _studio_trace_guard(frame, event, arg):",
    "    global _studio_trace_n",
    "    if event == 'line':",
    "        _studio_trace_n += 1",
    "        if _studio_trace_n >= 2000:",
    "            _studio_trace_n = 0",
    "            if time.monotonic() - _studio_start_t > _studio_limit_sec:",
    "                raise _StudioTimeoutError(f'Ejecución detenida: se superó el límite de {_studio_limit_sec:.0f} s en hilo principal (posible bucle infinito).')",
    "    return _studio_trace_guard",
    "try:",
    "    if _studio_limit_sec > 0:",
    "        sys.settrace(_studio_trace_guard)",
    "    exec(compile(__studio_entry_code, __studio_entry_name, 'exec'), _studio_repl_ns)",
    "except _StudioPauseForInput as _pause:",
    "    _result = {'status': 'need_input', 'prompt': _pause.prompt_text}",
    "except _StudioTimeoutError as _texc:",
    "    _result = {'status': 'error'}",
    "    print(str(_texc), file=sys.stderr)",
    "except SystemExit as _sysexc:",
    "    _code = _sysexc.code",
    "    if _code is not None and _code != 0:",
    "        _result = {'status': 'error'}",
    "        print(f'SystemExit: {_code}', file=sys.stderr)",
    "except Exception as _exc:",
    "    _result = {'status': 'error'}",
    "    _tb = traceback.extract_tb(_exc.__traceback__)",
    "    _clean = [f for f in _tb if f.filename == __studio_entry_name or not f.filename.startswith('<')]",
    "    _lines = ['Traceback (most recent call last):']",
    "    for _f in _clean:",
    "        _lines.append(f'  Archivo \"{_f.filename}\", línea {_f.lineno}, en {_f.name}')",
    "    _lines.extend([l.rstrip('\\n') for l in traceback.format_exception_only(type(_exc), _exc)])",
    "    print('\\n'.join(_lines), file=sys.stderr)",
    "finally:",
    "    if _studio_limit_sec > 0:",
    "        sys.settrace(None)",
    "    sys.stdout.flush()",
    "    sys.stderr.flush()",
    "json.dumps(_result)"
  ].join("\n");

  const payloadJson = escapeJsonForInlineScript({
    entryName: pyShortName,
    entryPath: pyPath,
    baseFolder: cleanBaseFolder,
    code: pyCode,
    modules,
    modPrefixes,
    bootstrap: pythonBootstrap
  });

  const safePathLabel = escapeHtmlText(pyPath);

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://cdn.jsdelivr.net blob:; connect-src https://cdn.jsdelivr.net blob: data:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; object-src 'none'; form-action 'none';">
  <link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>
  <style>
    :root {
      --bg: oklch(15% 0.011 255);
      --card: oklch(20.5% 0.014 255);
      --surface-input: oklch(16.5% 0.012 255);
      --border: oklch(33% 0.016 255 / 0.65);
      --ink: oklch(94.5% 0.007 255);
      --muted: oklch(67% 0.014 255);
      --accent: oklch(74% 0.13 252);
      --accent-solid: oklch(52% 0.165 252);
      --accent-ink: oklch(98% 0.005 252);
      --ok: oklch(66% 0.14 152);
      --warn: oklch(74% 0.14 75);
      --err: oklch(62% 0.18 25);
      --font-ui: system-ui, -apple-system, sans-serif;
      --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 20px;
      background: var(--bg);
      color: var(--ink);
      font-family: var(--font-ui);
    }
    .py-runner-card {
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--card);
      overflow: hidden;
    }
    .py-runner-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 14px;
      border-bottom: 1px solid var(--border);
      font-size: 13px;
    }
    .py-runner-file {
      font-family: var(--font-mono);
      color: var(--accent);
      font-weight: 500;
    }
    .py-runner-status {
      color: var(--warn);
      font-size: 12px;
    }
    .py-runner-output {
      padding: 12px 14px;
      font-family: var(--font-mono);
      font-size: 13px;
      line-height: 1.6;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .py-line {
      white-space: pre-wrap;
      word-break: break-word;
      padding: 4px 8px;
      border-radius: 4px;
      background: var(--surface-input);
    }
    .py-line-warn { color: var(--warn); }
    .py-line-error { color: var(--err); }
    .py-empty { color: var(--muted); font-style: italic; }
    .py-input-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      padding: 10px 14px;
      border-top: 1px solid var(--border);
      background: var(--surface-input);
    }
    .py-input-bar[hidden] { display: none; }
    .py-input-prompt {
      font-family: var(--font-mono);
      font-size: 13px;
      color: var(--accent);
      font-weight: 500;
    }
    .py-input-field {
      flex: 1;
      min-width: 160px;
      min-height: 36px;
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--ink);
      font-family: var(--font-mono);
      font-size: 16px;
    }
    .py-input-field:focus {
      outline: 2px solid var(--accent);
      outline-offset: 1px;
    }
    .py-btn {
      min-height: 36px;
      padding: 6px 12px;
      border-radius: 6px;
      border: 1px solid var(--border);
      background: var(--card);
      color: var(--ink);
      font-family: var(--font-ui);
      font-size: 13px;
      font-weight: 500;
      cursor: pointer;
    }
    .py-btn-primary {
      background: var(--accent-solid);
      border-color: var(--accent-solid);
      color: var(--accent-ink);
    }
    .py-runner-controls {
      display: inline-flex;
      align-items: center;
      gap: 10px;
    }
    .py-btn-stop {
      min-height: 30px;
      padding: 4px 12px;
      border-color: var(--err);
      color: var(--err);
    }
    .py-btn-stop[hidden] { display: none; }
  </style>
</head>
<body>
  <section class="py-runner-card">
    <div class="py-runner-head">
      <span class="py-runner-file">${safePathLabel}</span>
      <span class="py-runner-controls">
        <span id="__py_status" class="py-runner-status">Iniciando motor Python 3 (WebAssembly)…</span>
        <button type="button" id="__py_stop" class="py-btn py-btn-stop" hidden>Detener</button>
      </span>
    </div>
    <div id="__py_screen_log" class="py-runner-output"></div>
    <form id="__py_input_form" class="py-input-bar" hidden>
      <label id="__py_input_prompt" for="__py_input_field" class="py-input-prompt">input():</label>
      <input id="__py_input_field" type="text" class="py-input-field" autocomplete="off" spellcheck="false" placeholder="Escribí un valor y tocá Enviar…">
      <button type="button" id="__py_input_submit" class="py-btn py-btn-primary">Enviar</button>
      <button type="button" id="__py_input_cancel" class="py-btn">Cancelar</button>
    </form>
  </section>

  <script id="__py_payload" type="application/json">${payloadJson}</script>
  <script id="__py_runner_src" type="text/plain">
    var PYODIDE_URL = "https://cdn.jsdelivr.net/pyodide/v0.27.3/full/";
    var pyodide = null;
    var loading = null;
    var filesWritten = false;
    var runnerDisposed = false;
    var loadGen = 0;
    var isMainThread = Boolean(self.__studioMainThread);
    var MAIN_THREAD_LIMIT_SEC = 5;
    function send(msg) { if (!runnerDisposed) self.postMessage(msg); }
    function ensurePyodide() {
      if (runnerDisposed) return Promise.resolve(null);
      if (pyodide) return Promise.resolve(pyodide);
      if (!loading) {
        var startGen = loadGen;
        send({ type: "status", text: "loading" });
        loading = (async function () {
          var lastErr = null;
          for (var attempt = 1; attempt <= 2; attempt += 1) {
            if (runnerDisposed || startGen !== loadGen) return null;
            try {
              await __loadScript(PYODIDE_URL + "pyodide.js");
              if (runnerDisposed || startGen !== loadGen) return null;
              var py = await loadPyodide({ indexURL: PYODIDE_URL });
              if (runnerDisposed || startGen !== loadGen) {
                try { py.runPython("import gc; gc.collect()"); } catch (_) {}
                return null;
              }
              py.setStdout({ batched: function (line) { send({ type: "out", level: "log", text: line }); } });
              py.setStderr({ batched: function (line) { send({ type: "out", level: "error", text: line }); } });
              pyodide = py;
              return py;
            } catch (err) {
              if (runnerDisposed || startGen !== loadGen) return null;
              lastErr = err;
              if (attempt < 2) {
                send({ type: "status", text: "loading" });
                await new Promise(function (r) { setTimeout(r, 600); });
              }
            }
          }
          if (startGen === loadGen) loading = null;
          if (runnerDisposed || startGen !== loadGen) return null;
          throw lastErr;
        })();
      }
      return loading;
    }
    var WORKSPACE_ROOT = "/workspace";
    function ensureDir(FS, dirPath) {
      if (!dirPath || dirPath === "/") return;
      if (typeof FS.mkdirTree === "function") {
        try { FS.mkdirTree(dirPath); return; } catch (_) {}
      }
      var isAbs = dirPath.charAt(0) === "/";
      var parts = dirPath.split("/").filter(Boolean);
      var current = "";
      for (var i = 0; i < parts.length; i += 1) {
        current = current ? current + "/" + parts[i] : (isAbs ? "/" + parts[i] : parts[i]);
        try { FS.mkdir(current); } catch (_) {}
      }
    }
    function ensureParentDirs(FS, filePath) {
      var idx = filePath.lastIndexOf("/");
      if (idx > 0) {
        ensureDir(FS, filePath.slice(0, idx));
      }
    }
    function writeFiles(py, job) {
      ensureDir(py.FS, WORKSPACE_ROOT);
      var baseFolder = typeof job.baseFolder === "string" ? job.baseFolder.replace(/^\\/+|\\/+$/g, "") : "";
      var workDir = baseFolder ? WORKSPACE_ROOT + "/" + baseFolder : WORKSPACE_ROOT;
      ensureDir(py.FS, workDir);
      var entrySource = typeof job.entryCode === "string" ? job.entryCode : job.code;
      if (typeof entrySource === "string") {
        var rawEntryRel = job.entryPath ? String(job.entryPath).replace(/\\\\/g, "/").replace(/^\\/+/, "") : (job.entryName || "main.py");
        var entrySegs = rawEntryRel.split("/").filter(Boolean);
        var hasUnsafeEntrySeg = entrySegs.length === 0 || entrySegs.some(function (seg) { return seg === "." || seg === ".."; });
        var safeEntryFallback = String(job.entryName || "main.py").replace(/\\\\/g, "/").split("/").pop() || "main.py";
        if (safeEntryFallback === "." || safeEntryFallback === "..") safeEntryFallback = "main.py";
        var entryRelPath = hasUnsafeEntrySeg ? safeEntryFallback : entrySegs.join("/");
        var entryAbsPath = WORKSPACE_ROOT + "/" + entryRelPath;
        ensureParentDirs(py.FS, entryAbsPath);
        try { py.FS.writeFile(entryAbsPath, entrySource, { encoding: "utf8" }); } catch (_) {}
      }
      var mods = Array.isArray(job.modules) ? job.modules : [];
      for (var i = 0; i < mods.length; i += 1) {
        var mod = mods[i];
        if (!mod || typeof mod.content !== "string") continue;
        var rel = String(mod.projectPath || mod.path || "").replace(/\\\\/g, "/").replace(/^\\/+/, "");
        var relSegs = rel ? rel.split("/").filter(Boolean) : [];
        if (relSegs.length === 0 || relSegs.some(function (seg) { return seg === "." || seg === ".."; })) continue;
        rel = relSegs.join("/");
        var absPath = WORKSPACE_ROOT + "/" + rel;
        ensureParentDirs(py.FS, absPath);
        try { py.FS.writeFile(absPath, mod.content, { encoding: "utf8" }); } catch (_) {}
      }
      filesWritten = true;
    }
    self.onmessage = async function (event) {
      var job = event.data;
      if (!job) return;
      if (job.type === "dispose") {
        runnerDisposed = true;
        loadGen += 1;
        if (pyodide) {
          try {
            pyodide.runPython("import gc\\nif '_studio_repl_ns' in globals() and isinstance(_studio_repl_ns, dict): _studio_repl_ns.clear()\\ngc.collect()");
          } catch (_) {}
        }
        pyodide = null;
        loading = null;
        filesWritten = false;
        return;
      }
      if (runnerDisposed) return;
      var jobGen = loadGen;
      if (job.type === "eval") {
        try {
          var pyEval = await ensurePyodide();
          if (runnerDisposed || jobGen !== loadGen || !pyEval) return;
          send({ type: "status", text: "running" });
          if (!filesWritten && Array.isArray(job.modules)) writeFiles(pyEval, job);
          if (job.entryName) pyEval.globals.set("__studio_entry_name", String(job.entryName));
          pyEval.globals.set("__studio_base_folder", String(job.baseFolder || ""));
          pyEval.globals.set("__studio_exec_limit_sec", isMainThread ? MAIN_THREAD_LIMIT_SEC : 0);
          pyEval.globals.set("__studio_eval_code", String(job.code || ""));
          var evalScript = [
            "import builtins, json, os, sys, time, traceback",
            "_studio_root = '/workspace'",
            "_studio_base = str(globals().get('__studio_base_folder', '') or '').strip('/')",
            "_studio_cwd = os.path.join(_studio_root, _studio_base) if _studio_base else _studio_root",
            "if os.path.isdir(_studio_cwd):",
            "    os.chdir(_studio_cwd)",
            "for _p in (_studio_root, _studio_cwd, '.'):",
            "    if _p and _p not in sys.path:",
            "        sys.path.insert(0, _p)",
            "if '_studio_repl_ns' not in globals() or not isinstance(globals().get('_studio_repl_ns'), dict):",
            "    _studio_repl_ns = {'__name__': '__main__', '__file__': globals().get('__studio_entry_name', '<repl>')}",
            "if '__studio_input' not in globals():",
            "    def _studio_repl_no_input(prompt=''):",
            "        raise EOFError('input() requiere reiniciar el script con Recargar.')",
            "    builtins.input = _studio_repl_no_input",
            "_er = {'status': 'ok'}",
            "_repl_limit_sec = float(globals().get('__studio_exec_limit_sec', 0) or 0)",
            "_repl_trace_n = 0",
            "_repl_start_t = time.monotonic()",
            "class _ReplTimeoutError(BaseException):",
            "    pass",
            "def _repl_trace_guard(frame, event, arg):",
            "    global _repl_trace_n",
            "    if event == 'line':",
            "        _repl_trace_n += 1",
            "        if _repl_trace_n >= 2000:",
            "            _repl_trace_n = 0",
            "            if time.monotonic() - _repl_start_t > _repl_limit_sec:",
            "                raise _ReplTimeoutError(f'REPL detenido: se superó el límite de {_repl_limit_sec:.0f} s en hilo principal.')",
            "    return _repl_trace_guard",
            "try:",
            "    if _repl_limit_sec > 0:",
            "        sys.settrace(_repl_trace_guard)",
            "    _v = eval(compile(__studio_eval_code, '<repl>', 'eval'), _studio_repl_ns)",
            "    if _v is not None:",
            "        print(repr(_v))",
            "except _ReplTimeoutError as _texc:",
            "    _er = {'status': 'error'}",
            "    print(str(_texc), file=sys.stderr)",
            "except SystemExit:",
            "    pass",
            "except SyntaxError:",
            "    try:",
            "        exec(compile(__studio_eval_code, '<repl>', 'exec'), _studio_repl_ns)",
            "    except _ReplTimeoutError as _texc:",
            "        _er = {'status': 'error'}",
            "        print(str(_texc), file=sys.stderr)",
            "    except SystemExit:",
            "        pass",
            "    except Exception as _ex:",
            "        _er = {'status': 'error'}",
            "        print(''.join(traceback.format_exception_only(type(_ex), _ex)).rstrip(), file=sys.stderr)",
            "except Exception as _ex:",
            "    _er = {'status': 'error'}",
            "    print(''.join(traceback.format_exception_only(type(_ex), _ex)).rstrip(), file=sys.stderr)",
            "finally:",
            "    if _repl_limit_sec > 0:",
            "        sys.settrace(None)",
            "    sys.stdout.flush()",
            "    sys.stderr.flush()",
            "json.dumps(_er)"
          ].join("\\n");
          var evalRaw = await pyEval.runPythonAsync(evalScript);
          send({ type: "eval_done", outcome: JSON.parse(String(evalRaw || '{"status":"ok"}')) });
        } catch (err) {
          send({ type: "out", level: "error", text: err && err.message ? String(err.message) : String(err) });
          send({ type: "eval_done", outcome: { status: "error" } });
        }
        return;
      }
      if (job.type !== "run") return;
      try {
        var py = await ensurePyodide();
        if (runnerDisposed || jobGen !== loadGen || !py) return;
        send({ type: "status", text: "running" });
        if (!filesWritten) {
          writeFiles(py, job);
        }
        py.globals.set("__studio_entry_name", job.entryName);
        py.globals.set("__studio_entry_code", job.code);
        py.globals.set("__studio_base_folder", String(job.baseFolder || ""));
        py.globals.set("__studio_seed", job.seed);
        py.globals.set("__studio_inputs_json", JSON.stringify(job.inputs));
        py.globals.set("__studio_mod_prefixes_json", JSON.stringify(job.modPrefixes));
        py.globals.set("__studio_exec_limit_sec", isMainThread ? MAIN_THREAD_LIMIT_SEC : 0);
        var raw = await py.runPythonAsync(job.bootstrap);
        if (runnerDisposed || jobGen !== loadGen) return;
        send({ type: "result", outcome: JSON.parse(String(raw || '{"status":"ok"}')) });
      } catch (err) {
        if (runnerDisposed || jobGen !== loadGen) return;
        send({ type: "fatal", message: err && err.message ? String(err.message) : String(err) });
      }
    };
  </script>
  <script>
    (function () {
      var statusEl = document.getElementById("__py_status");
      var stopBtn = document.getElementById("__py_stop");
      var screenBox = document.getElementById("__py_screen_log");
      var inputForm = document.getElementById("__py_input_form");
      var inputPromptEl = document.getElementById("__py_input_prompt");
      var inputField = document.getElementById("__py_input_field");
      var submitBtn = document.getElementById("__py_input_submit");
      var cancelBtn = document.getElementById("__py_input_cancel");
      var payload = JSON.parse(document.getElementById("__py_payload").textContent);
      var runnerSrc = document.getElementById("__py_runner_src").textContent;

      var sessionSeed = Math.floor(Math.random() * 1000000000);
      var bridgeNonce = ${serializedBridgeNonce};
      var channelPort = null;
      var earlyBuffer = [];
      var MAX_EARLY_BUFFER = 200;
      var supportsMessageChannel = typeof MessageChannel === "function";
      var isDisposed = false;
      var submittedInputs = [];
      var MAX_INPUT_STEPS = 200;
      var WORKER_IDLE_TTL_MS = 120000;
      var runner = null;
      var running = false;
      var runStartedAt = 0;
      var ticker = 0;
      var idleTimer = 0;
      var emitRaf = 0;
      var pendingScreenRows = [];
      var sawWorkerMessage = false;
      var stoppedByUser = false;
      var mainThreadWarned = false;
      var lastJobMode = "run";
      var pendingEvalCode = "";

      function cloneCleanPayload(payload) {
        if (!payload || typeof payload !== "object") return payload;
        var copy = {};
        var keys = Object.keys(payload);
        for (var i = 0; i < keys.length; i += 1) {
          var k = keys[i];
          if (k !== "nonce") {
            copy[k] = payload[k];
          }
        }
        return copy;
      }

      function closeChannelPort() {
        if (channelPort) {
          try { channelPort.onmessage = null; } catch (_) {}
          try {
            if (typeof channelPort.close === "function") {
              channelPort.close();
            }
          } catch (_) {}
          channelPort = null;
        }
        earlyBuffer = [];
      }

      function postToParent(payload) {
        if (isDisposed) return;
        if (channelPort) {
          try {
            channelPort.postMessage(cloneCleanPayload(payload));
          } catch (_) {}
          return;
        }
        if (supportsMessageChannel && bridgeNonce && payload && !payload.action && payload.level !== "error" && payload.level !== "warn") {
          if (earlyBuffer.length < MAX_EARLY_BUFFER) {
            earlyBuffer.push(cloneCleanPayload(payload));
          }
          return;
        }
        var outPayload = cloneCleanPayload(payload);
        if (bridgeNonce && outPayload && typeof outPayload === "object") {
          outPayload.nonce = bridgeNonce;
        }
        try {
          if (typeof parent !== "undefined" && parent && typeof parent.postMessage === "function") {
            parent.postMessage(outPayload, "*");
          }
        } catch (_) {
          /* iframe sin parent accesible */
        }
      }

      function cancelEmitRaf() {
        if (emitRaf) {
          if (typeof window.cancelAnimationFrame === "function") {
            window.cancelAnimationFrame(emitRaf);
          } else {
            window.clearTimeout(emitRaf);
          }
          emitRaf = 0;
        }
      }

      function flushScreenQueue() {
        emitRaf = 0;
        if (!screenBox || pendingScreenRows.length === 0) return;
        var batch = pendingScreenRows;
        pendingScreenRows = [];
        if (batch.length > MAX_SCREEN_LINES) {
          batch = batch.slice(batch.length - MAX_SCREEN_LINES);
        }
        var frag = typeof document.createDocumentFragment === "function"
          ? document.createDocumentFragment()
          : null;
        for (var i = 0; i < batch.length; i += 1) {
          var entry = batch[i];
          var row = document.createElement("div");
          row.className = entry.level === "error"
            ? "py-line py-line-error"
            : entry.level === "warn"
              ? "py-line py-line-warn"
              : "py-line";
          row.textContent = entry.text;
          (frag || screenBox).appendChild(row);
        }
        if (frag) {
          screenBox.appendChild(frag);
        }
        while (screenBox.children.length > MAX_SCREEN_LINES) {
          screenBox.removeChild(screenBox.firstChild);
        }
      }

      function clearIdleTimer() {
        if (idleTimer) {
          window.clearTimeout(idleTimer);
          idleTimer = 0;
        }
      }

      function terminateIdleWorker() {
        clearIdleTimer();
        if (!running && runner && runner.canStop) {
          try { runner.stop(); } catch (_) {}
          runner = null;
        }
      }

      function scheduleIdleShutdown() {
        clearIdleTimer();
        if (running || !runner || !runner.canStop) return;
        if (typeof document !== "undefined" && document.hidden) {
          terminateIdleWorker();
          return;
        }
        idleTimer = window.setTimeout(function () {
          idleTimer = 0;
          terminateIdleWorker();
        }, WORKER_IDLE_TTL_MS);
      }

      var MAX_SCREEN_LINES = 2000;
      var MAX_PARENT_LINES = 400;
      var MAX_PARENT_CHARS = 128 * 1024;
      var MAX_PARENT_SINGLE_LINE = 4096;
      var parentLinesSent = 0;
      var parentCharsSent = 0;
      var parentBudgetNotified = false;

      function resetParentOutputBudget() {
        parentLinesSent = 0;
        parentCharsSent = 0;
        parentBudgetNotified = false;
      }

      function clearOutputs() {
        cancelEmitRaf();
        pendingScreenRows = [];
        resetParentOutputBudget();
        if (screenBox) screenBox.innerHTML = "";
        postToParent({ source: "studio-ide-preview", action: "clear" });
      }

      function emit(level, text) {
        var msg = String(text == null ? "" : text);
        var clippedForParent = msg.length > MAX_PARENT_SINGLE_LINE
          ? msg.slice(0, MAX_PARENT_SINGLE_LINE) + "… [truncado]"
          : msg;
        if (parentLinesSent < MAX_PARENT_LINES && parentCharsSent + clippedForParent.length <= MAX_PARENT_CHARS) {
          parentLinesSent += 1;
          parentCharsSent += clippedForParent.length;
          postToParent({ source: "studio-ide-preview", level: level, text: clippedForParent });
        } else if (!parentBudgetNotified) {
          parentBudgetNotified = true;
          postToParent({
            source: "studio-ide-preview",
            level: "warn",
            text: "Salida extensa truncada en la consola del IDE para proteger el rendimiento."
          });
        }
        if (screenBox) {
          pendingScreenRows.push({ level: level, text: msg });
          if (pendingScreenRows.length > MAX_SCREEN_LINES * 2) {
            pendingScreenRows = pendingScreenRows.slice(pendingScreenRows.length - MAX_SCREEN_LINES);
          }
          if (!emitRaf) {
            if (typeof window.requestAnimationFrame === "function") {
              emitRaf = window.requestAnimationFrame(flushScreenQueue);
            } else {
              emitRaf = window.setTimeout(flushScreenQueue, 16);
            }
          }
        }
      }

      function setStatus(label, colorVar) {
        if (!statusEl) return;
        statusEl.textContent = label;
        statusEl.style.color = colorVar;
      }

      var tickerActive = false;

      function stopTicker() {
        if (ticker) {
          window.clearInterval(ticker);
          ticker = 0;
        }
      }

      function startTicker() {
        stopTicker();
        if (!running || !tickerActive) return;
        if (typeof document !== "undefined" && document.hidden) return;
        ticker = window.setInterval(function () {
          if (typeof document !== "undefined" && document.hidden) {
            stopTicker();
            return;
          }
          var secs = Math.floor((Date.now() - runStartedAt) / 1000);
          if (secs >= 1) {
            var canStopNow = Boolean(runner && runner.canStop);
            if (!canStopNow) {
              setStatus("Ejecutando en hilo principal… " + secs + " s (límite de seguridad 5 s)", "var(--warn)");
            } else {
              setStatus(
                secs >= 5
                  ? "Ejecutando… " + secs + " s (¿bucle infinito? Tocá Detener)"
                  : "Ejecutando… " + secs + " s",
                secs >= 5 ? "var(--warn)" : "var(--accent)"
              );
            }
          }
        }, 1000);
      }

      function setRunning(next) {
        running = next;
        if (next) {
          clearIdleTimer();
        } else {
          tickerActive = false;
          stopTicker();
          scheduleIdleShutdown();
        }
        if (stopBtn) stopBtn.hidden = !(next && runner && runner.canStop);
      }

      function loadScriptTag(url) {
        if (typeof self.loadPyodide === "function") {
          return Promise.resolve();
        }
        return new Promise(function (resolve, reject) {
          var prev = document.querySelector('script[data-py-loader="1"]');
          if (prev) {
            try { prev.remove(); } catch (_) {}
          }
          var s = document.createElement("script");
          s.dataset.pyLoader = "1";
          s.src = url;
          s.onload = function () { resolve(); };
          s.onerror = function () {
            try { s.remove(); } catch (_) { /* nodo ya removido */ }
            reject(new Error("No se pudo descargar el motor Python 3 (Pyodide). Conectate a internet al menos una vez para almacenarlo en caché."));
          };
          document.head.appendChild(s);
        });
      }

      function createMainThreadRunner() {
        var disposed = false;
        var fakeSelf = {
          __studioMainThread: true,
          postMessage: function (msg) {
            if (disposed) return;
            window.setTimeout(function () { if (!disposed) handle(msg); }, 0);
          },
          onmessage: null
        };
        new Function("self", "__loadScript", runnerSrc)(fakeSelf, loadScriptTag);
        if (!mainThreadWarned) {
          mainThreadWarned = true;
          emit("warn", "Web Worker no disponible: Python corre en el hilo principal (sin botón Detener; límite de 5 s para bucles).");
        }
        return {
          canStop: false,
          post: function (msg) {
            if (!disposed && typeof fakeSelf.onmessage === "function") {
              fakeSelf.onmessage({ data: msg });
            }
          },
          stop: function () {
            if (disposed) return;
            disposed = true;
            try {
              if (typeof fakeSelf.onmessage === "function") {
                fakeSelf.onmessage({ data: { type: "dispose" } });
              }
            } catch (_) {}
            fakeSelf.onmessage = null;
          }
        };
      }

      function postEvalJob(code) {
        lastJobMode = "eval";
        pendingEvalCode = code;
        if (!runner) {
          runner = createRunner();
          if (stoppedByUser) {
            stoppedByUser = false;
            emit("warn", "Se inició una sesión REPL limpia tras detener la ejecución anterior.");
          }
        }
        setRunning(true);
        runner.post({
          type: "eval",
          code: code,
          entryCode: payload.code,
          entryName: payload.entryName,
          entryPath: payload.entryPath,
          baseFolder: payload.baseFolder,
          modules: payload.modules
        });
      }

      function createRunner() {
        var blobUrl = null;
        var revoked = false;
        function revokeBlobUrl() {
          if (!revoked && blobUrl) {
            revoked = true;
            try { URL.revokeObjectURL(blobUrl); } catch (_) { /* noop */ }
          }
        }
        try {
          var prefix = "var __loadScript = function (url) { importScripts(url); return Promise.resolve(); };\\n";
          blobUrl = URL.createObjectURL(new Blob([prefix + runnerSrc], { type: "text/javascript" }));
          var worker = new Worker(blobUrl);
          var r = {
            canStop: true,
            post: function (msg) { worker.postMessage(msg); },
            stop: function () {
              worker.onmessage = null;
              worker.onerror = null;
              revokeBlobUrl();
              try { worker.terminate(); } catch (_) {}
            }
          };
          worker.onmessage = function (event) {
            sawWorkerMessage = true;
            revokeBlobUrl();
            handle(event.data);
          };
          worker.onerror = function (event) {
            if (event && event.preventDefault) event.preventDefault();
            if (!sawWorkerMessage && runner === r) {
              r.stop();
              runner = createMainThreadRunner();
              if (lastJobMode === "eval" && pendingEvalCode) {
                postEvalJob(pendingEvalCode);
              } else {
                executePass();
              }
              return;
            }
            if (runner === r) {
              r.stop();
              runner = null;
            }
            handle({ type: "fatal", message: event && event.message ? event.message : "Error en el motor Python." });
          };
          return r;
        } catch (_) {
          revokeBlobUrl();
          return createMainThreadRunner();
        }
      }

      function handle(msg) {
        if (isDisposed || !msg) return;
        if (msg.type === "out") {
          emit(msg.level, msg.text);
          return;
        }
        if (msg.type === "status") {
          if (msg.text === "loading") {
            tickerActive = false;
            stopTicker();
            setStatus("Iniciando motor Python 3 (WebAssembly)…", "var(--warn)");
          }
          if (msg.text === "running") {
            setStatus("Ejecutando script…", "var(--accent)");
            runStartedAt = Date.now();
            tickerActive = true;
            startTicker();
          }
          return;
        }
        if (msg.type === "fatal") {
          pendingEvalCode = "";
          setRunning(false);
          setStatus("Error al iniciar Python", "var(--err)");
          emit("error", msg.message);
          return;
        }
        if (msg.type === "eval_done") {
          pendingEvalCode = "";
          setRunning(false);
          var evalOutcome = msg.outcome || { status: "ok" };
          if (evalOutcome.status === "error") {
            setStatus("Error en REPL", "var(--err)");
          } else {
            setStatus(runner && !runner.canStop ? "Listo (REPL · hilo principal)" : "Listo (REPL)", "var(--ok)");
          }
          return;
        }
        if (msg.type === "result") {
          setRunning(false);
          var outcome = msg.outcome || { status: "ok" };
          if (outcome.status === "need_input") {
            setStatus("Esperando entrada en consola…", "var(--warn)");
            if (inputPromptEl) inputPromptEl.textContent = outcome.prompt || "Entrada (input):";
            if (inputForm && inputField) {
              inputField.value = "";
              inputForm.hidden = false;
              inputField.focus();
            }
            return;
          }
          if (outcome.status === "error") {
            setStatus("Error en ejecución", "var(--err)");
          } else {
            setStatus(runner && !runner.canStop ? "Ejecutado correctamente (hilo principal)" : "Ejecutado correctamente", "var(--ok)");
            flushScreenQueue();
            if (screenBox && screenBox.children.length === 0) {
              var note = document.createElement("div");
              note.className = "py-empty";
              note.textContent = "El script Python finalizó sin errores. Usá print(...) para mostrar resultados acá.";
              screenBox.appendChild(note);
            }
          }
        }
      }

      function executePass() {
        lastJobMode = "run";
        pendingEvalCode = "";
        stoppedByUser = false;
        if (inputForm) inputForm.hidden = true;
        if (submittedInputs.length > MAX_INPUT_STEPS) {
          emit("error", "Se superó el límite de 200 lecturas input() consecutivas.");
          setStatus("Detenido por límite de entradas", "var(--err)");
          return;
        }
        if (!runner) runner = createRunner();
        clearOutputs();
        setRunning(true);
        runner.post({
          type: "run",
          entryName: payload.entryName,
          entryPath: payload.entryPath,
          baseFolder: payload.baseFolder,
          code: payload.code,
          modules: payload.modules,
          modPrefixes: payload.modPrefixes,
          bootstrap: payload.bootstrap,
          inputs: submittedInputs,
          seed: sessionSeed
        });
      }

      if (stopBtn) {
        stopBtn.addEventListener("click", function () {
          if (!running || !runner || !runner.canStop) return;
          runner.stop();
          runner = null;
          pendingEvalCode = "";
          stoppedByUser = true;
          setRunning(false);
          if (inputForm) inputForm.hidden = true;
          setStatus("Ejecución detenida", "var(--err)");
          emit("error", "Ejecución detenida por el usuario. Tocá Recargar para volver a ejecutar o usá el REPL.");
        });
      }

      function submitUserInput() {
        if (running) return;
        submittedInputs.push({ value: inputField ? inputField.value : "" });
        executePass();
      }

      if (inputForm) {
        inputForm.addEventListener("submit", function (ev) {
          ev.preventDefault();
          submitUserInput();
        });
      }

      if (submitBtn) {
        submitBtn.addEventListener("click", function () {
          submitUserInput();
        });
      }

      if (inputField) {
        inputField.addEventListener("keydown", function (ev) {
          if (ev.key === "Enter") {
            ev.preventDefault();
            submitUserInput();
          }
        });
      }

      if (cancelBtn) {
        cancelBtn.addEventListener("click", function () {
          if (running) return;
          submittedInputs.push({ cancelled: true });
          executePass();
        });
      }

      function handleReplCommand(d) {
        if (!d || typeof d !== "object") return;
        if (d.source !== "studio-ide-repl" && d.source !== "studio-ide-host") return;
        if (d.action === "dispose") {
          disposePythonRunner();
          return;
        }
        if (d.source !== "studio-ide-repl") return;
        if (d.action !== "eval") return;
        if (isDisposed) return;
        var code = String(d.code || "").trim();
        if (!code) return;
        emit("log", ">>> " + code);
        if (running) {
          emit("error", "Esperá a que termine la ejecución actual antes de evaluar en el REPL.");
          return;
        }
        postEvalJob(code);
      }

      window.addEventListener("message", function (ev) {
        var d = ev && ev.data;
        if (!d || typeof d !== "object") return;
        var hostWin = typeof window !== "undefined" && window.parent ? window.parent : (typeof parent !== "undefined" ? parent : null);
        if (!hostWin || ev.source !== hostWin) return;
        if (d.source === "studio-ide-host" && d.action === "init-channel") {
          if (isDisposed || !bridgeNonce || typeof d.nonce !== "string" || d.nonce !== bridgeNonce) return;
          if (!ev.ports || !ev.ports[0]) return;
          channelPort = ev.ports[0];
          bridgeNonce = "";
          channelPort.onmessage = function (portEv) {
            var pd = portEv && portEv.data;
            if (!pd || typeof pd !== "object") return;
            handleReplCommand(pd);
          };
          if (typeof channelPort.start === "function") {
            try { channelPort.start(); } catch (_) {}
          }
          while (earlyBuffer.length > 0) {
            var buffered = earlyBuffer.shift();
            try {
              channelPort.postMessage(buffered);
            } catch (_) {}
          }
          try {
            channelPort.postMessage({ source: "studio-ide-preview", action: "channel-ready" });
          } catch (_) {}
          return;
        }
        if (channelPort) return;
        if (d.source !== "studio-ide-repl") return;
        if (!bridgeNonce || typeof d.nonce !== "string" || d.nonce !== bridgeNonce) return;
        handleReplCommand(d);
      });

      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", function () {
          if (document.hidden) {
            stopTicker();
            if (!running && runner && runner.canStop) {
              terminateIdleWorker();
            }
          } else if (running && tickerActive) {
            startTicker();
          }
        });
      }

      function disposePythonRunner() {
        if (isDisposed) return;
        isDisposed = true;
        bridgeNonce = "";
        closeChannelPort();
        tickerActive = false;
        stopTicker();
        clearIdleTimer();
        cancelEmitRaf();
        pendingScreenRows = [];
        if (runner) {
          try { runner.stop(); } catch (_) {}
          runner = null;
        }
      }
      window.addEventListener("pagehide", disposePythonRunner);

      executePass();
    })();
  </script>
</body>
</html>`;
}

export const buildPythonPreviewHtml = buildStandalonePythonPreview;
