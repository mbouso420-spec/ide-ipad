/**
 * Cliente de compilación y ejecución remota (Wandbox) / local offline (Clang WASM Worker)
 * para C, C++, Rust, Go, Java, C# y TypeScript.
 */

import {
  C_EXTENSIONS,
  CPP_EXTENSIONS,
  RUST_EXTENSIONS,
  GO_EXTENSIONS,
  JAVA_EXTENSIONS,
  CSHARP_EXTENSIONS,
  TS_EXTENSIONS,
  getFileExtension,
  getParentFolder,
  normalizePath,
  sanitizeVirtualSourcePath
} from "../previewUtils.js";
import { createAbortError } from "../../net/networkErrors.js";
import { hashFnv1a } from "../../utils/encoding.js";
import { hasMainFunction } from "./cInputGuard.js";

const C_SOURCE_EXTENSIONS = new Set(["c"]);
const C_HEADER_EXTENSIONS = new Set(["h"]);
const CPP_SOURCE_EXTENSIONS = new Set(["cpp", "cxx", "cc"]);
const ALL_HEADER_EXTENSIONS = new Set(["h", "hpp", "hxx", "hh"]);

/**
 * Detecta metadatos de lenguaje y compilador Wandbox a partir de la ruta del archivo activo
 * y sus archivos compañeros.
 * @param {string} filePath
 * @param {Array<{ path?: string }>} [companionFiles=[]]
 */
export function detectRunnerLanguage(filePath, companionFiles = []) {
  const ext = getFileExtension(filePath);
  const isRust = RUST_EXTENSIONS.has(ext);
  const isGo = GO_EXTENSIONS.has(ext);
  const isJava = JAVA_EXTENSIONS.has(ext);
  const isCSharp = CSHARP_EXTENSIONS.has(ext);
  const isTypeScript = TS_EXTENSIONS.has(ext);
  const isCSource = C_SOURCE_EXTENSIONS.has(ext);
  const isCHeader = C_HEADER_EXTENSIONS.has(ext);
  const isHeader = ALL_HEADER_EXTENSIONS.has(ext);
  const isC =
    isCSource ||
    (isCHeader && !companionFiles.some((f) => CPP_SOURCE_EXTENSIONS.has(getFileExtension(f?.path || ""))));
  const isCppFamily = !isRust && !isGo && !isJava && !isCSharp && !isTypeScript;

  let compiler = "gcc-head";
  let options = "c++20,warning";
  if (isRust) {
    compiler = "rust-head";
    options = "";
  } else if (isGo) {
    compiler = "go-head";
    options = "";
  } else if (isJava) {
    compiler = "openjdk-head";
    options = "";
  } else if (isCSharp) {
    compiler = "dotnetcore-head";
    options = "";
  } else if (isTypeScript) {
    compiler = "typescript-head";
    options = "";
  } else if (isC) {
    compiler = "gcc-head-c";
    options = "c17,warning";
  }

  const langLabel = isRust
    ? "Rust (Wandbox / rustc)"
    : isGo
      ? "Go (Wandbox / golang)"
      : isJava
        ? "Java (OpenJDK)"
        : isCSharp
          ? "C# (.NET)"
          : isTypeScript
            ? "TypeScript"
            : isHeader
              ? isC
                ? "C Header (.h)"
                : "C++ Header (.hpp)"
              : isC
                ? "C (GCC 14 / C17)"
                : "C++ (GCC 14 / C++20)";

  return {
    ext,
    isRust,
    isGo,
    isJava,
    isCSharp,
    isTypeScript,
    isC,
    isCppFamily,
    compiler,
    options,
    langLabel
  };
}

export const COMPILER_MODES = Object.freeze({
  AUTO: "auto",
  WANDBOX: "wandbox",
  WASM: "wasm"
});

