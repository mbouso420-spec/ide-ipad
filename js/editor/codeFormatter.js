import {
  getIndentSize,
  HTML_VOID_TAGS,
  JS_REGEX_PREFIX_KEYWORDS,
  normalizeLanguageId
} from "./languageConfig.js";

const VOID_HTML_TAGS = new Set(["!doctype", ...HTML_VOID_TAGS]);

const RAW_HTML_TAGS = new Set(["pre", "textarea", "script", "style"]);
const RAW_HTML_CLOSE_REGEXES = new Map(
  Array.from(RAW_HTML_TAGS, (tag) => [tag, new RegExp(`</${tag}\\s*>`, "i")])
);
const RAW_HTML_CLOSE_SCAN_REGEXES = new Map(
  Array.from(RAW_HTML_TAGS, (tag) => [tag, new RegExp(`</${tag}\\s*>`, "ig")])
);
const HTML_TAG_HEAD_STICKY_RE = /<(\/?)([!a-zA-Z][a-zA-Z0-9:-]*)/y;
const RUST_CHAR_LITERAL_RE = /'(?:\\(?:[nrt\\'"0]|x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]{1,6}\})|[^'\\\r\n])'/y;

const BRACE_LANGUAGES = new Set([
  "js",
  "ts",
  "tsx",
  "c",
  "cpp",
  "java",
  "csharp",
  "rust",
  "go"
]);

const SQL_KEYWORDS = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "AND",
  "OR",
  "NOT",
  "IN",
  "IS",
  "NULL",
  "AS",
  "ON",
  "JOIN",
  "INNER",
  "LEFT",
  "RIGHT",
  "OUTER",
  "CROSS",
  "GROUP",
  "BY",
  "HAVING",
  "ORDER",
  "ASC",
  "DESC",
  "LIMIT",
  "OFFSET",
  "DISTINCT",
  "UNION",
  "EXCEPT",
  "INTERSECT",
  "ALL",
  "LIKE",
  "ILIKE",
  "BETWEEN",
  "WITH",
  "RECURSIVE",
  "OVER",
  "PARTITION",
  "WINDOW",
  "COUNT",
  "SUM",
  "AVG",
  "MIN",
  "MAX",
  "COALESCE",
  "IFNULL",
  "CAST",
  "ROW_NUMBER",
  "RANK",
  "RETURNING",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "CREATE",
  "TABLE",
  "IF",
  "EXISTS",
  "PRIMARY",
  "KEY",
  "AUTOINCREMENT",
  "DEFAULT",
  "UNIQUE",
  "FOREIGN",
  "REFERENCES",
  "DROP",
  "ALTER",
  "ADD",
  "INDEX",
  "VIEW",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "INTEGER",
  "TEXT",
  "REAL",
  "BLOB",
  "BOOLEAN",
  "TIMESTAMP",
  "PRAGMA"
]);

function normalizeLineEndings(text) {
  return String(text ?? "").replace(/\r\n?/g, "\n");
}

function finalizeOutput(lines, rawLineIndices = null, maxConsecutiveBlanks = 1) {
  const out = [];
  let consecutiveBlanks = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (rawLineIndices?.has(i)) {
      consecutiveBlanks = 0;
      out.push(line);
    } else if (line === "") {
      consecutiveBlanks += 1;
      if (consecutiveBlanks <= maxConsecutiveBlanks) {
        out.push("");
      }
    } else {
      consecutiveBlanks = 0;
      out.push(line);
    }
  }
  while (out.length > 0 && out[0] === "") out.shift();
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  if (out.length === 0) return "";
  return `${out.join("\n")}\n`;
}

function canStartRegexLiteral(prevNonSpace, prevWord = "") {
  return (
    prevNonSpace === "" ||
    "=([,:;!&|?~^+-*/%<>{}\n".includes(prevNonSpace) ||
    JS_REGEX_PREFIX_KEYWORDS.has(prevWord)
  );
}

