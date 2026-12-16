/**
 * Compilador y ejecutor interactivo de C y C++ para la Vista Previa.
 * Conecta con la API pública de Wandbox (GCC C17 y GCC C++20) con soporte multi-archivo
 * para proyectos universitarios y profesionales con headers (.h/.hpp) y módulos (.c/.cpp).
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
  escapeHtml,
  sanitizeVirtualSourcePath,
  ensureOriginPreconnect,
  buildProjectHistoryStorageKey,
  loadBoundedStorageHistory,
  saveBoundedStorageHistoryEntry
} from "./previewUtils.js";
import { CONTROL_CHARS_GLOBAL_RE } from "../security/credentialGuard.js";
import { createAbortError } from "../net/networkErrors.js";
import { hashFnv1a } from "../utils/encoding.js";
import { hydrateIcons } from "../ui/icons.js";

const mountedRunnerInstances = new WeakMap();

const C_SOURCE_EXTENSIONS = new Set(["c"]);
const C_HEADER_EXTENSIONS = new Set(["h"]);
const CPP_SOURCE_EXTENSIONS = new Set(["cpp", "cxx", "cc"]);
const ALL_HEADER_EXTENSIONS = new Set(["h", "hpp", "hxx", "hh"]);

/**
 * Detecta si un código fuente en C, C++, Rust, Go, Java o C# define la función de punto de entrada main / Main.
 * Descarta comentarios de bloque y de línea para prevenir falsos positivos.
 * @param {string} code
 * @returns {boolean}
 */
export function hasMainFunction(code) {
  if (!code || typeof code !== "string") return false;
  const stripped = code
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\r\n]*/g, " ");
  return /\b(?:int|void|auto|signed|fn|func|public\s+static\s+void|static\s+void)?\s*[mM]ain\s*(?:\([^)]*\)|!\s*\(|\(\s*\))\s*(?:->\s*[a-zA-Z0-9_:<>]+\s*)?\{/m.test(stripped);
}

/**
 * Detecta y trunca repeticiones masivas de texto causadas por bucles interactivos
 * que llegan a EOF antes de que el usuario envíe su entrada.
 * @param {string} text
 * @returns {string}
 */
export function sanitizeLoopOutput(text) {
  if (!text || typeof text !== "string") return "";
  const lines = text.split("\n");
  if (lines.length > 20) {
    for (let p = 1; p <= 8; p++) {
      let consecutiveMatches = 0;
      for (let i = 0; i + p < lines.length; i++) {
        if (lines[i].trim() && lines[i] === lines[i + p]) {
          consecutiveMatches++;
          if (consecutiveMatches >= p * 3) {
            const trimmed = lines.slice(0, Math.min(12, p * 2)).join("\n");
            return `${trimmed}\n\n💡 (El programa espera tu respuesta en la barra inferior para continuar)`;
          }
        } else {
          consecutiveMatches = 0;
        }
      }
    }
  }
  return text;
}

/**
 * Extrae la nueva porción de salida generada en el paso actual frente a la salida previa.
 * @param {string} prev
 * @param {string} next
 * @returns {string}
 */
export function extractNewOutputDelta(prev, next) {
  if (!next) return "";
  if (!prev) return next;
  if (next.startsWith(prev)) {
    return next.slice(prev.length);
  }
  let commonLen = 0;
  const maxCheck = Math.min(prev.length, next.length);
  while (commonLen < maxCheck && prev[commonLen] === next[commonLen]) {
    commonLen++;
  }
  return next.slice(commonLen);
}

/**
 * Trunca repeticiones masivas de un menú inicial cuando un bucle no comprueba EOF en el paso 0.
 * @param {string} output
 * @returns {string}
 */
export function trimInitialMenuOutput(output) {
  if (!output || typeof output !== "string") return "";
  const lines = output.split("\n");
  if (lines.length > 8) {
    const firstSig = lines.find((l) => l.trim().length >= 4);
    if (firstSig) {
      const firstIdx = lines.indexOf(firstSig);
      const secondIdx = lines.indexOf(firstSig, firstIdx + 1);
      if (secondIdx > firstIdx) {
        return lines.slice(0, secondIdx).join("\n").trimEnd();
      }
    }
  }
  return output;
}

/**
 * Suprime la reaparición prematura del menú cuando un paso interactivo llega a un scanf
 * subsiguiente que aún no tiene datos y hace rebotar el bucle a mostrar el menú.
 * @param {string} newChunk
 * @param {string} initialOutput
 * @returns {string}
 */