function resolveCompilationUnit({ activeFile, companionFiles = [] }) {
  const {
    ext,
    isRust,
    isGo,
    isJava,
    isCSharp,
    isTypeScript,
    isC,
    isCppFamily,
    compiler,
    options
  } = detectRunnerLanguage(activeFile.path, companionFiles);

  // Si el archivo activo es un header (.h/.hpp) o un módulo auxiliar sin `main()`,
  // buscar si entre los archivos compañeros compatibles existe el punto de entrada con `main()`.
  let effectiveMainFile = activeFile;
  let effectiveCompanions = companionFiles;
  const activeIsHeader = ALL_HEADER_EXTENSIONS.has(ext);
  const activeHasMain = !activeIsHeader && hasMainFunction(activeFile.content || "");

  if (!activeHasMain && Array.isArray(companionFiles) && companionFiles.length > 0) {
    const mainCompanion = companionFiles.find((comp) => {
      if (!comp || !comp.path) return false;
      const compExt = getFileExtension(comp.path);
      if (ALL_HEADER_EXTENSIONS.has(compExt)) return false;
      if (isRust && !RUST_EXTENSIONS.has(compExt)) return false;
      if (isGo && !GO_EXTENSIONS.has(compExt)) return false;
      if (isJava && !JAVA_EXTENSIONS.has(compExt)) return false;
      if (isCSharp && !CSHARP_EXTENSIONS.has(compExt)) return false;
      if (isTypeScript && !TS_EXTENSIONS.has(compExt)) return false;
      if (isC && !C_SOURCE_EXTENSIONS.has(compExt)) return false;
      if (isCppFamily && !isC && !CPP_EXTENSIONS.has(compExt) && !C_EXTENSIONS.has(compExt)) return false;
      return hasMainFunction(comp.content || "");
    });

    if (mainCompanion) {
      effectiveMainFile = mainCompanion;
      effectiveCompanions = [
        activeFile,
        ...companionFiles.filter((c) => c && normalizePath(c.path) !== normalizePath(mainCompanion.path))
      ];
    }
  }

  const cleanActivePath = normalizePath(effectiveMainFile.path);
  const activeBaseDir = getParentFolder(cleanActivePath);
  const prefix = activeBaseDir ? `${activeBaseDir}/` : "";

  const codes = [];
  const codeFullPaths = [];
  const extraSourceFiles = [];
  const extraSourceFullPaths = [];
  const seenCompanionPaths = new Set([cleanActivePath]);

  for (const comp of effectiveCompanions) {
    if (!comp || !comp.path) continue;
    const compClean = normalizePath(comp.path);
    if (!compClean || seenCompanionPaths.has(compClean)) continue;
    seenCompanionPaths.add(compClean);

    const compExt = getFileExtension(comp.path);

    // 1. REGLA ESTRICTA DE LENGUAJE:
    if (isRust) {
      if (!RUST_EXTENSIONS.has(compExt)) continue;
    } else if (isGo) {
      if (!GO_EXTENSIONS.has(compExt)) continue;
    } else if (isJava) {
      if (!JAVA_EXTENSIONS.has(compExt)) continue;
    } else if (isCSharp) {
      if (!CSHARP_EXTENSIONS.has(compExt)) continue;
    } else if (isTypeScript) {
      if (!TS_EXTENSIONS.has(compExt)) continue;
    } else if (isC) {
      if (!C_SOURCE_EXTENSIONS.has(compExt) && !C_HEADER_EXTENSIONS.has(compExt)) {
        continue;
      }
    } else {
      // Si estamos compilando C++ (gcc-head / g++):
      if (!CPP_EXTENSIONS.has(compExt) && !C_EXTENSIONS.has(compExt)) {
        continue;
      }
    }

    // Obtener ruta relativa respecto al archivo principal y sanitizar contra inyección de flags/opciones
    const rawRelName = prefix && compClean.startsWith(prefix)
      ? compClean.slice(prefix.length)
      : compClean;
    const relName = sanitizeVirtualSourcePath(rawRelName || "companion.c", "");
    if (!relName) continue;
    const fullName = sanitizeVirtualSourcePath(compClean, relName);

    const isHeader = ALL_HEADER_EXTENSIONS.has(compExt);
    const compContent = String(comp.content || "");

    // 2. CABECERAS (.h, .hpp, etc.):
    // Se agregan al disco virtual de Wandbox (`codes`) para que puedan ser importadas con `#include "..."`.
    // NUNCA se agregan como fuentes a compilar directamente en `extraSourceFiles` / `compiler-option-raw`.
    if (isHeader) {
      codes.push({
        file: relName,
        code: compContent
      });
      codeFullPaths.push(fullName);
      continue;
    }

    // 3. ARCHIVOS DE CÓDIGO FUENTE (.c, .cpp, .cxx, .cc):
    // Verificar si el archivo compañero define su propia función `main()`.
    const compHasMain = hasMainFunction(compContent);

    // Si el archivo compañero define `main()`, es un programa INDEPENDIENTE:
    // nunca se vincula como módulo auxiliar para evitar "multiple definition of main".
    if (compHasMain) {
      continue;
    }

    // Si NO define `main()`, es un módulo auxiliar (ej: utils.c, calculos.cpp).
    codes.push({
      file: relName,
      code: compContent
    });
    codeFullPaths.push(fullName);
    extraSourceFiles.push(relName);
    extraSourceFullPaths.push(fullName);
  }

  return {
    effectiveMainFile,
    codes,
    codeFullPaths,
    extraSourceFiles,
    extraSourceFullPaths,
    isC,
    isJava,
    isCppFamily,
    compiler,
    options
  };
}