function formatBraceCode(code, lang, indentSize) {
  const unit = " ".repeat(indentSize);
  const rawLines = normalizeLineEndings(code).split("\n");
  const isPreprocessorLang = lang === "c" || lang === "cpp" || lang === "csharp";
  const hasRegexLiterals = lang === "js" || lang === "ts" || lang === "tsx";
  const hasRawBackticks = lang === "go";
  const hasLifetimes = lang === "rust";
  const isCppLike = lang === "cpp" || lang === "c";
  const isCSharp = lang === "csharp";

  const out = [];
  const rawLineIndices = new Set();
  let braceDepth = 0;
  // Cada marco de llave guarda si pertenece a un bloque switch/select y si tiene un case activo
  const caseStack = [];
  let activeCaseCount = 0;
  let pendingSwitch = false;
  let switchParenDepth = 0;
  let inBlockComment = false;
  let inGoRawString = false;
  let inCSharpVerbatim = false;
  let cSharpRawDelim = "";
  let cppRawEndMarker = "";
  let rustRawHashLen = -1;
  let templateStack = [];

  for (const rawLine of rawLines) {
    const insideLiteralTemplate =
      templateStack.length > 0 &&
      templateStack[templateStack.length - 1].exprDepth === 0;
    const inRawMulti = Boolean(inGoRawString || inCSharpVerbatim || cppRawEndMarker || cSharpRawDelim || rustRawHashLen >= 0);

    if (inRawMulti || insideLiteralTemplate) {
      rawLineIndices.add(out.length);
      out.push(rawLine);
    } else if (inBlockComment) {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        out.push("");
      } else {
        const extraCase = activeCaseCount;
        const pad = unit.repeat(Math.max(0, braceDepth + extraCase));
        out.push(trimmed.startsWith("*") ? `${pad} ${trimmed}` : `${pad}${trimmed}`);
      }
    } else {
      const trimmed = rawLine.trim();
      if (!trimmed) {
        out.push("");
      } else if (isPreprocessorLang && trimmed.startsWith("#")) {
        out.push(trimmed);
      } else {
        // Deducción previa de llaves de cierre al inicio de la línea
        let leadingCloseCount = 0;
        let idx = 0;
        while (idx < trimmed.length) {
          const ch = trimmed[idx];
          if (ch === "}") {
            leadingCloseCount += 1;
            idx += 1;
          } else if (ch === " " || ch === "\t") {
            idx += 1;
          } else {
            break;
          }
        }

        const inSwitchBlock = caseStack.length > 0 && caseStack[caseStack.length - 1].isSwitch;
        const isCaseLabel =
          inSwitchBlock &&
          (/^case\b[\s\S]*:/.test(trimmed) || /^default\s*:/.test(trimmed));

        let displayDepth = braceDepth - leadingCloseCount;
        if (displayDepth < 0) displayDepth = 0;

        let activeCasesBeforeLine = activeCaseCount;
        if (leadingCloseCount > 0) {
          for (let k = 0; k < leadingCloseCount && k < caseStack.length; k += 1) {
            if (caseStack[caseStack.length - 1 - k].inCase) {
              activeCasesBeforeLine -= 1;
            }
          }
        } else if (isCaseLabel && caseStack.length > 0 && caseStack[caseStack.length - 1].inCase) {
          activeCasesBeforeLine -= 1;
        }

        const totalIndent = Math.max(0, displayDepth + Math.max(0, activeCasesBeforeLine));
        out.push(`${unit.repeat(totalIndent)}${trimmed}`);
      }
    }

    const braceDepthBeforeLine = braceDepth;
    const caseTopIdxBeforeLine = caseStack.length - 1;
    // Avanzar el escáner léxico sobre la línea cruda para actualizar estado hacia la siguiente línea
    let quote = "";
    let prevNonSpace = "";
    let prevWord = "";
    const trimmedForCase = rawLine.trim();
    const inSwitchBeforeLine = caseStack.length > 0 && caseStack[caseStack.length - 1].isSwitch;
    const startsCase =
      !inBlockComment &&
      !inRawMulti &&
      !(templateStack.length > 0 && templateStack[templateStack.length - 1].exprDepth === 0) &&
      inSwitchBeforeLine &&
      (/^case\b[\s\S]*:/.test(trimmedForCase) || /^default\s*:/.test(trimmedForCase));

    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i];
      const next = rawLine[i + 1] || "";

      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          i += 1;
        }
        continue;
      }

      if (
        templateStack.length > 0 &&
        templateStack[templateStack.length - 1].exprDepth === 0
      ) {
        if (ch === "\\") {
          i += 1;
          continue;
        }
        if (ch === "`") {
          templateStack.pop();
          prevNonSpace = ")";
          prevWord = "";
          continue;
        }
        if (ch === "$" && next === "{") {
          templateStack[templateStack.length - 1].exprDepth = 1;
          braceDepth += 1;
          caseStack.push({ inCase: false, isSwitch: false });
          i += 1;
          prevNonSpace = "{";
          prevWord = "";
          continue;
        }
        continue;
      }

      if (inGoRawString) {
        if (ch === "`") {
          inGoRawString = false;
          prevNonSpace = ")";
          prevWord = "";
        }
        continue;
      }

      if (inCSharpVerbatim) {
        if (ch === '"') {
          if (next === '"') {
            i += 1;
          } else {
            inCSharpVerbatim = false;
            prevNonSpace = ")";
            prevWord = "";
          }
        }
        continue;
      }

      if (cppRawEndMarker) {
        if (rawLine.startsWith(cppRawEndMarker, i)) {
          i += cppRawEndMarker.length - 1;
          cppRawEndMarker = "";
          prevNonSpace = ")";
          prevWord = "";
        }
        continue;
      }

      if (rustRawHashLen >= 0) {
        if (ch === '"') {
          let hashes = 0;
          while (hashes < rustRawHashLen && rawLine[i + 1 + hashes] === "#") hashes += 1;
          if (hashes === rustRawHashLen) {
            i += hashes;
            rustRawHashLen = -1;
            prevNonSpace = ")";
            prevWord = "";
          }
        }
        continue;
      }

      if (cSharpRawDelim) {
        if (rawLine.startsWith(cSharpRawDelim, i)) {
          i += cSharpRawDelim.length - 1;
          cSharpRawDelim = "";
          prevNonSpace = ")";
          prevWord = "";
        }
        continue;
      }

      if (quote) {
        if (ch === "\\") {
          i += 1;
          continue;
        }
        if (ch === quote) {
          quote = "";
          prevNonSpace = ")";
          prevWord = "";
        }
        continue;
      }

      if (ch === "/" && next === "/") {
        break;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 1;
        continue;
      }
      if (isCppLike && ch >= "0" && ch <= "9") {
        // Consumir literales numéricos C/C++ incluyendo separadores de dígitos C++14 (1'000'000, 0xFF'AA)
        let j = i + 1;
        while (j < rawLine.length) {
          const nc = rawLine[j];
          if ((nc >= "0" && nc <= "9") || (nc >= "a" && nc <= "z") || (nc >= "A" && nc <= "Z") || nc === "." || nc === "_") {
            j += 1;
          } else if (nc === "'" && j + 1 < rawLine.length && /[0-9a-fA-F]/.test(rawLine[j + 1])) {
            j += 2;
          } else {
            break;
          }
        }
        prevNonSpace = "0";
        prevWord = "";
        i = j - 1;
        continue;
      }
      if (isCppLike && ch === "R" && next === '"' && !/[A-Za-z0-9_$]/.test(prevWord)) {
        const parenOffset = rawLine.indexOf("(", i + 2);
        if (parenOffset !== -1) {
          const delim = rawLine.slice(i + 2, parenOffset);
          if (delim.length <= 16 && !/[\s()\\]/.test(delim)) {
            cppRawEndMarker = `)${delim}"`;
            i = parenOffset;
            prevWord = "";
            continue;
          }
        }
      }
      if (hasLifetimes && (ch === "r" || (ch === "b" && next === "r")) && !/[A-Za-z0-9_$]/.test(prevWord)) {
        const startPos = ch === "b" ? i + 2 : i + 1;
        let k = startPos;
        while (rawLine[k] === "#") k += 1;
        if (rawLine[k] === '"') {
          rustRawHashLen = k - startPos;
          i = k;
          prevWord = "";
          continue;
        }
      }
      if ((isCSharp || lang === "java") && ch === '"' && next === '"' && rawLine[i + 2] === '"') {
        let k = i;
        while (rawLine[k] === '"') k += 1;
        cSharpRawDelim = '"'.repeat(k - i);
        i = k - 1;
        prevWord = "";
        continue;
      }
      if (isCSharp && ch === "@" && (next === '"' || (next === "$" && rawLine[i + 2] === '"'))) {
        const quoteStart = next === "$" ? i + 2 : i + 1;
        let j = quoteStart + 1;
        let closedVerbatim = false;
        while (j < rawLine.length) {
          if (rawLine[j] === '"') {
            if (rawLine[j + 1] === '"') {
              j += 2;
              continue;
            }
            closedVerbatim = true;
            break;
          }
          j += 1;
        }
        if (closedVerbatim) {
          i = j;
          prevNonSpace = ")";
          prevWord = "";
          continue;
        }
        inCSharpVerbatim = true;
        i = quoteStart;
        prevWord = "";
        continue;
      }
      if (ch === "'" && hasLifetimes) {
        RUST_CHAR_LITERAL_RE.lastIndex = i;
        if (RUST_CHAR_LITERAL_RE.test(rawLine)) {
          i = RUST_CHAR_LITERAL_RE.lastIndex - 1;
          prevNonSpace = ")";
          prevWord = "";
          continue;
        }
        // Lifetime de Rust ('a, 'static, '_): avanzar sin abrir comilla de texto
        let j = i + 1;
        while (j < rawLine.length && /[A-Za-z0-9_]/.test(rawLine[j])) j += 1;
        i = Math.max(i, j - 1);
        prevNonSpace = "'";
        prevWord = "";
        continue;
      }
      if (ch === "'" || ch === '"') {
        quote = ch;
        prevWord = "";
        continue;
      }
      if (ch === "`" && hasRawBackticks) {
        inGoRawString = true;
        prevWord = "";
        continue;
      }
      if (ch === "`" && hasRegexLiterals) {
        templateStack.push({ exprDepth: 0 });
        prevWord = "";
        continue;
      }
      if (ch === "/" && hasRegexLiterals && prevNonSpace !== "<" && canStartRegexLiteral(prevNonSpace, prevWord)) {
        // Consumir regex literal hasta / sin escapar
        let inRegexClass = false;
        let j = i + 1;
        let closed = false;
        while (j < rawLine.length) {
          const rc = rawLine[j];
          if (rc === "\\") {
            j += 2;
            continue;
          }
          if (rc === "[") inRegexClass = true;
          else if (rc === "]" && inRegexClass) inRegexClass = false;
          else if (rc === "/" && !inRegexClass) {
            closed = true;
            break;
          }
          j += 1;
        }
        if (closed) {
          i = j;
          prevNonSpace = ")";
          prevWord = "";
          continue;
        }
      }

      if (
        templateStack.length > 0 &&
        templateStack[templateStack.length - 1].exprDepth > 0
      ) {
        if (ch === "{") {
          templateStack[templateStack.length - 1].exprDepth += 1;
        } else if (ch === "}") {
          templateStack[templateStack.length - 1].exprDepth -= 1;
          if (templateStack[templateStack.length - 1].exprDepth === 0) {
            if (braceDepth > 0) braceDepth -= 1;
            const popped = caseStack.length > 0 ? caseStack.pop() : null;
            if (popped?.inCase) activeCaseCount -= 1;
            prevNonSpace = "";
            prevWord = "";
            continue;
          }
        }
      }

      if (/[A-Za-z_$]/.test(ch)) {
        let j = i + 1;
        while (j < rawLine.length && /[A-Za-z0-9_$]/.test(rawLine[j])) {
          j += 1;
        }
        const word = rawLine.slice(i, j);
        prevWord = prevNonSpace === "." ? "" : word;
        if (prevWord === "switch" || (lang === "go" && prevWord === "select")) {
          pendingSwitch = true;
          switchParenDepth = 0;
        }
        prevNonSpace = word[word.length - 1];
        i = j - 1;
        continue;
      }

      if (pendingSwitch) {
        if (ch === "(") {
          switchParenDepth += 1;
        } else if (ch === ")") {
          switchParenDepth = Math.max(0, switchParenDepth - 1);
        } else if (ch === ";" && switchParenDepth === 0) {
          pendingSwitch = false;
        }
      }

      if (ch === "{") {
        const opensSwitch = pendingSwitch && switchParenDepth === 0;
        if (opensSwitch) {
          pendingSwitch = false;
        }
        braceDepth += 1;
        caseStack.push({ inCase: false, isSwitch: opensSwitch });
      } else if (ch === "}") {
        if (braceDepth > 0) braceDepth -= 1;
        const popped = caseStack.length > 0 ? caseStack.pop() : null;
        if (popped?.inCase) activeCaseCount -= 1;
      } else if (hasRegexLiterals && ((ch === "+" && next === "+") || (ch === "-" && next === "-"))) {
        // Postfix/prefix ++ y -- terminan o preceden un operando, nunca un literal /regex/
        i += 1;
        prevWord = "";
        prevNonSpace = ")";
        continue;
      }

      if (!/\s/.test(ch)) {
        prevWord = "";
        prevNonSpace = ch;
      }
    }

    if (startsCase && caseTopIdxBeforeLine >= 0 && caseTopIdxBeforeLine < caseStack.length) {
      const nextCaseVal = braceDepth <= braceDepthBeforeLine;
      if (caseStack[caseTopIdxBeforeLine].inCase !== nextCaseVal) {
        caseStack[caseTopIdxBeforeLine].inCase = nextCaseVal;
        activeCaseCount += nextCaseVal ? 1 : -1;
      }
    }
  }

  return finalizeOutput(out, rawLineIndices);
}