export function trimPrematureMenuRepeat(newChunk, initialOutput) {
  if (!newChunk || !initialOutput || typeof newChunk !== "string") return newChunk;

  const initialLines = initialOutput.split("\n").map((l) => l.trim()).filter((l) => l.length >= 4);
  if (initialLines.length === 0) return newChunk;
  const menuSignature = initialLines[0];

  const sigIndex = newChunk.indexOf(menuSignature);
  if (sigIndex > 0) {
    const beforeSig = newChunk.slice(0, sigIndex);
    // Si la porción antes del menú termina con un prompt de pregunta o dos puntos (: o ?)
    if (/[:?]\s*$/m.test(beforeSig.trim())) {
      return beforeSig.trimEnd() + " ";
    }
  }

  return newChunk;
}

/**
 * Gestor del historial de comandos interactivos con soporte de flechas Arriba/Abajo.
 * Permite recordar entradas anteriores de la sesión y preservar borradores en edición.
 */
export function createTerminalHistory() {
  const history = [];
  let index = -1;
  let draft = "";

  return {
    push(cmd) {
      if (!cmd || typeof cmd !== "string") return;
      const trimmed = cmd.trim();
      if (!trimmed) return;
      if (history.length === 0 || history[history.length - 1] !== trimmed) {
        history.push(trimmed);
      }
      index = -1;
      draft = "";
    },
    navigateUp(currentValue = "") {
      if (history.length === 0) return currentValue;
      if (index === -1) {
        draft = currentValue;
        index = history.length - 1;
      } else if (index > 0) {
        index -= 1;
      }
      return history[index];
    },
    navigateDown() {
      if (index === -1) return draft;
      if (index < history.length - 1) {
        index += 1;
        return history[index];
      }
      index = -1;
      const saved = draft;
      draft = "";
      return saved;
    },
    clear() {
      history.length = 0;
      index = -1;
      draft = "";
    },
    getEntries() {
      return [...history];
    },
    getIndex() {
      return index;
    }
  };
}

export const WAIT_INPUT_MARKER = "\x1e__STUDIO_WAIT_INPUT__";

/**
 * Inyecta un guardián ligero en código C/C++ interactivo para que cuando `scanf`,
 * `getchar` o `fgets` alcancen EOF por falta de más líneas en `stdin` (ejecución paso a paso),
 * el programa vuelque `stdout`, emita `WAIT_INPUT_MARKER` y termine limpiamente con `_Exit(0)`
 * en lugar de seguir ejecutando con variables sin inicializar.
 * Usa `#line 1` para preservar intacta la numeración de líneas en errores y warnings de GCC.
 * @param {string} code
 * @param {string} [filePath="main.c"]
 * @param {boolean} [isC=true]
 * @returns {string}
 */
const C_GUARDED_INPUT_FNS = new Set([
  "scanf",
  "getchar",
  "fgets",
  "getc",
  "fgetc",
  "fscanf",
  "gets"
]);

/**
 * Reescribe llamadas a funciones de entrada C/C++ (y `std::cin` / `getline`) a nivel léxico
 * sin usar `#define`, evitando corromper campos de `struct` (ej. `r.getchar`), literales o comentarios.
 */