/**
 * Genera el payload de compilación para la API de Wandbox con soporte multi-archivo.
 * Reglas de aislamiento estricto:
 * 1. Si el archivo activo es C (.c): JAMÁS incluye archivos C++ (.cpp, .hpp) para no romper el compilador gcc de C.
 * 2. Si un archivo compañero define su propia función main(), se EXCLUYE del enlace para evitar "multiple definition of `main`".
 * 3. Las cabeceras (.h/.hpp) se cargan en `codes` para #include pero NUNCA se pasan como unidades de compilación al linker.
 * @param {{
 *   activeFile: { path: string, shortName?: string, content: string },
 *   companionFiles?: Array<{ path: string, shortName?: string, content: string }>,
 *   stdin?: string
 * }} options
 * @returns {{
 *   compiler: string,
 *   code: string,
 *   codes: Array<{ file: string, code: string }>,
 *   options: string,
 *   stdin: string,
 *   "compiler-option-raw": string
 * }}
 */
export function buildWandboxPayload({ activeFile, companionFiles = [], stdin = "" }) {
  const {
    effectiveMainFile,
    codes,
    extraSourceFiles,
    isJava,
    isCppFamily,
    compiler,
    options
  } = resolveCompilationUnit({ activeFile, companionFiles });

  const rawOptions = isCppFamily ? ["-O0", "-Wall", "-fmax-errors=5", "-lm"] : [];
  if (isCppFamily && extraSourceFiles.length > 0) {
    rawOptions.unshift(...extraSourceFiles);
  }

  let mainCode = effectiveMainFile.content || "";
  if (isJava) {
    // Reemplaza `public [final|abstract|sealed|non-sealed] class Foo` fuera de comentarios/cadenas
    // para que `javac` acepte el archivo `prog.java` de Wandbox sin renombrar clases ni tocar comentarios.
    let outJava = "";
    let jIdx = 0;
    const jLen = mainCode.length;
    while (jIdx < jLen) {
      const ch = mainCode[jIdx];
      const next = mainCode[jIdx + 1] || "";
      if (ch === "/" && next === "/") {
        const nl = mainCode.indexOf("\n", jIdx + 2);
        const end = nl === -1 ? jLen : nl + 1;
        outJava += mainCode.slice(jIdx, end);
        jIdx = end;
        continue;
      }
      if (ch === "/" && next === "*") {
        const ec = mainCode.indexOf("*/", jIdx + 2);
        const end = ec === -1 ? jLen : ec + 2;
        outJava += mainCode.slice(jIdx, end);
        jIdx = end;
        continue;
      }
      if (ch === '"' && next === '"' && mainCode[jIdx + 2] === '"') {
        const ec = mainCode.indexOf('"""', jIdx + 3);
        const end = ec === -1 ? jLen : ec + 3;
        outJava += mainCode.slice(jIdx, end);
        jIdx = end;
        continue;
      }
      if (ch === '"' || ch === "'") {
        let k = jIdx + 1;
        while (k < jLen) {
          if (mainCode[k] === "\\") { k += 2; continue; }
          if (mainCode[k] === ch) { k += 1; break; }
          k += 1;
        }
        outJava += mainCode.slice(jIdx, k);
        jIdx = k;
        continue;
      }
      const lineStart = jIdx === 0 || mainCode[jIdx - 1] === "\n";
      if (lineStart) {
        const m = mainCode.slice(jIdx).match(/^([ \t]*)public\s+((?:(?:final|abstract|sealed|non-sealed)\s+)*class\s+(?!prog\b)[A-Za-z_][A-Za-z0-9_]*\b)/);
        if (m) {
          outJava += `${m[1]}${m[2]}`;
          jIdx += m[0].length;
          continue;
        }
      }
      outJava += ch;
      jIdx += 1;
    }
    mainCode = outJava;
  }

  return {
    compiler,
    code: mainCode,
    codes,
    options,
    stdin: String(stdin || ""),
    "compiler-option-raw": rawOptions.join("\n")
  };
}

/**
 * Construye el payload para el compilador offline Clang WASM en Web Worker.
 * Preserva las rutas relativas de proyecto cuando hay archivos en otras carpetas (ej. `include/foo.h`).
 * @param {{ activeFile: { path: string, content: string }, companionFiles?: Array<{ path: string, content: string }>, stdin?: string }} params
 */