function trimTrailingInlineSpaces(chunks) {
  while (chunks.length > 0) {
    const last = chunks[chunks.length - 1];
    const trimmedLast = last.replace(/[ \t]+$/, "");
    if (trimmedLast.length === 0) {
      chunks.pop();
    } else {
      if (trimmedLast.length !== last.length) {
        chunks[chunks.length - 1] = trimmedLast;
      }
      return trimmedLast.endsWith("\n");
    }
  }
  return false;
}

function formatCss(code, indentSize) {
  const unit = " ".repeat(indentSize);
  const src = normalizeLineEndings(code);

  // Fase 1: expandir reglas de una sola línea fuera de strings, comentarios y paréntesis url(...)
  const chunks = [];
  let inComment = false;
  let commentInline = false;
  let quote = "";
  let parenDepth = 0;

  const isChunkBoundaryBeforeComment = () => {
    for (let idx = chunks.length - 1; idx >= 0; idx -= 1) {
      const part = chunks[idx];
      for (let c = part.length - 1; c >= 0; c -= 1) {
        const ch = part[c];
        if (ch === "\n" || ch === "{" || ch === "}" || ch === ";") return true;
        if (ch !== " " && ch !== "\t" && ch !== "\r") return false;
      }
    }
    return true;
  };

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1] || "";

    if (inComment) {
      chunks.push(ch);
      if (ch === "*" && next === "/") {
        chunks.push("/");
        inComment = false;
        i += 1;
        let sawNewline = false;
        while (i + 1 < src.length && /[ \t\n]/.test(src[i + 1])) {
          if (src[i + 1] === "\n") sawNewline = true;
          i += 1;
        }
        chunks.push(sawNewline || !commentInline || i + 1 >= src.length ? "\n" : " ");
      }
      continue;
    }

    if (quote) {
      chunks.push(ch);
      if (ch === "\\") {
        if (i + 1 < src.length) {
          i += 1;
          chunks.push(src[i]);
        }
        continue;
      }
      if (ch === quote) quote = "";
      continue;
    }

    if (ch === "/" && next === "*") {
      inComment = true;
      commentInline = !isChunkBoundaryBeforeComment();
      chunks.push("/*");
      i += 1;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      chunks.push(ch);
      continue;
    }

    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;

    if (parenDepth === 0) {
      if (ch === "{") {
        const endsWithNewline = trimTrailingInlineSpaces(chunks);
        if (chunks.length > 0 && !endsWithNewline) {
          chunks.push(" ");
        }
        chunks.push("{\n");
        while (i + 1 < src.length && /[ \t\n]/.test(src[i + 1])) i += 1;
        continue;
      }
      if (ch === "}") {
        const endsWithNewline = trimTrailingInlineSpaces(chunks);
        if (chunks.length > 0 && !endsWithNewline) {
          chunks.push("\n");
        }
        chunks.push("}\n");
        while (i + 1 < src.length && /[ \t\n]/.test(src[i + 1])) i += 1;
        continue;
      }
      if (ch === ";") {
        chunks.push(";\n");
        while (i + 1 < src.length && /[ \t\n]/.test(src[i + 1])) i += 1;
        continue;
      }
    }

    chunks.push(ch);
  }

  const expanded = chunks.join("");

  // Fase 2: indentar por profundidad de llaves respetando comentarios
  const lines = expanded.split("\n");
  const out = [];
  let depth = 0;
  let commentLine = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      out.push("");
      continue;
    }

    if (commentLine) {
      out.push(`${unit.repeat(depth)} ${trimmed}`);
      if (trimmed.includes("*/")) commentLine = false;
      continue;
    }

    let leadingCloses = 0;
    while (leadingCloses < trimmed.length && trimmed[leadingCloses] === "}") {
      leadingCloses += 1;
    }
    const printDepth = Math.max(0, depth - leadingCloses);
    out.push(`${unit.repeat(printDepth)}${trimmed}`);
    if (printDepth === 0 && trimmed === "}") {
      out.push("");
    }

    // Actualizar depth fuera de strings/comentarios
    let q = "";
    for (let i = 0; i < trimmed.length; i += 1) {
      const c = trimmed[i];
      const n = trimmed[i + 1] || "";
      if (q) {
        if (c === "\\") i += 1;
        else if (c === q) q = "";
        continue;
      }
      if (c === "/" && n === "*") {
        const endIdx = trimmed.indexOf("*/", i + 2);
        if (endIdx === -1) {
          commentLine = true;
          break;
        }
        i = endIdx + 1;
        continue;
      }
      if (c === "'" || c === '"') {
        q = c;
        continue;
      }
      if (c === "{") depth += 1;
      else if (c === "}" && depth > 0) depth -= 1;
    }
  }

  return finalizeOutput(out);
}