function rewriteCInteractiveInputTokens(src, isC) {
  const len = src.length;
  const out = [];
  const usedFns = new Set();
  let usesCin = false;
  let usesCppGetline = false;
  let i = 0;
  let lineStart = true;
  let lastSig = "";
  let prevSig = "";

  const skipWsAndComments = (pos) => {
    let k = pos;
    while (k < len) {
      const ch = src[k];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        k += 1;
        continue;
      }
      if (ch === "/" && src[k + 1] === "/") {
        const nl = src.indexOf("\n", k + 2);
        k = nl === -1 ? len : nl + 1;
        continue;
      }
      if (ch === "/" && src[k + 1] === "*") {
        const ec = src.indexOf("*/", k + 2);
        k = ec === -1 ? len : ec + 2;
        continue;
      }
      break;
    }
    return k;
  };

  while (i < len) {
    const ch = src[i];

    // Preservar directivas de preprocesador (#include, #define, etc.)
    if (lineStart && (ch === " " || ch === "\t")) {
      out.push(ch);
      i += 1;
      continue;
    }
    if (lineStart && ch === "#") {
      const start = i;
      while (i < len) {
        if (src[i] === "\\" && (src[i + 1] === "\n" || (src[i + 1] === "\r" && src[i + 2] === "\n"))) {
          i += src[i + 1] === "\r" ? 3 : 2;
          continue;
        }
        if (src[i] === "\n") {
          i += 1;
          break;
        }
        i += 1;
      }
      out.push(src.slice(start, i));
      lineStart = true;
      continue;
    }

    if (ch === "\n") {
      out.push(ch);
      i += 1;
      lineStart = true;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      out.push(ch);
      i += 1;
      continue;
    }

    // Comentarios // y /* ... */
    if (ch === "/" && src[i + 1] === "/") {
      const nl = src.indexOf("\n", i + 2);
      const end = nl === -1 ? len : nl;
      out.push(src.slice(i, end));
      i = end;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const ec = src.indexOf("*/", i + 2);
      const end = ec === -1 ? len : ec + 2;
      out.push(src.slice(i, end));
      i = end;
      continue;
    }

    // Literales de cadena y carácter
    if (ch === '"' || ch === "'") {
      const start = i;
      i += 1;
      while (i < len) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === ch) {
          i += 1;
          break;
        }
        i += 1;
      }
      out.push(src.slice(start, i));
      prevSig = lastSig;
      lastSig = ch;
      lineStart = false;
      continue;
    }

    // Identificadores y llamadas calificadas con `std::`
    if (/[A-Za-z_]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_]/.test(src[i])) i += 1;
      const ident = src.slice(start, i);
      lineStart = false;

      const isMemberAccess = lastSig === "." || lastSig === "->" || (lastSig === "::" && prevSig !== "std");

      // En C++, manejar `std::scanf(`, `std::getchar(`, `std::cin >>`, `std::getline(`
      if (!isC && ident === "std" && !isMemberAccess) {
        const afterStd = skipWsAndComments(i);
        if (src[afterStd] === ":" && src[afterStd + 1] === ":") {
          const memberStart = skipWsAndComments(afterStd + 2);
          if (memberStart < len && /[A-Za-z_]/.test(src[memberStart])) {
            let memberEnd = memberStart + 1;
            while (memberEnd < len && /[A-Za-z0-9_]/.test(src[memberEnd])) memberEnd += 1;
            const memberName = src.slice(memberStart, memberEnd);
            const afterMember = skipWsAndComments(memberEnd);
            if (C_GUARDED_INPUT_FNS.has(memberName) && src[afterMember] === "(") {
              usedFns.add(memberName);
              out.push(`__studio_${memberName}`);
              prevSig = "::";
              lastSig = memberName;
              i = memberEnd;
              continue;
            }
            if (memberName === "getline" && src[afterMember] === "(") {
              usesCppGetline = true;
              out.push("__studio_cpp_getline");
              prevSig = "::";
              lastSig = "getline";
              i = memberEnd;
              continue;
            }
            if (
              memberName === "cin" &&
              ((src[afterMember] === ">" && src[afterMember + 1] === ">") || src[afterMember] === ".")
            ) {
              usesCin = true;
              out.push("(__studio_check_cin_eof(), std::cin)");
              prevSig = "::";
              lastSig = "cin";
              i = memberEnd;
              continue;
            }
          }
        }
      }

      if (!isMemberAccess) {
        const afterIdent = skipWsAndComments(i);
        const isFnPtrDecl = lastSig === "*" && prevSig === "(";
        const isStructFieldOrDef =
          lastSig === "int" ||
          lastSig === "char" ||
          lastSig === "void" ||
          lastSig === "auto" ||
          lastSig === "ssize_t" ||
          lastSig === "size_t" ||
          lastSig === "inline" ||
          lastSig === "static";
        if (C_GUARDED_INPUT_FNS.has(ident) && src[afterIdent] === "(" && !isFnPtrDecl && !isStructFieldOrDef) {
          usedFns.add(ident);
          out.push(`__studio_${ident}`);
          prevSig = lastSig;
          lastSig = ident;
          continue;
        }
        if (ident === "getline" && src[afterIdent] === "(" && !isFnPtrDecl && !isStructFieldOrDef) {
          if (isC) {
            usedFns.add("getline");
            out.push("__studio_getline");
          } else {
            usesCppGetline = true;
            out.push("__studio_cpp_getline");
          }
          prevSig = lastSig;
          lastSig = ident;
          continue;
        }
        if (
          !isC &&
          ident === "cin" &&
          ((src[afterIdent] === ">" && src[afterIdent + 1] === ">") || src[afterIdent] === ".")
        ) {
          usesCin = true;
          out.push("(__studio_check_cin_eof(), std::cin)");
          prevSig = lastSig;
          lastSig = ident;
          continue;
        }
      }

      out.push(ident);
      prevSig = lastSig;
      lastSig = ident;
      continue;
    }

    // Operadores de 2 caracteres relevantes (::, ->, >>)
    if (
      (ch === ":" && src[i + 1] === ":") ||
      (ch === "-" && src[i + 1] === ">") ||
      (ch === ">" && src[i + 1] === ">")
    ) {
      const op = src.slice(i, i + 2);
      out.push(op);
      prevSig = lastSig;
      lastSig = op;
      i += 2;
      lineStart = false;
      continue;
    }

    out.push(ch);
    prevSig = lastSig;
    lastSig = ch;
    i += 1;
    lineStart = false;
  }

  return {
    code: out.join(""),
    usedFns,
    usesCin,
    usesCppGetline
  };
}