export function buildClangWasmPayload({ activeFile, companionFiles = [], stdin = "" }) {
  const {
    effectiveMainFile,
    codes,
    codeFullPaths,
    extraSourceFiles,
    extraSourceFullPaths,
    isC,
    isCppFamily
  } = resolveCompilationUnit({ activeFile, companionFiles });

  const defaultMain = isC ? "main.c" : "main.cpp";
  const cleanMain = normalizePath(effectiveMainFile.path);
  const mainBaseDir = getParentFolder(cleanMain);
  const mainPrefix = mainBaseDir ? `${mainBaseDir}/` : "";
  const lastSlash = cleanMain.lastIndexOf("/");
  const hasExternalCompanions = codeFullPaths.some((fullPath) => {
    if (!fullPath) return false;
    return mainPrefix ? !fullPath.startsWith(mainPrefix) : false;
  });

  const mainFileName = hasExternalCompanions
    ? sanitizeVirtualSourcePath(cleanMain, defaultMain)
    : sanitizeVirtualSourcePath(
        lastSlash >= 0 ? cleanMain.slice(lastSlash + 1) : cleanMain,
        defaultMain
      );

  const files = Object.create(null);
  files[mainFileName] = String(effectiveMainFile.content || "");
  for (let idx = 0; idx < codes.length; idx += 1) {
    const item = codes[idx];
    if (!item?.file || item.file.toLowerCase() === "program.wasm") continue;
    const targetPath = hasExternalCompanions ? (codeFullPaths[idx] || item.file) : item.file;
    if (!targetPath || targetPath.toLowerCase() === "program.wasm") continue;
    files[targetPath] = String(item.code || "");
  }

  return {
    isC,
    isCppFamily,
    mainFileName,
    files,
    extraSources: hasExternalCompanions ? extraSourceFullPaths.slice() : extraSourceFiles.slice(),
    stdin: String(stdin || "")
  };
}

const WASM_WORKER_IDLE_TTL_MS = 120_000;
const WANDBOX_SLOW_THRESHOLD_MS = 5500;
const WANDBOX_FAILURE_COOLDOWN_MS = 120_000;
const MAX_WANDBOX_CACHE_ENTRIES = 8;
const WANDBOX_CACHE_TTL_MS = 60_000;
const wandboxResultCache = new Map();
export const wandboxSessionTelemetry = {
  recentLatenciesMs: [],
  lastFailureAt: 0
};

/**
 * Limpia la caché de ejecuciones recientes de Wandbox (compartida por C, C++, Rust, Go, Java, C# y TS remoto).
 */
export function clearWandboxResultCache() {
  wandboxResultCache.clear();
}

function hashWandboxPayload(payload) {
  const raw = JSON.stringify({
    compiler: payload?.compiler || "",
    options: payload?.options || "",
    raw: payload?.["compiler-option-raw"] || "",
    stdin: payload?.stdin || "",
    code: payload?.code || "",
    codes: Array.isArray(payload?.codes) ? payload.codes : []
  });
  return `${payload?.compiler || ""}:${raw.length}:${hashFnv1a(raw)}`;
}

function readWandboxCache(key, now = Date.now()) {
  if (!key || !wandboxResultCache.has(key)) return null;
  const entry = wandboxResultCache.get(key);
  if (!entry || now - entry.savedAt > WANDBOX_CACHE_TTL_MS) {
    wandboxResultCache.delete(key);
    return null;
  }
  wandboxResultCache.delete(key);
  wandboxResultCache.set(key, entry);
  return { ...entry.result, cachedRemote: true };
}

function storeWandboxCache(key, result, now = Date.now()) {
  if (!key || !result || !result.success) return;
  if (wandboxResultCache.has(key)) {
    wandboxResultCache.delete(key);
  }
  wandboxResultCache.set(key, { result: { ...result }, savedAt: now });
  while (wandboxResultCache.size > MAX_WANDBOX_CACHE_ENTRIES) {
    const oldestKey = wandboxResultCache.keys().next().value;
    wandboxResultCache.delete(oldestKey);
  }
}

export function recordWandboxSuccess(durationMs) {
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    wandboxSessionTelemetry.recentLatenciesMs.push(durationMs);
    if (wandboxSessionTelemetry.recentLatenciesMs.length > 3) {
      wandboxSessionTelemetry.recentLatenciesMs.shift();
    }
  }
  wandboxSessionTelemetry.lastFailureAt = 0;
}

export function recordWandboxFailure() {
  wandboxSessionTelemetry.lastFailureAt = Date.now();
}

export function getWandboxAverageLatencyMs() {
  const arr = wandboxSessionTelemetry.recentLatenciesMs;
  if (arr.length === 0) return null;
  return Math.round(arr.reduce((sum, v) => sum + v, 0) / arr.length);
}