function scanHtmlTagsInLine(trimmed, startIdx = 0, pendingOpenTag = null) {
  let delta = 0;
  let inComment = false;
  let rawTag = null;
  let openTagState = pendingOpenTag ? { ...pendingOpenTag } : null;

  const finalizeTag = (isClosing, tagName, selfClosing, afterCloseIdx) => {
    if (isClosing) {
      delta -= 1;
      return { resumeIdx: afterCloseIdx, stop: false };
    }
    if (VOID_HTML_TAGS.has(tagName) || selfClosing) {
      return { resumeIdx: afterCloseIdx, stop: false };
    }
    delta += 1;
    if (RAW_HTML_TAGS.has(tagName)) {
      const closeRe = RAW_HTML_CLOSE_SCAN_REGEXES.get(tagName);
      let closeMatch = null;
      if (closeRe) {
        closeRe.lastIndex = afterCloseIdx + 1;
        closeMatch = closeRe.exec(trimmed);
      }
      if (closeMatch) {
        delta -= 1;
        return { resumeIdx: closeMatch.index + closeMatch[0].length - 1, stop: false };
      }
      rawTag = tagName;
      return { resumeIdx: trimmed.length, stop: true };
    }
    return { resumeIdx: afterCloseIdx, stop: false };
  };

  for (let i = startIdx; i < trimmed.length; i += 1) {
    if (openTagState) {
      const ch = trimmed[i];
      if (openTagState.attrQuote) {
        if (ch === openTagState.attrQuote) openTagState.attrQuote = "";
      } else if (ch === '"' || ch === "'") {
        openTagState.attrQuote = ch;
      } else if (ch === ">") {
        const prevNonSpace = trimmed.slice(0, i).trimEnd();
        const selfClosing = prevNonSpace.endsWith("/");
        const { isClosing, tagName } = openTagState;
        openTagState = null;
        const step = finalizeTag(isClosing, tagName, selfClosing, i);
        i = step.resumeIdx;
        if (step.stop) break;
      }
      continue;
    }

    if (inComment) {
      if (trimmed.startsWith("-->", i)) {
        inComment = false;
        i += 2;
      }
      continue;
    }
    if (trimmed.startsWith("<!--", i)) {
      inComment = true;
      i += 3;
      continue;
    }
    if (trimmed[i] !== "<") continue;

    HTML_TAG_HEAD_STICKY_RE.lastIndex = i;
    const headMatch = HTML_TAG_HEAD_STICKY_RE.exec(trimmed);
    if (!headMatch) continue;

    const isClosing = Boolean(headMatch[1]);
    const tagName = headMatch[2].toLowerCase();
    let j = HTML_TAG_HEAD_STICKY_RE.lastIndex;
    let attrQuote = "";

    while (j < trimmed.length) {
      const ch = trimmed[j];
      if (attrQuote) {
        if (ch === attrQuote) attrQuote = "";
      } else if (ch === '"' || ch === "'") {
        attrQuote = ch;
      } else if (ch === ">") {
        break;
      }
      j += 1;
    }

    if (j >= trimmed.length) {
      openTagState = { isClosing, tagName, attrQuote };
      break;
    }

    let attrEnd = j - 1;
    while (attrEnd >= HTML_TAG_HEAD_STICKY_RE.lastIndex && (trimmed[attrEnd] === " " || trimmed[attrEnd] === "\t")) {
      attrEnd -= 1;
    }
    const isSelfClosing = attrEnd >= HTML_TAG_HEAD_STICKY_RE.lastIndex && trimmed[attrEnd] === "/";
    const step = finalizeTag(isClosing, tagName, isSelfClosing, j);
    i = step.resumeIdx;
    if (step.stop) break;
  }

  return { delta, inComment, rawTag, pendingOpenTag: openTagState };
}