export function injectInteractiveInputGuard(code, filePath = "main.c", isC = true) {
  const src = String(code || "");
  const rewritten = rewriteCInteractiveInputTokens(src, isC);
  const { usedFns, usesCin, usesCppGetline } = rewritten;

  if (usedFns.size === 0 && !usesCin && !usesCppGetline) {
    return src;
  }

  const safeFile = String(filePath || (isC ? "main.c" : "main.cpp"))
    .replace(CONTROL_CHARS_GLOBAL_RE, "")
    .replace(/\\/g, "/")
    .replace(/"/g, "");
  const lines = [
    "#pragma GCC diagnostic push",
    '#pragma GCC diagnostic ignored "-Wunused-function"',
    '#pragma GCC diagnostic ignored "-Wunused-macros"',
    isC ? "#include <stdio.h>" : "#include <cstdio>",
    isC ? "#include <stdlib.h>" : "#include <cstdlib>",
    'static inline void __attribute__((unused)) __studio_wait_for_input(void) {',
    "  fflush(stdout);",
    '  fputs("\\x1e__STUDIO_WAIT_INPUT__", stdout);',
    "  fflush(stdout);",
    "  _Exit(0);",
    "}"
  ];

  if (usedFns.has("scanf") || usedFns.has("fscanf")) {
    lines.push(isC ? "#include <stdarg.h>" : "#include <cstdarg>");
  }

  if (usedFns.has("scanf")) {
    lines.push(
      "static inline int __attribute__((unused)) __studio_scanf(const char *fmt, ...) {",
      "  va_list args;",
      "  va_start(args, fmt);",
      "  int r = vscanf(fmt, args);",
      "  va_end(args);",
      "  if (r == EOF) __studio_wait_for_input();",
      "  return r;",
      "}"
    );
  }

  if (usedFns.has("fscanf")) {
    lines.push(
      "static inline int __attribute__((unused)) __studio_fscanf(FILE *stream, const char *fmt, ...) {",
      "  va_list args;",
      "  va_start(args, fmt);",
      "  int r = vfscanf(stream, fmt, args);",
      "  va_end(args);",
      "  if (r == EOF && stream == stdin) __studio_wait_for_input();",
      "  return r;",
      "}"
    );
  }

  if (usedFns.has("getchar")) {
    lines.push(
      "static inline int __attribute__((unused)) __studio_getchar(void) {",
      "  int r = getchar();",
      "  if (r == EOF) __studio_wait_for_input();",
      "  return r;",
      "}"
    );
  }

  if (usedFns.has("getc")) {
    lines.push(
      "static inline int __attribute__((unused)) __studio_getc(FILE *stream) {",
      "  int r = getc(stream);",
      "  if (r == EOF && stream == stdin) __studio_wait_for_input();",
      "  return r;",
      "}"
    );
  }

  if (usedFns.has("fgetc")) {
    lines.push(
      "static inline int __attribute__((unused)) __studio_fgetc(FILE *stream) {",
      "  int r = fgetc(stream);",
      "  if (r == EOF && stream == stdin) __studio_wait_for_input();",
      "  return r;",
      "}"
    );
  }

  if (usedFns.has("fgets")) {
    lines.push(
      "static inline char* __attribute__((unused)) __studio_fgets(char *s, int n, FILE *stream) {",
      "  char *r = fgets(s, n, stream);",
      "  if (!r && stream == stdin) __studio_wait_for_input();",
      "  return r;",
      "}"
    );
  }

  if (usedFns.has("gets")) {
    lines.push(
      "static inline char* __attribute__((unused)) __studio_gets(char *s) {",
      "  char *r = fgets(s, 4096, stdin);",
      "  if (!r) __studio_wait_for_input();",
      "  size_t k = 0; while (s[k] && s[k] != '\\n') k++; if (s[k] == '\\n') s[k] = '\\0';",
      "  return r;",
      "}"
    );
  }

  if (usedFns.has("getline") && isC) {
    lines.push(
      "static inline ssize_t __attribute__((unused)) __studio_getline(char **lineptr, size_t *n, FILE *stream) {",
      "  ssize_t r = getline(lineptr, n, stream);",
      "  if (r == -1 && stream == stdin && feof(stdin)) __studio_wait_for_input();",
      "  return r;",
      "}"
    );
  }

  if (!isC && (usesCin || usesCppGetline)) {
    lines.push(
      "#include <iostream>",
      "#include <string>",
      "static inline void __attribute__((unused)) __studio_check_cin_eof(void) {",
      "  std::cout.flush();",
      "  if (std::cin.peek() == std::char_traits<char>::eof()) __studio_wait_for_input();",
      "}"
    );
  }

  if (!isC && usesCppGetline) {
    lines.push(
      "template <typename TStream, typename TStr>",
      "static inline TStream& __studio_cpp_getline(TStream& is, TStr& str) {",
      "  if (static_cast<const void*>(&is) == static_cast<const void*>(&std::cin)) __studio_check_cin_eof();",
      "  return std::getline(is, str);",
      "}",
      "template <typename TStream, typename TStr, typename TDelim>",
      "static inline TStream& __studio_cpp_getline(TStream& is, TStr& str, TDelim delim) {",
      "  if (static_cast<const void*>(&is) == static_cast<const void*>(&std::cin)) __studio_check_cin_eof();",
      "  return std::getline(is, str, delim);",
      "}"
    );
  }

  lines.push("#pragma GCC diagnostic pop", `#line 1 "${safeFile}"`);

  return `${lines.join("\n")}\n${rewritten.code}`;
}

/**
 * Detecta metadatos de lenguaje y compilador Wandbox a partir de la ruta del archivo activo
 * y sus archivos compañeros.
 * @param {string} filePath
 * @param {Array<{ path?: string }>} [companionFiles=[]]
 */
function detectRunnerLanguage(filePath, companionFiles = []) {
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
  const extraSourceFiles = [];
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
    extraSourceFiles.push(relName);
  }

  return {
    effectiveMainFile,
    codes,
    extraSourceFiles,
    isC,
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
    isCppFamily,
    compiler,
    options
  } = resolveCompilationUnit({ activeFile, companionFiles });

  const rawOptions = isCppFamily ? ["-O0", "-Wall", "-fmax-errors=5", "-lm"] : [];
  if (extraSourceFiles.length > 0) {
    rawOptions.unshift(...extraSourceFiles);
  }

  return {
    compiler,
    code: effectiveMainFile.content || "",
    codes,
    options,
    stdin: String(stdin || ""),
    "compiler-option-raw": rawOptions.join("\n")
  };
}