/**
 * Decide qué motor de compilación conviene priorizar en modo Automático
 * evaluando conectividad, calidad de red (`navigator.connection`), caché WASM activa
 * y latencia/estabilidad reciente de Wandbox.
 * @param {{
 *   isOnline?: boolean,
 *   connection?: { effectiveType?: string, rtt?: number, saveData?: boolean } | null,
 *   wasmWarm?: boolean,
 *   wandboxAvgMs?: number | null,
 *   wandboxSlowThresholdMs?: number,
 *   wandboxRecentFailureAt?: number,
 *   now?: number
 * }} [params]
 * @returns {{ prefer: "wandbox" | "wasm", reason: string }}
 */
export function selectAutoCompilerEngine({
  isOnline = true,
  connection = null,
  wasmWarm = false,
  wandboxAvgMs = null,
  wandboxSlowThresholdMs = WANDBOX_SLOW_THRESHOLD_MS,
  wandboxRecentFailureAt = 0,
  now = Date.now()
} = {}) {
  if (!isOnline) {
    return { prefer: "wasm", reason: "Sin conexión a internet" };
  }
  if (connection && typeof connection === "object") {
    const eff = String(connection.effectiveType || "").toLowerCase();
    const rtt = Number(connection.rtt || 0);
    if (eff === "slow-2g" || eff === "2g" || rtt >= 1500 || connection.saveData === true) {
      return { prefer: "wasm", reason: "Conexión lenta o ahorro de datos" };
    }
  }
  if (wasmWarm) {
    return { prefer: "wasm", reason: "Clang WASM listo en memoria" };
  }
  if (wandboxRecentFailureAt > 0 && now - wandboxRecentFailureAt < WANDBOX_FAILURE_COOLDOWN_MS) {
    return { prefer: "wasm", reason: "Wandbox inestable recientemente" };
  }
  if (typeof wandboxAvgMs === "number" && Number.isFinite(wandboxAvgMs) && wandboxAvgMs >= wandboxSlowThresholdMs) {
    return { prefer: "wasm", reason: `Wandbox lento (~${(wandboxAvgMs / 1000).toFixed(1)} s)` };
  }
  return { prefer: "wandbox", reason: "Conexión rápida" };
}

function clearWorkerIdleTimer(workerRef) {
  if (workerRef?.idleTimerId) {
    clearTimeout(workerRef.idleTimerId);
    workerRef.idleTimerId = null;
  }
}

export function terminateWasmWorkerRef(workerRef) {
  clearWorkerIdleTimer(workerRef);
  if (workerRef?.current) {
    try { workerRef.current.terminate(); } catch (_) {}
    workerRef.current = null;
  }
}

function scheduleWasmWorkerIdleShutdown(workerRef) {
  if (!workerRef || !workerRef.current) return;
  clearWorkerIdleTimer(workerRef);
  const id = setTimeout(() => {
    workerRef.idleTimerId = null;
    terminateWasmWorkerRef(workerRef);
  }, WASM_WORKER_IDLE_TTL_MS);
  if (typeof id?.unref === "function") id.unref();
  workerRef.idleTimerId = id;
}

/**
 * Ejecuta Clang WASM dentro de un Web Worker dedicado de módulo ES (`../clangWorker.js`).
 */