function formatHtml(code, indentSize) {
  const unit = " ".repeat(indentSize);
  const lines = normalizeLineEndings(code).split("\n");
  const out = [];
  const rawLineIndices = new Set();
  let depth = 0;
  let inComment = false;
  let rawTag = null;
  let pendingOpenTag = null;

  const applyHtmlScan = (str, startIdx = 0, pending = null) => {
    const scanned = scanHtmlTagsInLine(str, startIdx, pending);
    depth = Math.max(0, depth + scanned.delta);
    inComment = scanned.inComment;
    rawTag = scanned.rawTag;
    pendingOpenTag = scanned.pendingOpenTag;
  };

  for (const rawLine of lines) {
    if (rawTag) {
      const closeRe = RAW_HTML_CLOSE_REGEXES.get(rawTag);
      const closeMatch = closeRe ? closeRe.exec(rawLine) : null;
      if (closeMatch) {
        rawTag = null;
        if (depth > 0) depth -= 1;
        out.push(rawLine.trim().startsWith("</") ? `${unit.repeat(depth)}${rawLine.trim()}` : rawLine);
        const afterCloseIdx = closeMatch.index + closeMatch[0].length;
        if (afterCloseIdx < rawLine.length) {
          const rest = rawLine.slice(afterCloseIdx).trim();
          if (rest) {
            applyHtmlScan(rest);
          }
        }
      } else {
        if (rawTag === "pre" || rawTag === "textarea") {
          rawLineIndices.add(out.length);
        }
        out.push(rawLine);
      }
      continue;
    }

    if (inComment) {
      const trimmed = rawLine.trim();
      out.push(trimmed ? `${unit.repeat(depth)}${trimmed}` : "");
      const endIdx = trimmed.indexOf("-->");
      if (endIdx !== -1) {
        applyHtmlScan(trimmed, endIdx + 3);
      }
      continue;
    }

    const trimmed = rawLine.trim();
    if (!trimmed) {
      out.push("");
      continue;
    }

    if (pendingOpenTag) {
      const attrIndent = trimmed.startsWith(">") || trimmed.startsWith("/>") ? depth : depth + 1;
      out.push(`${unit.repeat(attrIndent)}${trimmed}`);
      applyHtmlScan(trimmed, 0, pendingOpenTag);
      continue;
    }

    if (trimmed.startsWith("<!--")) {
      out.push(`${unit.repeat(depth)}${trimmed}`);
      const endIdx = trimmed.indexOf("-->");
      if (endIdx === -1) {
        inComment = true;
      } else {
        applyHtmlScan(trimmed, endIdx + 3);
      }
      continue;
    }

    let leadingCloses = 0;
    const leadingCloseMatch = trimmed.match(/^(<\/[a-zA-Z0-9:-]+\s*>)+/);
    if (leadingCloseMatch) {
      leadingCloses = (leadingCloseMatch[0].match(/<\//g) || []).length;
    }
    const lineDepth = Math.max(0, depth - leadingCloses);
    out.push(`${unit.repeat(lineDepth)}${trimmed}`);

    applyHtmlScan(trimmed);
  }

  return finalizeOutput(out, rawLineIndices);
}

function formatSql(code) {
  const src = normalizeLineEndings(code);
  const out = [];
  let quote = "";
  let inBlockComment = false;
  let inLineComment = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1] || "";

    if (inLineComment) {
      out.push(ch);
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      out.push(ch);
      if (ch === "*" && next === "/") {
        out.push("/");
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      out.push(ch);
      if (ch === quote) {
        if (next === quote) {
          out.push(next);
          i += 1;
        } else {
          quote = "";
        }
      }
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      out.push("--");
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      out.push("/*");
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out.push(ch);
      continue;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) {
        j += 1;
      }
      const word = src.slice(i, j);
      const upper = word.toUpperCase();
      const prevChar = i > 0 ? src[i - 1] : "";
      out.push(prevChar !== "." && SQL_KEYWORDS.has(upper) ? upper : word);
      i = j - 1;
      continue;
    }

    out.push(ch);
  }

  return finalizeOutput(out.join("").split("\n").map((line) => line.replace(/[ \t]+$/, "")));
}