/**
 * Construye el payload para el compilador offline Clang WASM en Web Worker.
 * @param {{ activeFile: { path: string, content: string }, companionFiles?: Array<{ path: string, content: string }>, stdin?: string }} params
 */
export function buildClangWasmPayload({ activeFile, companionFiles = [], stdin = "" }) {
  const {
    effectiveMainFile,
    codes,
    extraSourceFiles,
    isC,
    isCppFamily
  } = resolveCompilationUnit({ activeFile, companionFiles });

  const defaultMain = isC ? "main.c" : "main.cpp";
  const cleanMain = normalizePath(effectiveMainFile.path);
  const lastSlash = cleanMain.lastIndexOf("/");
  const mainFileName = sanitizeVirtualSourcePath(
    lastSlash >= 0 ? cleanMain.slice(lastSlash + 1) : cleanMain,
    defaultMain
  );

  const files = Object.create(null);
  files[mainFileName] = String(effectiveMainFile.content || "");
  for (const item of codes) {
    if (!item?.file || item.file.toLowerCase() === "program.wasm") continue;
    files[item.file] = String(item.code || "");
  }

  return {
    isC,
    isCppFamily,
    mainFileName,
    files,
    extraSources: extraSourceFiles.slice(),
    stdin: String(stdin || "")
  };
}

const WASM_WORKER_IDLE_TTL_MS = 120_000;
const WANDBOX_SLOW_THRESHOLD_MS = 5500;
const WANDBOX_FAILURE_COOLDOWN_MS = 120_000;
const MAX_WANDBOX_CACHE_ENTRIES = 8;
const WANDBOX_CACHE_TTL_MS = 60_000;
const wandboxResultCache = new Map();
const wandboxSessionTelemetry = {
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

function recordWandboxSuccess(durationMs) {
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    wandboxSessionTelemetry.recentLatenciesMs.push(durationMs);
    if (wandboxSessionTelemetry.recentLatenciesMs.length > 3) {
      wandboxSessionTelemetry.recentLatenciesMs.shift();
    }
  }
  wandboxSessionTelemetry.lastFailureAt = 0;
}

function recordWandboxFailure() {
  wandboxSessionTelemetry.lastFailureAt = Date.now();
}

