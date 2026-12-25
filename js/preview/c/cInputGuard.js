/**
 * Guardián interactivo de entrada estándar, helpers de delta/historial de terminal,
 * parser de errores GCC/Clang/Rust/Go/Java/TS/C# e historial persistente de stdin para C/C++.
 */

import {
  buildProjectHistoryStorageKey,
  loadBoundedStorageHistory,
  saveBoundedStorageHistoryEntry
} from "../previewUtils.js";
import { CONTROL_CHARS_GLOBAL_RE } from "../../security/credentialGuard.js";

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
  return /\b(?:(?:public|private|internal|static|async)\s+)*(?:int|void|auto|signed|Task(?:<int>)?|fn|func)\s+[mM]ain\s*(?:\([^)]*\)|!\s*\(|\(\s*\))\s*(?:noexcept(?:\([^)]*\))?\s*)?(?:throws\s+[A-Za-z0-9_.,\s<>]+)?(?:->\s*[A-Za-z0-9_:<>(),\s[\]&'"]+\s*)?\{/m.test(stripped);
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

const C_GUARDED_INPUT_FNS = new Set([
  "scanf",
  "getchar",
  "fgets",
  "getc",
  "fgetc",
  "fscanf",
  "gets"
]);

const CPP_CIN_READ_METHODS = new Set([
  "get",
  "getline",
  "read",
  "readsome",
  "ignore"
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

  const getCinGuardExpr = (afterPos) => {
    if (src[afterPos] === ">" && src[afterPos + 1] === ">") {
      return "(__studio_check_cin_eof(true), std::cin)";
    }
    if (src[afterPos] === ".") {
      const mStart = skipWsAndComments(afterPos + 1);
      if (mStart < len && /[A-Za-z_]/.test(src[mStart])) {
        let mEnd = mStart + 1;
        while (mEnd < len && /[A-Za-z0-9_]/.test(src[mEnd])) mEnd += 1;
        const mName = src.slice(mStart, mEnd);
        if (CPP_CIN_READ_METHODS.has(mName)) {
          return "(__studio_check_cin_eof(false), std::cin)";
        }
      }
    }
    return null;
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

    // Raw string literals en C++: R"delim(...)delim"
    if (!isC && ch === "R" && src[i + 1] === '"') {
      const openParen = src.indexOf("(", i + 2);
      if (openParen !== -1) {
        const delim = src.slice(i + 2, openParen);
        if (delim.length <= 16 && !/[\s()\\]/.test(delim)) {
          const closeSeq = `)${delim}"`;
          const closeIdx = src.indexOf(closeSeq, openParen + 1);
          const end = closeIdx === -1 ? len : closeIdx + closeSeq.length;
          out.push(src.slice(i, end));
          prevSig = lastSig;
          lastSig = '"';
          i = end;
          lineStart = false;
          continue;
        }
      }
    }

    // Literales numéricos (soporta separadores de dígitos C++14: 1'000'000)
    if (/[0-9]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len) {
        const nc = src[i];
        if (/[A-Za-z0-9_.]/.test(nc)) {
          i += 1;
          continue;
        }
        if (nc === "'" && i + 1 < len && /[0-9A-Za-z_]/.test(src[i + 1])) {
          i += 2;
          continue;
        }
        break;
      }
      out.push(src.slice(start, i));
      prevSig = lastSig;
      lastSig = "0";
      lineStart = false;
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
            if (memberName === "cin") {
              const cinExpr = getCinGuardExpr(afterMember);
              if (cinExpr) {
                usesCin = true;
                out.push(cinExpr);
                prevSig = "::";
                lastSig = "cin";
                i = memberEnd;
                continue;
              }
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
        if (!isC && ident === "cin") {
          const cinExpr = getCinGuardExpr(afterIdent);
          if (cinExpr) {
            usesCin = true;
            out.push(cinExpr);
            prevSig = lastSig;
            lastSig = ident;
            continue;
          }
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
      "#ifndef _POSIX_C_SOURCE",
      "#define _POSIX_C_SOURCE 200809L",
      "#endif",
      "#include <sys/types.h>",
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
      "#include <istream>",
      "#include <string>",
      "static inline void __attribute__((unused)) __studio_check_cin_eof(bool skipWs = false) {",
      "  std::cout.flush();",
      "  if (std::cin.fail() && !std::cin.eof()) return;",
      "  if (skipWs && (std::cin.flags() & std::ios_base::skipws)) std::cin >> std::ws;",
      "  if (std::cin.eof() || std::cin.peek() == std::char_traits<char>::eof()) __studio_wait_for_input();",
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
      .replace(/__studio_fscanf\b/g, "fscanf")
      .replace(/__studio_getchar\b/g, "getchar")
      .replace(/__studio_getc\b/g, "getc")
      .replace(/__studio_fgetc\b/g, "fgetc")
      .replace(/__studio_fgets\b/g, "fgets")
      .replace(/__studio_gets\b/g, "gets")
      .replace(/__studio_getline\b/g, "getline")
      .replace(/__studio_cpp_getline\b/g, "std::getline")
      .replace(/__studio_check_cin_eof\b/g, "std::cin");
    if (/__studio_wait_for_input\b/.test(rawMessage)) continue;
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