function formatPythonSafe(code) {
  const rawLines = normalizeLineEndings(code).split("\n");
  const rawLineIndices = new Set();
  const lines = [];
  let activeTriple = null;

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx];
    if (activeTriple) {
      rawLineIndices.add(idx);
      lines.push(line);
      let scan = 0;
      while (scan < line.length) {
        if (line[scan] === "\\") {
          scan += 2;
          continue;
        }
        if (line.startsWith(activeTriple, scan)) {
          activeTriple = null;
          scan += 3;
          break;
        }
        scan += 1;
      }
      continue;
    }

    const leadingMatch = line.match(/^[ \t]*/);
    const leading = (leadingMatch ? leadingMatch[0] : "").replace(/\t/g, "    ");
    const rest = line.slice(leadingMatch ? leadingMatch[0].length : 0).replace(/[ \t]+$/, "");
    lines.push(rest === "" ? "" : `${leading}${rest}`);

    // Detectar apertura de docstring / cadena triple multilínea fuera de comentarios o strings simples
    let inQuote = "";
    for (let s = 0; s < rest.length; s += 1) {
      const ch = rest[s];
      if (inQuote) {
        if (ch === "\\") {
          s += 1;
          continue;
        }
        if (ch === inQuote) inQuote = "";
        continue;
      }
      if (ch === "#") break;
      if ((ch === '"' || ch === "'") && rest[s + 1] === ch && rest[s + 2] === ch) {
        const triple = ch.repeat(3);
        const closePos = rest.indexOf(triple, s + 3);
        if (closePos === -1) {
          activeTriple = triple;
          break;
        }
        s = closePos + 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        inQuote = ch;
      }
    }
  }
  return finalizeOutput(lines, rawLineIndices, 2);
}