function getWandboxAverageLatencyMs() {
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

function terminateWasmWorkerRef(workerRef) {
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
 * Ejecuta Clang WASM dentro de un Web Worker dedicado de módulo ES (`./clangWorker.js`).
 */
function compileAndRunClangWorker(
  wasmPayload,
  {
    timeoutMs = 90000,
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
    const createWorker = workerFactory || (() => new Worker(new URL("./clangWorker.js", import.meta.url), { type: "module" }));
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

/**
 * Parsea errores y advertencias de compilación devueltos por GCC / Clang / Rust / Go / Java / TypeScript / C#.
 * @param {string} output
 * @returns {Array<{ file?: string, line: number, column: number, severity: string, message: string, raw: string }>}
 */
export function parseGccErrors(output) {
  if (!output || typeof output !== "string") return [];
  const errors = [];
  const seen = new Set();
  const cleanParsedFile = (rawFile) => {
    const clean = String(rawFile || "")
      .trim()
      .replace(/\\/g, "/")
      .replace(/^\.\//, "")
      .replace(/^\/+/, "");
    if (!clean || clean.startsWith("<")) return "";
    return clean;
  };
  const pushIssue = (issue) => {
    const key = `${issue.line}:${issue.column}:${issue.severity}:${issue.message}`;
    if (seen.has(key)) return;
    seen.add(key);
    errors.push(issue);
  };

  const GCC_CONTEXT_LINE_RE =
    /^(?:in function\b|in file included from\b|at top level\b|from\s+[^\s:]+:\d+|in expansion of macro\b|expanded from macro\b|each undeclared identifier is reported only once\b|for each function it appears in\b|previous (?:definition|declaration) of\b|in instantiation of\b|required from\b)/i;

  // GCC / Clang / Go / Java / TypeScript pretty (`file:line:col - error TSxxxx: msg`)
  const regex = /(?:^|\n)([^\s:(]+):(\d+)(?::(\d+))?(?::\s*|\s+-\s+)(?:(fatal error|error|warning|note)(?:\s+([A-Z]{1,6}\d{1,6}))?:\s*)?([^\r\n]+)/gi;
  let match;
  while ((match = regex.exec(output)) !== null) {
    const file = cleanParsedFile(match[1]);
    const line = parseInt(match[2], 10);
    const column = match[3] ? parseInt(match[3], 10) : 1;
    const explicitSeverity = (match[4] || "").toLowerCase();
    if (explicitSeverity === "note") continue;
    const severity = explicitSeverity || "error";
    const diagCode = match[5] ? `${match[5]}: ` : "";
    const rawMessage = `${diagCode}${match[6].trim()}`
      .replace(/__studio_scanf\b/g, "scanf")
      .replace(/__studio_getchar\b/g, "getchar")
      .replace(/__studio_fgets\b/g, "fgets");
    if (rawMessage.includes("__studio_")) continue;
    if (!explicitSeverity && GCC_CONTEXT_LINE_RE.test(rawMessage)) continue;
    if (/^\d+\s+errors?\s+generated\.?$/i.test(rawMessage)) continue;
    if (/^compilation terminated\b/i.test(rawMessage)) continue;
    if (!isNaN(line)) {
      pushIssue({
        file,
        line,
        column,
        severity,
        message: rawMessage,
        raw: match[0].trim()
      });
    }
  }

  // TypeScript (tsc) & C# (csc / Roslyn / MSBuild): `archivo(linea,columna): error TSxxxx/CSxxxx: mensaje`
  const parenRegex = /(?:^|\n)([^\r\n(\n]{1,260})\((\d+)(?:,\s*(\d+))?\)\s*:\s*(fatal error|error|warning|note)(?:\s+([A-Z]{1,6}\d{1,6}))?:\s*([^\r\n]+)/gi;
  while ((match = parenRegex.exec(output)) !== null) {
    const file = cleanParsedFile(match[1]);
    const line = parseInt(match[2], 10);
    const column = match[3] ? parseInt(match[3], 10) : 1;
    const severity = (match[4] || "error").toLowerCase();
    if (severity === "note") continue;
    const diagCode = match[5] ? `${match[5]}: ` : "";
    const rawMessage = `${diagCode}${match[6].trim()}`;
    if (!isNaN(line)) {
      pushIssue({
        file,
        line,
        column,
        severity,
        message: rawMessage,
        raw: match[0].trim()
      });
    }
  }

  // Soporte para formato de error de Rust: error[E...]: mensaje \n  --> archivo:linea:columna
  const rustRegex = /(?:^|\n)(error(?:\[[^\]]+\])?|warning(?:\[[^\]]+\])?):\s*([^\r\n]+)\s*\n\s*-->\s*([^\s:]+):(\d+):(\d+)/gi;
  while ((match = rustRegex.exec(output)) !== null) {
    const severity = match[1].toLowerCase().startsWith("warning") ? "warning" : "error";
    const rawMessage = match[2].trim();
    const file = cleanParsedFile(match[3]);
    const line = parseInt(match[4], 10);
    const column = parseInt(match[5], 10);
    if (!isNaN(line)) {
      pushIssue({
        file,
        line,
        column,
        severity,
        message: rawMessage,
        raw: match[0].trim()
      });
    }
  }

  return errors;
}

/**
 * Monta la interfaz interactiva nativa del Runner C/C++ directamente en el DOM del modal
 * evitando el uso de iframes sandboxeados para una conectividad sin trabas con Wandbox y CodeMirror.
 * @param {HTMLElement} containerEl
 * @param {{
 *   activeFile: { path: string, shortName?: string, content: string },
 *   companionFiles?: Array<{ path: string, shortName?: string, content: string }>,
 *   onCompilerResult?: (res: { success: boolean, errors: Array<{ line: number, column: number, severity: string, message: string }> }) => void,
 *   onGoToLine?: (lineNum: number) => void,
 *   fetchFn?: typeof fetch
 * }} options
 * @returns {{ destroy: () => void, run: () => Promise<void> }}
 */
const C_STDIN_HISTORY_MAX = 10;
const C_STDIN_HISTORY_MAX_CHARS = 4000;

export function getCStdinHistoryKey(projectId) {
  return buildProjectHistoryStorageKey("ide.preview.cStdinHistory", projectId);
}

export function loadCStdinHistory(projectId, storage = (typeof localStorage !== "undefined" ? localStorage : null)) {
  return loadBoundedStorageHistory(
    getCStdinHistoryKey(projectId),
    storage,
    C_STDIN_HISTORY_MAX,
    C_STDIN_HISTORY_MAX_CHARS
  );
}

export function saveCStdinHistoryEntry(projectId, rawEntry, storage = (typeof localStorage !== "undefined" ? localStorage : null)) {
  return saveBoundedStorageHistoryEntry(
    getCStdinHistoryKey(projectId),
    rawEntry,
    storage,
    C_STDIN_HISTORY_MAX,
    C_STDIN_HISTORY_MAX_CHARS
  );
}

export function mountCRunnerView(containerEl, {
  activeFile,
  companionFiles = [],
  onCompilerResult = () => {},
  onGoToLine = () => {},
  onAskAiFix = null,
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
    : "Archivo único";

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
    modeSelect.setAttribute("aria-label", "Motor de compilación C/C++");
    modeSelect.title = "Auto intenta Wandbox y usa Clang WASM offline si no hay conexión";
    const opts = [
      { value: COMPILER_MODES.AUTO, label: "Auto (Wandbox → WASM)" },
      { value: COMPILER_MODES.WANDBOX, label: "Solo Wandbox (online)" },
      { value: COMPILER_MODES.WASM, label: "Clang WASM (offline)" }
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
  btnCompile.innerHTML = '<span data-icon="play"></span><span>Compilar y Ejecutar</span> <span class="c-key-hint" style="opacity:0.75;font-size:11px;">(Ctrl+Enter)</span>';

  const btnStop = document.createElement("button");
  btnStop.type = "button";
  btnStop.className = "btn btn-subtle btn-sm btn-c-stop";
  btnStop.title = "Detener la compilación o ejecución actual";
  btnStop.textContent = "Detener";
  btnStop.hidden = true;

  headerActions.append(btnStop, btnCompile);
  header.append(meta, headerActions);

  // 2. Modo avanzado: Tarjeta stdin colapsable para lote
  const hasInteractiveInput = /\b(scanf|cin|getline|getchar|fgets|gets)\b/.test(activeFile.content || "");
  const stdinDetails = document.createElement("details");
  stdinDetails.className = "c-stdin-details";
  const stdinSummary = document.createElement("summary");
  stdinSummary.className = "c-section-label c-stdin-summary";
  stdinSummary.textContent = "Entrada estándar por lotes (avanzado / batch stdin)";
  stdinDetails.appendChild(stdinSummary);

  const stdinCard = document.createElement("div");
  stdinCard.className = "c-stdin-card";

  const stdinHeader = document.createElement("div");
  stdinHeader.className = "c-stdin-header";
  const stdinLabel = document.createElement("label");
  stdinLabel.className = "c-section-label";
  stdinLabel.textContent = "Entrada estándar preconfigurada (lote completo):";
  const stdinHelp = document.createElement("span");
  stdinHelp.className = "c-stdin-help";
  stdinHelp.textContent = "Para enviar todas las entradas de antemano";
  stdinHeader.append(stdinLabel, stdinHelp);

  const stdinTextarea = document.createElement("textarea");
  stdinTextarea.className = "c-stdin-textarea code-font";
  stdinTextarea.placeholder = hasInteractiveInput
    ? "Opcional: Si querés enviar todo junto de una sola vez (ej: 1\\n10 20\\n5)..."
    : "Escribí aquí los datos de entrada por lotes...";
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
  stdinHistoryLabel.textContent = "Entradas recientes:";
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
      chip.className = "btn btn-subtle btn-xs c-stdin-history-chip code-font";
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
  btnClearStdin.className = "btn btn-subtle btn-sm btn-c-clear-stdin";
  btnClearStdin.textContent = "Limpiar";

  const btnSendStdin = document.createElement("button");
  btnSendStdin.type = "button";
  btnSendStdin.className = "btn btn-primary btn-sm btn-c-send-stdin";
  btnSendStdin.innerHTML = '<span data-icon="play"></span><span>Ejecutar por lotes</span>';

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
  termTitle.textContent = "Terminal Interactiva";
  const termStatus = document.createElement("span");
  termStatus.className = "c-term-status is-idle";
  termStatus.textContent = "Listo para compilar";
  termHeader.append(termTitle, termStatus);

  const termBody = document.createElement("div");
  termBody.className = "c-terminal-body code-font";
  termBody.textContent = "Iniciando compilador en Wandbox...";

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
    ? "Escribí tu respuesta aquí y presioná Enter..."
    : "Escribí un comando o datos y presioná Enter...";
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
  btnSendStep.innerHTML = '<span data-icon="play"></span><span>Enviar</span>';

  const btnReset = document.createElement("button");
  btnReset.type = "button";
  btnReset.className = "btn btn-subtle btn-sm btn-c-reset-step";
  btnReset.title = "Reiniciar la terminal interactiva desde el principio";
  btnReset.textContent = "Reiniciar";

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
        return;
      }
      sessionInputs.push(String(userInput));
      pushedInput = true;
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

    const runWasm = (wp) => {
      const resolvedPayload = wp || getLazyWasmPayload();
      if (wasmFn) {
        return wasmFn(resolvedPayload);
      }
      return compileAndRunClangWorker(resolvedPayload, {
        timeoutMs: 90000,
        signal: activeRequestController?.signal || null,
        workerFactory,
        workerRef: wasmWorkerRef,
        onPhase: (phase) => {
          if (isDestroyed) return;
          if (phase === "loading-toolchain") {
            termStatus.textContent = "Descargando Clang WASM (~23 MB, 1ra vez)...";
          } else if (phase === "compiling") {
            termStatus.textContent = "Compilando offline en Clang WASM...";
          } else if (phase === "running-cached") {
            termStatus.textContent = "Ejecutando binario WASM en caché local...";
          } else if (phase === "running") {
            termStatus.textContent = "Ejecutando binario WebAssembly...";
          }
        }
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
        termStatus.className = "c-term-status is-err";
        termStatus.textContent = `Falló compilación / ejecución (código ${res.status}) — ${ms} ms`;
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
              errLineEl.addEventListener("click", (evt) => {
                evt?.stopPropagation?.();
                onGoToLine(targetLine);
              }, errLineOpts);
              errLineEl.addEventListener("keydown", (evt) => {
                if (evt.key === "Enter" || evt.key === " ") {
                  evt.preventDefault();
                  evt.stopPropagation();
                  onGoToLine(targetLine);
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
          compBlock.textContent = rawErrText || "Error de compilación desconocido";
        }

        if (cleanResStdout.trim()) {
          const outDiv = document.createElement("div");
          outDiv.className = "c-term-stdout";
          outDiv.textContent = sanitizeLoopOutput(cleanResStdout);
          termBody.appendChild(outDiv);
        }
        termBody.appendChild(compBlock);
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
        } else if (waitingForInput) {
          const waitDiv = document.createElement("div");
          waitDiv.className = "c-term-hint";
          waitDiv.textContent = "(El programa espera que ingreses un valor abajo...)";
          termBody.appendChild(waitDiv);
        } else {
          const emptyDiv = document.createElement("div");
          emptyDiv.className = "c-term-hint";
          emptyDiv.textContent = "(El programa terminó sin producir salida en stdout ni stderr).";
          termBody.appendChild(emptyDiv);
        }

        if (res.stderr) {
          const errDiv = document.createElement("div");
          errDiv.className = "c-term-stderr";
          errDiv.textContent = res.stderr;
          termBody.appendChild(errDiv);
        }
      } else {
        // PASO N: Interacción del usuario
        const userLine = document.createElement("div");
        userLine.className = "c-term-user-line";
        userLine.innerHTML = `<span class="c-term-user-prompt">&gt;</span> <span class="c-term-user-text">${escapeHtml(userInput)}</span>`;
        appendTermNode(userLine);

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
        }

        if (res.stderr) {
          const errDiv = document.createElement("div");
          errDiv.className = "c-term-stderr";
          errDiv.textContent = res.stderr;
          appendTermNode(errDiv);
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
        return;
      }
      termStatus.className = "c-term-status is-err";
      termStatus.textContent = "Error de red / API";
      const errDiv = document.createElement("div");
      errDiv.className = "c-term-stderr";
      errDiv.textContent = `Error al conectar con la API de compilación: ${err.message}`;
      termBody.appendChild(errDiv);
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