export function compileAndRunClangWorker(
  wasmPayload,
  {
    timeoutMs = 180000,
    signal = null,
    onPhase = () => {},
    workerFactory = null,
    workerRef = null
  } = {}
) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError("Compilación cancelada."));
      return;
    }

    clearWorkerIdleTimer(workerRef);
    const createWorker = workerFactory || (() => new Worker(new URL("../clangWorker.js", import.meta.url), { type: "module" }));
    let worker = workerRef?.current || null;
    if (!worker) {
      try {
        worker = createWorker();
        if (workerRef) workerRef.current = worker;
      } catch (err) {
        reject(new Error(`No se pudo iniciar el Web Worker de Clang WASM: ${err?.message || err}`));
        return;
      }
    }

    const requestId = `clang-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    let settled = false;
    let timerId = null;

    const terminateWorker = () => {
      clearWorkerIdleTimer(workerRef);
      try { worker.terminate(); } catch (_) {}
      if (workerRef && workerRef.current === worker) {
        workerRef.current = null;
      }
    };

    const cleanup = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      worker.removeEventListener("message", onMessage);
      worker.removeEventListener("error", onError);
      worker.removeEventListener("messageerror", onMessageError);
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      terminateWorker();
      reject(createAbortError("Compilación WASM cancelada."));
    };

    const onMessage = (event) => {
      const msg = event?.data;
      if (!msg || msg.id !== requestId) return;
      if (msg.type === "phase") {
        onPhase(msg.phase);
        return;
      }
      if (settled) return;
      settled = true;
      cleanup();
      if (typeof document !== "undefined" && document.hidden) {
        terminateWorker();
      } else {
        scheduleWasmWorkerIdleShutdown(workerRef);
      }
      if (msg.ok) {
        resolve(msg.result);
      } else {
        reject(new Error(msg.error || "Fallo al compilar con Clang WASM."));
      }
    };

    const onError = (event) => {
      if (settled) return;
      settled = true;
      cleanup();
      terminateWorker();
      reject(new Error(event?.message || "Error inesperado en el Web Worker de Clang WASM."));
    };

    const onMessageError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      terminateWorker();
      reject(new Error("Error de deserialización en la respuesta del Web Worker de Clang WASM."));
    };

    if (timeoutMs > 0) {
      timerId = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        terminateWorker();
        reject(new Error("Tiempo de espera agotado en la compilación/ejecución WASM local."));
      }, timeoutMs);
      if (typeof timerId?.unref === "function") timerId.unref();
    }

    worker.addEventListener("message", onMessage);
    worker.addEventListener("error", onError);
    worker.addEventListener("messageerror", onMessageError);
    if (signal && typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    try {
      worker.postMessage({
        id: requestId,
        action: "compileAndRun",
        payload: wasmPayload
      });
    } catch (postErr) {
      if (!settled) {
        settled = true;
        cleanup();
        terminateWorker();
        reject(postErr);
      }
    }
  });
}

function isWasmToolchainLimitationResult(res) {
  if (!res || res.success) return false;
  const errText = `${res.compilerErr || ""}\n${res.compilerOut || ""}`;
  return (
    /cannot use '(?:try|throw)' with exceptions disabled/i.test(errText) ||
    /wasm-ld:\s*error:.*undefined symbol:\s*__(?:cxa_|pthread_|wasi_)/i.test(errText) ||
    /error:\s*<thread>\s+is not supported/i.test(errText)
  );
}

/**
 * Orquesta compilación en modo Auto (Wandbox -> fallback Clang WASM offline), Solo Wandbox o Solo WASM.
 */
export async function compileAndRunWithFallback({
  mode = COMPILER_MODES.AUTO,
  isOnline = typeof navigator !== "undefined" ? navigator.onLine !== false : true,
  connection = typeof navigator !== "undefined" ? navigator.connection || null : null,
  wasmWarm = false,
  wandboxAvgMs = null,
  wandboxRecentFailureAt = 0,
  isCppFamily = true,
  wandboxPayload,
  wasmPayload,
  wandboxFn,
  wasmFn,
  onConfirmWasmDownload = null,
  signal = null,
  onStatus = () => {}
}) {
  if (signal?.aborted) {
    throw createAbortError("Aborted");
  }
  if (mode === COMPILER_MODES.WASM) {
    if (!isCppFamily) {
      throw new Error("El compilador offline Clang WASM solo está disponible para C y C++.");
    }
    onStatus("Compilando offline en Clang WASM...");
    const res = await wasmFn(wasmPayload);
    return { ...res, engine: "wasm-clang", usedFallback: false };
  }

  if (mode === COMPILER_MODES.WANDBOX || !isCppFamily) {
    const res = await wandboxFn(wandboxPayload);
    return { ...res, engine: "wandbox", usedFallback: false };
  }

  // Modo AUTO para C / C++: evalúa red, calidad de conexión, caché WASM caliente y latencia reciente.
  const decision = selectAutoCompilerEngine({
    isOnline,
    connection,
    wasmWarm,
    wandboxAvgMs,
    wandboxRecentFailureAt
  });

  if (decision.prefer === "wasm") {
    onStatus(`${decision.reason}: usando Clang WASM local...`);
    try {
      const wasmRes = await wasmFn(wasmPayload);
      if (isOnline && isWasmToolchainLimitationResult(wasmRes)) {
        onStatus("Limitación del toolchain Clang WASM — cambiando a Wandbox...");
        const res = await wandboxFn(wandboxPayload);
        return {
          ...res,
          engine: "wandbox",
          usedFallback: true,
          fallbackReason: "Limitación del entorno WASI/Clang WASM"
        };
      }
      return {
        ...wasmRes,
        engine: "wasm-clang",
        usedFallback: true,
        fallbackReason: decision.reason
      };
    } catch (wasmErr) {
      const isCancelled = signal?.aborted || wasmErr?.name === "AbortError";
      if (isCancelled || !isOnline) throw wasmErr;
      onStatus("Clang WASM no disponible — cambiando a Wandbox...");
      const res = await wandboxFn(wandboxPayload);
      return {
        ...res,
        engine: "wandbox",
        usedFallback: true,
        fallbackReason: wasmErr?.message || "Fallback desde Clang WASM"
      };
    }
  }

  try {
    const res = await wandboxFn(wandboxPayload);
    return { ...res, engine: "wandbox", usedFallback: false };
  } catch (err) {
    const isCancelled = signal?.aborted || err?.name === "AbortError";
    if (isCancelled) throw err;
    if (!wasmWarm && typeof onConfirmWasmDownload === "function") {
      const confirmed = await onConfirmWasmDownload({
        reason: err?.message || "Error de conexión con Wandbox",
        estimatedSizeMb: 100
      });
      if (!confirmed) {
        throw err;
      }
    }
    onStatus("Wandbox no disponible — cambiando a Clang WASM offline...");
    const wasmRes = await wasmFn(wasmPayload);
    return {
      ...wasmRes,
      engine: "wasm-clang",
      usedFallback: true,
      fallbackReason: err?.message || "Error de conexión con Wandbox"
    };
  }
}

const RETRYABLE_WANDBOX_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524]);

const WANDBOX_FALLBACK_COMPILERS = Object.freeze({
  "gcc-head-c": { compiler: "clang-head-c", options: "c17,warning" },
  "gcc-head": { compiler: "clang-head", options: "c++20,warning" }
});

/**
 * Determina si un error de Wandbox es transitorio y conviene reintentar automáticamente
 * (cortes de red en Safari/iPadOS, HTTP 5xx/429, timeouts o HTML truncado de proxy).
 * Nunca reintenta cancelaciones explícitas del usuario (`AbortError`).
 * @param {any} err
 * @returns {boolean}
 */
export function isRetryableWandboxError(err) {
  if (!err || err.name === "AbortError") return false;
  if (err.isTimeout) return true;
  if (typeof err.status === "number" && RETRYABLE_WANDBOX_STATUSES.has(err.status)) {
    return true;
  }
  if (err instanceof TypeError || err instanceof SyntaxError) {
    return true;
  }
  const msg = String(err.message || "");
  return /failed to fetch|load failed|networkerror|network request failed|respuesta inválida o vacía|tiempo de espera agotado/i.test(
    msg
  );
}

function sleepWithAbort(ms, signal) {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError("Compilación cancelada."));
      return;
    }
    const onAbort = () => {
      clearTimeout(timerId);
      reject(createAbortError("Compilación cancelada."));
    };
    const timerId = setTimeout(() => {
      if (signal && typeof signal.removeEventListener === "function") {
        signal.removeEventListener("abort", onAbort);
      }
      resolve();
    }, ms);
    if (typeof timerId?.unref === "function") timerId.unref();
    if (signal && typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

/**
 * Envía el código a Wandbox con reintento automático ante errores transitorios de red/servidor
 * y cambio automático a compilador alterno (Clang en Wandbox) en el último reintento para C/C++.
 * @param {object} payload
 * @param {{
 *   fetchFn?: typeof fetch,
 *   timeoutMs?: number,
 *   signal?: AbortSignal | null,
 *   maxRetries?: number,
 *   baseDelayMs?: number,
 *   onRetry?: (info: { attempt: number, maxAttempts: number, compiler: string, reason: string }) => void
 * }} [options]
 */
export async function compileAndRunWandboxWithRetry(
  payload,
  {
    fetchFn = (typeof window !== "undefined" ? window.fetch : fetch),
    timeoutMs = 25000,
    signal = null,
    maxRetries = 2,
    baseDelayMs = 450,
    useCache = false,
    forceFresh = false,
    onRetry = () => {}
  } = {}
) {
  const cacheKey = useCache ? hashWandboxPayload(payload) : "";
  if (useCache && !forceFresh && cacheKey) {
    const hit = readWandboxCache(cacheKey);
    if (hit) return hit;
  }

  const safeRetries = Math.max(0, Math.min(4, Math.trunc(Number(maxRetries) || 0)));
  const maxAttempts = safeRetries + 1;
  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (signal?.aborted) {
      throw createAbortError("Compilación cancelada.");
    }
    let attemptPayload = payload;
    // En el último reintento de C/C++, si gcc-head falló repetidamente en Wandbox, probar con clang-head
    if (
      attempt === maxAttempts &&
      attempt > 1 &&
      payload &&
      Object.prototype.hasOwnProperty.call(WANDBOX_FALLBACK_COMPILERS, payload.compiler)
    ) {
      const fb = WANDBOX_FALLBACK_COMPILERS[payload.compiler];
      const rawOpts = String(payload["compiler-option-raw"] || "")
        .replace(/-fmax-errors=\d+/g, "-ferror-limit=5");
      attemptPayload = {
        ...payload,
        compiler: fb.compiler,
        options: fb.options,
        "compiler-option-raw": rawOpts
      };
    }

    try {
      const result = await compileAndRunWandbox(attemptPayload, fetchFn, timeoutMs, signal);
      if (useCache && cacheKey && result?.success) {
        storeWandboxCache(cacheKey, result);
      }
      return result;
    } catch (err) {
      lastError = err;
      if (signal?.aborted || err?.name === "AbortError") {
        throw err;
      }
      if (attempt >= maxAttempts || !isRetryableWandboxError(err)) {
        throw err;
      }
      const nextAttempt = attempt + 1;
      const nextCompiler =
        nextAttempt === maxAttempts &&
        payload &&
        Object.prototype.hasOwnProperty.call(WANDBOX_FALLBACK_COMPILERS, payload.compiler)
          ? WANDBOX_FALLBACK_COMPILERS[payload.compiler].compiler
          : payload?.compiler || "";
      try {
        onRetry({
          attempt: nextAttempt,
          maxAttempts,
          compiler: nextCompiler,
          reason: err?.message || "Error temporal de conexión"
        });
      } catch {
        /* callback informativo opcional */
      }
      await sleepWithAbort(baseDelayMs * attempt, signal);
    }
  }

  throw lastError || new Error("No se pudo conectar con el compilador remoto (Wandbox).");
}

/**
 * Envía el código a la API de Wandbox para su compilación y ejecución.
 * @param {object} payload
 * @param {typeof fetch} [fetchFn=fetch]
 * @returns {Promise<{
 *   status: number,
 *   success: boolean,
 *   stdout: string,
 *   stderr: string,
 *   compilerOut: string,
 *   compilerErr: string
 * }>}
 */
export async function compileAndRunWandbox(
  payload,
  fetchFn = (typeof window !== "undefined" ? window.fetch : fetch),
  timeoutMs = 25000,
  externalSignal = null
) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timedOut = false;
  let onExternalAbort = null;
  if (controller && externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else if (typeof externalSignal.addEventListener === "function") {
      onExternalAbort = () => controller.abort(externalSignal.reason);
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer =
    controller && timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  let data;
  try {
    if (externalSignal?.aborted) {
      throw createAbortError("Compilación cancelada.");
    }
    const fetchOpts = {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify(payload)
    };
    if (controller) {
      fetchOpts.signal = controller.signal;
    }
    const res = await fetchFn("https://wandbox.org/api/compile.json", fetchOpts);
    if (!res.ok) {
      const httpErr = new Error(`Error en servidor de compilación (HTTP ${res.status}): ${res.statusText}`);
      httpErr.status = res.status;
      throw httpErr;
    }
    const jsonPromise = res.json();
    jsonPromise.catch(() => {});
    if (controller && controller.signal) {
      let onRaceAbort = null;
      try {
        data = await Promise.race([
          jsonPromise,
          new Promise((_, reject) => {
            if (controller.signal.aborted) {
              reject(createAbortError("Aborted"));
              return;
            }
            onRaceAbort = () => {
              reject(createAbortError("Aborted"));
            };
            controller.signal.addEventListener("abort", onRaceAbort, { once: true });
          })
        ]);
      } finally {
        if (onRaceAbort && typeof controller.signal.removeEventListener === "function") {
          controller.signal.removeEventListener("abort", onRaceAbort);
        }
      }
    } else {
      data = await jsonPromise;
    }
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error("Tiempo de espera agotado al conectar con el compilador remoto (Wandbox).");
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    if (externalSignal?.aborted) {
      if (err && err.name === "AbortError") throw err;
      throw createAbortError("Compilación cancelada.");
    }
    if (controller?.signal?.aborted) {
      const timeoutErr = new Error("Tiempo de espera agotado al conectar con el compilador remoto (Wandbox).");
      timeoutErr.isTimeout = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
    if (externalSignal && onExternalAbort && typeof externalSignal.removeEventListener === "function") {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }

  if (!data || typeof data !== "object") {
    throw new Error("Respuesta inválida o vacía del compilador remoto (Wandbox).");
  }
  const rawCompilerErr = String(data.compiler_error || "");
  const hasRealCompileError = /(?:^|:|\s)(?:fatal error|error(?:\s*\[[^\]]+\]|\s+[A-Z]{1,6}\d{1,6})?):/i.test(rawCompilerErr);
  const hasExplicitStatus = data.status !== undefined && data.status !== null && String(data.status).trim() !== "";
  const statusCode = hasExplicitStatus ? Number(data.status) : (hasRealCompileError ? 1 : 0);

  return {
    status: statusCode,
    success: statusCode === 0 && !hasRealCompileError,
    stdout: data.program_output || "",
    stderr: data.program_error || "",
    compilerOut: data.compiler_output || "",
    compilerErr: rawCompilerErr
  };
}