function formatMarkdownOrText(code, preserveMarkdownBreaks = false) {
  const rawLines = normalizeLineEndings(code).split("\n");
  const rawLineIndices = new Set();
  let openFence = null;
  const lines = rawLines.map((line, idx) => {
    if (preserveMarkdownBreaks) {
      const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!openFence) {
          openFence = { char: marker[0], len: marker.length };
          rawLineIndices.add(idx);
          return line;
        }
        if (marker[0] === openFence.char && marker.length >= openFence.len && line.trim().length === marker.length) {
          openFence = null;
          rawLineIndices.add(idx);
          return line;
        }
      }
      if (openFence) {
        rawLineIndices.add(idx);
        return line;
      }
    }
    const isHeading = /^#{1,6}\s/.test(line.trimStart());
    if (preserveMarkdownBreaks && !isHeading && line.trim().length > 0 && / {2,}$/.test(line)) {
      return `${line.replace(/[ \t]+$/, "")}  `;
    }
    return line.replace(/[ \t]+$/, "");
  });
  return finalizeOutput(lines, rawLineIndices);
}

/**
 * Formatea el código fuente de manera determinista e idempotente 100% offline.
 * Nunca destruye archivos inválidos en JSON ni modifica contenido de strings o bloques raw.
 *
 * @param {string} code
 * @param {string} lang
 * @param {{ indentSize?: number }} [options]
 * @returns {{ ok: true, formatted: string, changed: boolean } | { ok: false, formatted: string, error: string }}
 */
export function formatCode(code, lang = "text", options = {}) {
  const original = String(code ?? "");
  const cleanLang = normalizeLanguageId(lang);
  const parsedIndent = options && options.indentSize !== undefined ? Number(options.indentSize) : NaN;
  const indentSize = Number.isFinite(parsedIndent)
    ? Math.max(2, Math.min(8, Math.round(parsedIndent)))
    : getIndentSize(cleanLang);

  if (!original.trim()) {
    return {
      ok: true,
      formatted: "",
      changed: original !== ""
    };
  }

  if (cleanLang === "json") {
    try {
      const parsed = JSON.parse(normalizeLineEndings(original));
      const formatted = `${JSON.stringify(parsed, null, indentSize)}\n`;
      return {
        ok: true,
        formatted,
        changed: formatted !== original
      };
    } catch {
      return {
        ok: false,
        formatted: original,
        error: "JSON con errores de sintaxis: corregí comas o comillas antes de formatear."
      };
    }
  }

  let formatted;
  if (cleanLang === "css") {
    formatted = formatCss(original, indentSize);
  } else if (cleanLang === "html") {
    formatted = formatHtml(original, indentSize);
  } else if (cleanLang === "sql") {
    formatted = formatSql(original);
  } else if (cleanLang === "python") {
    formatted = formatPythonSafe(original);
  } else if (BRACE_LANGUAGES.has(cleanLang)) {
    formatted = formatBraceCode(original, cleanLang, indentSize);
  } else {
    formatted = formatMarkdownOrText(original, cleanLang === "markdown");
  }

  return {
    ok: true,
    formatted,
    changed: formatted !== original
  };
}
