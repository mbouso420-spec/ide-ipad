/**
 * Eliminación de anotaciones de tipos TypeScript, genéricos, interfaces, declaraciones y compilación de enums.
 */

import {
  nextSigIndex,
  prevSigIndex,
  hasNewlineBetween,
  OBJECT_LITERAL_BEFORE_PUNCT as OBJ_BEFORE_PUNCT
} from "../jsTokenUtils.js";
import {
  EXPR_BEFORE_REGEX_KEYWORDS,
  EXPR_START_KEYWORDS,
  MODIFIER_KEYWORDS,
  prevSigToken,
  findTopBrace,
  angleCloseCount,
  hasNewlineBeforeToken,
  skipBalancedPair
} from "./tsTokenizer.js";

const DISALLOW_ARROW_GENERIC_OPS = new Set([
  "&&",
  "||",
  "??",
  "==",
  "===",
  "!=",
  "!==",
  "<=",
  ">=",
  "+",
  "-",
  "*",
  "/",
  "%",
  "!",
  "+=",
  "-=",
  "*=",
  "/=",
  "&&=",
  "||=",
  "??="
]);

const TYPE_CONT_PREV_KEYWORDS = new Set([
  "keyof",
  "typeof",
  "readonly",
  "infer",
  "is",
  "extends",
  "implements",
  "asserts",
  "new"
]);

function skipTypeAnnotation(tokens, startIdx, stopPuncts) {
  let k = startIdx;
  let angle = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let tpl = 0;

  while (k < tokens.length) {
    const t = tokens[k];
    if (t.type === "template_head") {
      tpl += 1;
      k += 1;
      continue;
    }
    if (t.type === "template_mid") {
      if (tpl === 0 && angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
        return k;
      }
      k += 1;
      continue;
    }
    if (t.type === "template_tail") {
      if (tpl === 0 && angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
        return k;
      }
      if (tpl > 0) tpl -= 1;
      k += 1;
      continue;
    }
    if (t.type === "ws" || t.type === "comment") {
      if (
        tpl === 0 &&
        angle === 0 &&
        paren === 0 &&
        brace === 0 &&
        bracket === 0 &&
        t.value.includes("\n")
      ) {
        const prev = prevSigToken(tokens, k);
        const nxtIdx = nextSigIndex(tokens, k + 1);
        const nxt = nxtIdx < tokens.length ? tokens[nxtIdx] : null;
        const prevContinues =
          prev &&
          ((prev.type === "punct" &&
            (prev.value === "|" ||
              prev.value === "&" ||
              prev.value === "<" ||
              prev.value === "," ||
              prev.value === "=>" ||
              prev.value === "?" ||
              prev.value === ":" ||
              prev.value === ".")) ||
            (prev.type === "ident" && TYPE_CONT_PREV_KEYWORDS.has(prev.value)));
        const nextContinues =
          nxt &&
          ((nxt.type === "punct" &&
            (nxt.value === "|" ||
              nxt.value === "&" ||
              nxt.value === "." ||
              nxt.value === "=>")) ||
            (nxt.type === "ident" && (nxt.value === "extends" || nxt.value === "is")));
        if (!prevContinues && !nextContinues) {
          return k;
        }
      }
      k += 1;
      continue;
    }
    if (t.type === "punct") {
      const v = t.value;
      if (v === "{" && stopPuncts.has("{") && angle === 0 && paren === 0 && brace === 0 && bracket === 0) {
        const prevSig = prevSigToken(tokens, k);
        const isInlineObjTypeStart =
          k === startIdx ||
          (prevSig &&
            (prevSig.value === ":" || prevSig.value === "|" || prevSig.value === "&" || prevSig.value === "=>"));
        if (isInlineObjTypeStart) {
          k = skipBalancedPair(tokens, k, "{", "}");
          continue;
        }
      }
      if (v === "<" && angle === 0 && paren === 0 && brace === 0 && bracket === 0 && stopPuncts.has("<")) {
        if (scanBalancedGenericCloseIndex(tokens, k) === -1) {
          return k;
        }
        angle += 1;
        k += 1;
        continue;
      }
      if (angle === 0 && paren === 0 && brace === 0 && bracket === 0 && stopPuncts.has(v)) {
        return k;
      }
      if (v === "(") paren += 1;
      else if (v === ")" && paren > 0) paren -= 1;
      else if (v === "{") brace += 1;
      else if (v === "}" && brace > 0) brace -= 1;
      else if (v === "[") bracket += 1;
      else if (v === "]" && bracket > 0) bracket -= 1;
      else if (v === "<") angle += 1;
      else if (v === ">" && angle > 0) angle -= 1;
      else if (v === ">>" && angle >= 2) angle -= 2;
      else if (v === ">>>" && angle >= 3) angle -= 3;
      else if (v === "=>" && paren === 0 && brace === 0 && bracket === 0 && angle === 0) {
        // Tipo función `() => void`: consumir retorno hasta delimitador externo
        k += 1;
        continue;
      }
    } else if (
      t.type === "ident" &&
      angle === 0 &&
      paren === 0 &&
      brace === 0 &&
      bracket === 0 &&
      (t.value === "in" || t.value === "of" || t.value === "extends" || t.value === "implements") &&
      stopPuncts.has(t.value)
    ) {
      return k;
    }
    k += 1;
  }
  return k;
}

const GENERIC_LOOKAHEAD_STMT_BAIL = new Set([
  "return",
  "throw",
  "break",
  "continue",
  "if",
  "for",
  "while",
  "switch",
  "try",
  "catch",
  "finally",
  "let",
  "var",
  "function",
  "export",
  "import",
  "debugger"
]);

function scanBalancedGenericCloseIndex(tokens, ltIdx) {
  let depth = 0;
  let innerParens = 0;
  let innerBraces = 0;
  let k = ltIdx;
  while (k < tokens.length) {
    const t = tokens[k];
    if (t.type === "ws" || t.type === "comment") {
      if (innerParens === 0 && innerBraces === 0 && t.value.includes("\n")) {
        const prev = prevSigToken(tokens, k);
        const nxtIdx = nextSigIndex(tokens, k + 1);
        const nxt = nxtIdx < tokens.length ? tokens[nxtIdx] : null;
        const prevContinues =
          prev &&
          ((prev.type === "punct" &&
            (prev.value === "<" ||
              prev.value === "," ||
              prev.value === "&" ||
              prev.value === "|" ||
              prev.value === "=")) ||
            (prev.type === "ident" && (prev.value === "extends" || prev.value === "const")));
        const nextContinues =
          nxt &&
          ((nxt.type === "punct" &&
            (nxt.value === "," ||
              nxt.value === "&" ||
              nxt.value === "|" ||
              nxt.value === "=" ||
              angleCloseCount(nxt) > 0)) ||
            (nxt.type === "ident" && nxt.value === "extends"));
        if (!prevContinues && !nextContinues) {
          return -1;
        }
      }
      k += 1;
      continue;
    }
    if (t.type === "punct") {
      if (t.value === "<") {
        depth += 1;
      } else {
        const closeCount = angleCloseCount(t);
        if (closeCount > 0) {
          depth -= closeCount;
          if (depth === 0 && innerParens === 0 && innerBraces === 0) {
            return k;
          }
          if (depth <= 0) {
            return -1;
          }
        } else if (t.value === "(") {
          // En tipo TypeScript fuera de `{ ... }`, `ident(...)` (salvo `new(...)` / `import(...)`) es llamada JS, no tipo genérico
          if (innerBraces === 0) {
            const beforeParen = prevSigToken(tokens, k);
            if (
              beforeParen &&
              ((beforeParen.type === "ident" && beforeParen.value !== "new" && beforeParen.value !== "import") ||
                beforeParen.value === ")" ||
                beforeParen.value === "]")
            ) {
              return -1;
            }
          }
          innerParens += 1;
        } else if (t.value === "[") {
          innerParens += 1;
        } else if (t.value === ")" || t.value === "]") {
          if (innerParens === 0) return -1;
          innerParens -= 1;
        } else if (t.value === "{") {
          innerBraces += 1;
        } else if (t.value === "}") {
          if (innerBraces === 0) return -1;
          innerBraces -= 1;
        } else if (t.value === ";" && innerParens === 0 && innerBraces === 0) {
          return -1;
        } else if (
          depth === 1 &&
          innerParens === 0 &&
          innerBraces === 0 &&
          (t.value === "?" || DISALLOW_ARROW_GENERIC_OPS.has(t.value))
        ) {
          return -1;
        }
      }
    } else if (
      depth === 1 &&
      innerParens === 0 &&
      innerBraces === 0 &&
      t.type === "ident" &&
      GENERIC_LOOKAHEAD_STMT_BAIL.has(t.value)
    ) {
      return -1;
    }
    k += 1;
  }
  return -1;
}

export function isArrowGenericAhead(tokens, ltIdx) {
  const closeIdx = scanBalancedGenericCloseIndex(tokens, ltIdx);
  if (closeIdx === -1) return false;
  const afterOpen = nextSigIndex(tokens, closeIdx + 1);
  if (afterOpen >= tokens.length || tokens[afterOpen].type !== "punct" || tokens[afterOpen].value !== "(") {
    return false;
  }
  const afterClose = skipBalancedPair(tokens, afterOpen, "(", ")");
  const retStart = nextSigIndex(tokens, afterClose);
  if (retStart >= tokens.length) return false;
  if (tokens[retStart].value === "=>") return true;
  if (tokens[retStart].value === ":") {
    const retEnd = skipTypeAnnotation(tokens, retStart + 1, ARROW_RET_TYPE_STOP);
    return retEnd < tokens.length && tokens[retEnd].value === "=>";
  }
  return false;
}

function skipStatement(tokens, startIdx) {
  let k = startIdx;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let angle = 0;
  while (k < tokens.length) {
    const t = tokens[k];
    if (t.type === "punct") {
      if (t.value === "{") brace += 1;
      else if (t.value === "}") {
        if (brace > 0) brace -= 1;
        if (brace === 0 && paren === 0 && bracket === 0 && angle === 0) {
          const nxt = nextSigIndex(tokens, k + 1);
          const nxtTok = nxt < tokens.length ? tokens[nxt] : null;
          if (
            nxtTok &&
            ((nxtTok.type === "ident" && (nxtTok.value === "from" || nxtTok.value === "extends" || nxtTok.value === "implements" || nxtTok.value === "is")) ||
              nxtTok.value === "|" ||
              nxtTok.value === "&" ||
              nxtTok.value === "[" ||
              nxtTok.value === "?" ||
              nxtTok.value === ":")
          ) {
            k += 1;
            continue;
          }
          if (nxtTok && nxtTok.value === ";") {
            return nxt + 1;
          }
          return k + 1;
        }
      } else if (t.value === "(") paren += 1;
      else if (t.value === ")" && paren > 0) paren -= 1;
      else if (t.value === "[") bracket += 1;
      else if (t.value === "]" && bracket > 0) bracket -= 1;
      else if (brace === 0 && paren === 0 && bracket === 0 && t.value === "<") angle += 1;
      else if (brace === 0 && paren === 0 && bracket === 0 && angleCloseCount(t) > 0 && angle > 0) {
        angle = Math.max(0, angle - angleCloseCount(t));
      } else if (t.value === ";" && brace === 0 && paren === 0 && bracket === 0 && angle === 0) {
        return k + 1;
      }
    } else if (
      t.type === "ws" &&
      t.value.includes("\n") &&
      brace === 0 &&
      paren === 0 &&
      bracket === 0 &&
      angle === 0
    ) {
      const prev = prevSigToken(tokens, k);
      const nxtIdx = nextSigIndex(tokens, k + 1);
      const nxt = nxtIdx < tokens.length ? tokens[nxtIdx] : null;
      const continues =
        (prev &&
          ((prev.type === "punct" &&
            (prev.value === "=" ||
              prev.value === "|" ||
              prev.value === "&" ||
              prev.value === "<" ||
              prev.value === "?" ||
              prev.value === ":" ||
              prev.value === "=>" ||
              prev.value === ",")) ||
            (prev.type === "ident" &&
              (prev.value === "extends" ||
                prev.value === "implements" ||
                prev.value === "keyof" ||
                prev.value === "typeof" ||
                prev.value === "readonly" ||
                prev.value === "infer" ||
                prev.value === "is" ||
                prev.value === "asserts" ||
                prev.value === "type" ||
                prev.value === "interface")))) ||
        (nxt &&
          ((nxt.type === "punct" &&
            (nxt.value === "|" ||
              nxt.value === "&" ||
              nxt.value === "{" ||
              nxt.value === ">" ||
              nxt.value === "?" ||
              nxt.value === ":" ||
              nxt.value === "=>" ||
              nxt.value === "[")) ||
            (nxt.type === "ident" &&
              (nxt.value === "extends" || nxt.value === "implements" || nxt.value === "is"))));
      if (!continues) return k;
    }
    k += 1;
  }
  return k;
}

function compileEnumDeclaration(tokens, enumKwIdx) {
  const nameIdx = nextSigIndex(tokens, enumKwIdx + 1);
  if (nameIdx >= tokens.length || tokens[nameIdx].type !== "ident") return null;
  const enumName = tokens[nameIdx].value;
  const openBraceIdx = nextSigIndex(tokens, nameIdx + 1);
  if (openBraceIdx >= tokens.length || tokens[openBraceIdx].value !== "{") return null;
  const endIdx = skipBalancedPair(tokens, openBraceIdx, "{", "}");
  const props = [];
  const entries = [];
  const priorNames = new Set();
  let usesSelfRef = false;
  let autoNum = 0;

  let k = openBraceIdx + 1;
  while (k < endIdx - 1) {
    k = nextSigIndex(tokens, k);
    if (k >= endIdx - 1) break;
    const keyTok = tokens[k];
    if (keyTok.type !== "ident" && keyTok.type !== "string") {
      k += 1;
      continue;
    }
    const keyName = keyTok.value;
    let nextIdx = nextSigIndex(tokens, k + 1);
    let exprStr = String(autoNum);
    if (nextIdx < endIdx - 1 && tokens[nextIdx].value === "=") {
      const valStart = nextSigIndex(tokens, nextIdx + 1);
      let valEnd = valStart;
      let valStr = "";
      let pDepth = 0;
      let bDepth = 0;
      let cDepth = 0;
      while (valEnd < endIdx - 1) {
        const vt = tokens[valEnd];
        if (pDepth === 0 && bDepth === 0 && cDepth === 0 && vt.type === "punct" && vt.value === ",") {
          break;
        }
        if (vt.type === "punct") {
          if (vt.value === "(") pDepth += 1;
          else if (vt.value === ")") pDepth = Math.max(0, pDepth - 1);
          else if (vt.value === "[") bDepth += 1;
          else if (vt.value === "]") bDepth = Math.max(0, bDepth - 1);
          else if (vt.value === "{") cDepth += 1;
          else if (vt.value === "}") cDepth = Math.max(0, cDepth - 1);
        }
        if (vt.type === "ident" && priorNames.has(vt.value) && tokens[prevSigIndex(tokens, valEnd)]?.value !== ".") {
          usesSelfRef = true;
        }
        if (vt.type !== "comment") {
          valStr += vt.type === "ws" ? " " : vt.value;
        }
        valEnd += 1;
      }
      const trimmedVal = valStr.replace(/\s+/g, " ").trim();
      const numVal = Number(trimmedVal);
      if (trimmedVal !== "" && Number.isInteger(numVal)) {
        autoNum = numVal + 1;
      }
      exprStr = trimmedVal || "undefined";
      props.push(`${keyName}: ${exprStr}`);
      k = valEnd + 1;
    } else {
      props.push(`${keyName}: ${autoNum}`);
      autoNum += 1;
      k = nextIdx + (tokens[nextIdx]?.value === "," ? 1 : 0);
    }
    entries.push({ keyName, exprStr });
    if (keyTok.type === "ident") {
      priorNames.add(keyName);
    }
  }

  if (usesSelfRef) {
    const bodyStmts = entries
      .map((e) => (e.keyName.startsWith('"') || e.keyName.startsWith("'")
        ? `__e[${e.keyName}] = ${e.exprStr};`
        : `const ${e.keyName} = (__e[${JSON.stringify(e.keyName)}] = ${e.exprStr});`))
      .join(" ");
    return {
      js: `const ${enumName} = (() => { const __e = {}; ${bodyStmts} return __e; })();`,
      nextIdx: endIdx
    };
  }

  return {
    js: `const ${enumName} = { ${props.join(", ")} };`,
    nextIdx: endIdx
  };
}

function isBeforeMethodOrNamedFuncHeader(tokens, openParenIdx, stack) {
  const prevIdx = prevSigIndex(tokens, openParenIdx);
  if (prevIdx < 0) return false;
  const prev = tokens[prevIdx];
  if (prev.type === "ident" && (prev.value === "function" || prev.value === "constructor")) {
    return true;
  }
  let nameIdx = prevIdx;
  let nameTok = prev;
  if (angleCloseCount(prev) > 0) {
    let j = prevIdx;
    let angle = angleCloseCount(prev);
    j -= 1;
    while (j >= 0 && angle > 0) {
      const tj = tokens[j];
      if (tj.type === "punct" && tj.value === "<") {
        angle -= 1;
      } else {
        angle += angleCloseCount(tj);
      }
      if (angle === 0) break;
      j -= 1;
    }
    nameIdx = prevSigIndex(tokens, j);
    if (nameIdx < 0) return false;
    nameTok = tokens[nameIdx];
  }
  if (nameTok.type !== "ident" || EXPR_START_KEYWORDS.has(nameTok.value)) {
    return false;
  }
  const beforeName = prevSigToken(tokens, nameIdx);
  if (beforeName && (beforeName.value === "function" || beforeName.value === "*")) {
    return true;
  }
  const topBrace = findTopBrace(stack);
  if (topBrace?.inClass) {
    return !beforeName || beforeName.value !== "=";
  }
  if (topBrace?.isObject) {
    if (nameTok.value === "async" && beforeName?.value === ":") {
      return false;
    }
    return beforeName?.value === "{" || beforeName?.value === "," || beforeName?.value === "async";
  }
  return false;
}

function classifyParamParen(tokens, openParenIdx, stack) {
  const prevIdx = prevSigIndex(tokens, openParenIdx);
  const prev = prevIdx >= 0 ? tokens[prevIdx] : null;
  if (prev) {
    if (prev.type === "ident" && prev.value === "catch") {
      return { isParams: false, isMethodOrFunc: false };
    }
    if (prev.type === "ident" && (prev.value === "function" || prev.value === "constructor")) {
      return { isParams: true, isMethodOrFunc: true };
    }
    if (angleCloseCount(prev) > 0) {
      // `function foo<T>(` o `<T>(`
      return { isParams: true, isMethodOrFunc: isBeforeMethodOrNamedFuncHeader(tokens, openParenIdx, stack) };
    }
  }
  const closeIdx = skipBalancedPair(tokens, openParenIdx, "(", ")");
  const afterClose = nextSigIndex(tokens, closeIdx);
  const isMethodOrFunc = isBeforeMethodOrNamedFuncHeader(tokens, openParenIdx, stack);
  if (afterClose < tokens.length) {
    const t = tokens[afterClose];
    if (t.type === "punct" && t.value === "=>") {
      return { isParams: true, isMethodOrFunc: false };
    }
    if (t.type === "punct" && t.value === ":") {
      const stopSet = isMethodOrFunc ? METHOD_RET_TYPE_STOP : RET_TYPE_STOP;
      const retEnd = skipTypeAnnotation(tokens, afterClose + 1, stopSet);
      const retSigIdx = isMethodOrFunc ? nextSigIndex(tokens, retEnd) : retEnd;
      if (retSigIdx < tokens.length && (tokens[retSigIdx].value === "=>" || tokens[retSigIdx].value === "{")) {
        return { isParams: true, isMethodOrFunc };
      }
    }
  }
  // Verificar método de clase o función nombrada: `ident (` seguido de `) {`
  if (prev && prev.type === "ident" && !EXPR_START_KEYWORDS.has(prev.value)) {
    const beforeName = prevSigToken(tokens, prevIdx);
    if (beforeName && beforeName.value === "function") {
      return { isParams: true, isMethodOrFunc: true };
    }
    const topBrace = findTopBrace(stack);
    if ((topBrace?.inClass || topBrace?.isObject) && afterClose < tokens.length && tokens[afterClose].value === "{") {
      return { isParams: true, isMethodOrFunc: true };
    }
  }
  return { isParams: false, isMethodOrFunc: false };
}

function isPrecededByNewKeyword(tokens, identIdx) {
  let cur = identIdx;
  while (cur >= 0) {
    const pIdx = prevSigIndex(tokens, cur);
    if (pIdx < 0) return false;
    const pTok = tokens[pIdx];
    if (pTok.type === "ident" && pTok.value === "new") return true;
    if (pTok.type === "punct" && pTok.value === ".") {
      const beforeDot = prevSigIndex(tokens, pIdx);
      if (beforeDot < 0 || tokens[beforeDot].type !== "ident") return false;
      cur = beforeDot;
      continue;
    }
    return false;
  }
  return false;
}

function looksLikeCallGeneric(tokens, ltIdx) {
  const prevIdx = prevSigIndex(tokens, ltIdx);
  if (prevIdx < 0) return false;
  const prev = tokens[prevIdx];
  const isGeneratorStar =
    prev.type === "punct" &&
    prev.value === "*" &&
    prevSigToken(tokens, prevIdx)?.value === "function";
  if (!isGeneratorStar && (prev.type !== "ident" || EXPR_BEFORE_REGEX_KEYWORDS.has(prev.value))) {
    return false;
  }
  const closeIdx = scanBalancedGenericCloseIndex(tokens, ltIdx);
  if (closeIdx === -1) return false;
  const after = nextSigIndex(tokens, closeIdx + 1);
  if (after < tokens.length) {
    const afterTok = tokens[after];
    if (afterTok.type === "punct" && (afterTok.value === "(" || afterTok.value === "=>")) {
      return true;
    }
    // Tagged template genérico: tag<T>`...`
    if (afterTok.type === "template_full" || afterTok.type === "template_head") {
      return true;
    }
  }
  // `new Map<K, V>` sin paréntesis finales
  if (prev.type === "ident" && isPrecededByNewKeyword(tokens, prevIdx)) {
    if (after >= tokens.length) return true;
    const afterTok = tokens[after];
    if (
      hasNewlineBetween(tokens, closeIdx + 1, after) ||
      (afterTok.type === "punct" &&
        (afterTok.value === ";" ||
          afterTok.value === "," ||
          afterTok.value === ")" ||
          afterTok.value === "]" ||
          afterTok.value === "}" ||
          afterTok.value === "." ||
          afterTok.value === "?."))
    ) {
      return true;
    }
  }
  return false;
}

function skipDecoratorExpression(tokens, atIdx) {
  let k = nextSigIndex(tokens, atIdx + 1);
  if (k >= tokens.length) return atIdx + 1;
  if (tokens[k].type === "punct" && tokens[k].value === "(") {
    return skipBalancedPair(tokens, k, "(", ")");
  }
  if (tokens[k].type !== "ident") return atIdx + 1;
  let lastEnd = k;
  k += 1;
  while (k < tokens.length) {
    const nxt = nextSigIndex(tokens, k);
    if (nxt >= tokens.length) break;
    const nt = tokens[nxt];
    if (nt.type === "punct" && nt.value === ".") {
      const prop = nextSigIndex(tokens, nxt + 1);
      if (prop < tokens.length && tokens[prop].type === "ident") {
        lastEnd = prop;
        k = prop + 1;
        continue;
      }
      break;
    }
    if (nt.type === "punct" && nt.value === "<") {
      const gClose = scanBalancedGenericCloseIndex(tokens, nxt);
      if (gClose !== -1) {
        lastEnd = gClose;
        k = gClose + 1;
        continue;
      }
      break;
    }
    if (nt.type === "punct" && nt.value === "(" && !hasNewlineBetween(tokens, lastEnd + 1, nxt)) {
      const afterCall = skipBalancedPair(tokens, nxt, "(", ")");
      return afterCall;
    }
    break;
  }
  return lastEnd + 1;
}

function constructorBodyHasSuperCall(tokens, openBraceIdx) {
  let depth = 1;
  let nestedSkipDepth = -1;
  let pendingNestedBrace = false;
  for (let k = openBraceIdx + 1; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type === "ws" || t.type === "comment") continue;
    if (nestedSkipDepth === -1 && t.type === "ident" && (t.value === "class" || t.value === "function")) {
      pendingNestedBrace = true;
      continue;
    }
    if (t.type === "punct" && t.value === "{") {
      depth += 1;
      if (pendingNestedBrace && nestedSkipDepth === -1) {
        nestedSkipDepth = depth;
        pendingNestedBrace = false;
      }
      continue;
    }
    if (t.type === "punct" && t.value === "}") {
      if (nestedSkipDepth !== -1 && depth === nestedSkipDepth) {
        nestedSkipDepth = -1;
      }
      depth -= 1;
      if (depth === 0) return false;
      continue;
    }
    if (nestedSkipDepth === -1 && t.type === "ident" && t.value === "super") {
      const nxt = nextSigIndex(tokens, k + 1);
      if (nxt < tokens.length && tokens[nxt].type === "punct" && tokens[nxt].value === "(") {
        return true;
      }
    }
  }
  return false;
}

const TOP_TYPE_STOP = new Set(["=", ";", ",", "in", "of", ")", "}"]);
const PARAM_TYPE_STOP = new Set([",", ")", "="]);
const RET_TYPE_STOP = new Set(["{", "=>", ";", ",", ")"]);
const METHOD_RET_TYPE_STOP = new Set(["{", ";", ",", ")"]);
const ARROW_RET_TYPE_STOP = new Set(["=>", ";", "{", ")", "}"]);
const IMPLEMENTS_TYPE_STOP = new Set(["{"]);
const OVERLOAD_RET_TYPE_STOP = new Set(["{", ";"]);
const ABSTRACT_TYPE_STOP = new Set(["{", ";", "}", "="]);
const THIS_PARAM_TYPE_STOP = new Set([",", ")"]);
const AS_TYPE_STOP = new Set([
  ";", ",", ")", "]", "}", ":", "?",
  "&&", "||", "??",
  "=", "==", "===", "!=", "!==", "<", ">", "<=", ">=",
  "+", "-", "*", "/", "%", "**",
  "instanceof", "in"
]);
const DECLARE_FOLLOWERS = new Set([
  "const",
  "let",
  "var",
  "function",
  "class",
  "abstract",
  "enum",
  "interface",
  "type",
  "namespace",
  "module",
  "async",
  "global"
]);
const VAR_INIT_CONT_PREV = new Set([
  "=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&&=",
  "||=",
  "??=",
  "?",
  ":",
  ",",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&&",
  "||",
  "??",
  "==",
  "===",
  "!=",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "<<",
  ">>",
  ">>>",
  "&",
  "|",
  "^",
  ".",
  "?.",
  "=>",
  "typeof",
  "await",
  "yield",
  "new",
  "return",
  "delete",
  "void",
  "in",
  "of",
  "instanceof"
]);
const VAR_INIT_CONT_NEXT = new Set([
  ".",
  "?.",
  "?",
  ":",
  ",",
  "&&",
  "||",
  "??",
  "+",
  "-",
  "*",
  "/",
  "%",
  "==",
  "===",
  "!=",
  "!==",
  "<",
  ">",
  "<=",
  ">=",
  "as",
  "satisfies"
]);

function isFunctionOverloadStart(tokens, startIdx) {
  let cur = startIdx;
  if (tokens[cur]?.value === "export") cur = nextSigIndex(tokens, cur + 1);
  if (tokens[cur]?.value === "default") cur = nextSigIndex(tokens, cur + 1);
  if (tokens[cur]?.value === "async") cur = nextSigIndex(tokens, cur + 1);
  if (tokens[cur]?.type !== "ident" || tokens[cur]?.value !== "function") return -1;
  cur = nextSigIndex(tokens, cur + 1);
  if (tokens[cur]?.value === "*") cur = nextSigIndex(tokens, cur + 1);
  if (cur >= tokens.length || tokens[cur]?.type !== "ident") return -1;
  cur = nextSigIndex(tokens, cur + 1);
  if (tokens[cur]?.value === "<") {
    const gClose = scanBalancedGenericCloseIndex(tokens, cur);
    if (gClose === -1) return -1;
    cur = nextSigIndex(tokens, gClose + 1);
  }
  if (tokens[cur]?.value !== "(") return -1;
  cur = skipBalancedPair(tokens, cur, "(", ")");
  const afterParams = nextSigIndex(tokens, cur);
  if (afterParams >= tokens.length) return -1;
  let tailIdx = afterParams;
  if (tokens[tailIdx]?.value === ":") {
    tailIdx = skipTypeAnnotation(tokens, tailIdx + 1, OVERLOAD_RET_TYPE_STOP);
  }
  if (tailIdx >= tokens.length) return tokens.length;
  if (tokens[tailIdx]?.value === ";") return tailIdx + 1;
  if (tokens[tailIdx]?.value === "{") return -1;
  if (hasNewlineBeforeToken(tokens, tailIdx)) return tailIdx;
  return -1;
}

export function stripTypeScriptFromTokens(tokens) {
  let out = "";
  let i = 0;
  let rootTernaryDepth = 0;
  let inVarDecl = false;
  let inVarInit = false;
  let inImportExportClause = false;
  let inCaseExpr = false;
  let pendingClassBody = false;
  let classExpectsNameGeneric = false;
  let classInExtends = false;
  let pendingFunctionBodyIdx = -1;
  let pendingConstructorParams = null;
  let constructorParenDepth = -1;
  let injectConstructorThis = null;
  const superInjectStack = [];
  let pendingNestedFnOrClassInCtor = false;
  let lastClosedParen = null;
  const stack = [];

  function getCurrentTernaryDepth() {
    return stack.length > 0 ? (stack[stack.length - 1].ternaryDepth || 0) : rootTernaryDepth;
  }
  function incCurrentTernaryDepth() {
    if (stack.length > 0) {
      stack[stack.length - 1].ternaryDepth = (stack[stack.length - 1].ternaryDepth || 0) + 1;
    } else {
      rootTernaryDepth += 1;
    }
  }
  function decCurrentTernaryDepth() {
    if (stack.length > 0) {
      stack[stack.length - 1].ternaryDepth = Math.max(0, (stack[stack.length - 1].ternaryDepth || 0) - 1);
    } else {
      rootTernaryDepth = Math.max(0, rootTernaryDepth - 1);
    }
  }
  function activeSuperInject() {
    return superInjectStack.length > 0 ? superInjectStack[superInjectStack.length - 1] : null;
  }

  function currentParen() {
    for (let s = stack.length - 1; s >= 0; s -= 1) {
      if (stack[s].kind === "paren") return stack[s];
    }
    return null;
  }

  function currentBracket() {
    for (let s = stack.length - 1; s >= 0; s -= 1) {
      if (stack[s].kind === "bracket") return stack[s];
    }
    return null;
  }

  function preservedNewlines(fromIdx, toIdx) {
    let count = 0;
    const end = Math.min(toIdx, tokens.length);
    for (let idx = fromIdx; idx < end; idx += 1) {
      const val = tokens[idx].value;
      if (val && val.includes("\n")) {
        for (let c = 0; c < val.length; c += 1) {
          if (val.charCodeAt(c) === 10) count += 1;
        }
      }
    }
    return count > 0 ? "\n".repeat(count) : "";
  }

  function skipTo(targetIdx) {
    out += preservedNewlines(i, targetIdx);
    i = targetIdx;
  }

  while (i < tokens.length) {
    const tok = tokens[i];
    const prev = prevSigToken(tokens, i);

    if (tok.type === "ws" || tok.type === "comment") {
      if (tok.value.includes("\n")) {
        if (inImportExportClause && prev?.type === "string") {
          inImportExportClause = false;
        }
        if (inVarDecl) {
          const top = stack[stack.length - 1];
          const inStmtScope = !top || (top.kind === "brace" && !top.isObject && !top.isPattern);
          if (inStmtScope) {
            const nxtIdx = nextSigIndex(tokens, i + 1);
            const nxt = nxtIdx < tokens.length ? tokens[nxtIdx] : null;
            let continues = false;
            if (!inVarInit) {
              continues =
                Boolean(
                  prev &&
                    (prev.value === ":" ||
                      prev.value === "," ||
                      prev.value === "|" ||
                      prev.value === "&" ||
                      prev.value === "<" ||
                      prev.value === "const" ||
                      prev.value === "let" ||
                      prev.value === "var")
                ) ||
                Boolean(
                  nxt &&
                    (nxt.value === "=" ||
                      nxt.value === ":" ||
                      nxt.value === "|" ||
                      nxt.value === "&" ||
                      nxt.value === "in" ||
                      nxt.value === "of")
                );
            } else {
              continues =
                Boolean(prev && VAR_INIT_CONT_PREV.has(prev.value)) ||
                Boolean(nxt && VAR_INIT_CONT_NEXT.has(nxt.value));
            }
            if (!continues) {
              inVarDecl = false;
              inVarInit = false;
            }
          }
        }
      }
      out += tok.value;
      i += 1;
      continue;
    }

    // import / export type
    if (tok.type === "ident" && (tok.value === "import" || tok.value === "export")) {
      const n1 = nextSigIndex(tokens, i + 1);
      if (n1 < tokens.length && tokens[n1].type === "ident") {
        if (tokens[n1].value === "type") {
          const n2 = nextSigIndex(tokens, n1 + 1);
          if (tokens[n2]?.value === "{" || tokens[n2]?.type === "ident" || tokens[n2]?.value === "*") {
            skipTo(skipStatement(tokens, i));
            continue;
          }
        }
        if (tok.value === "export" && (tokens[n1].value === "interface" || tokens[n1].value === "declare")) {
          skipTo(skipStatement(tokens, i));
          continue;
        }
        if (tok.value === "export" && tokens[n1].value === "default") {
          const n2 = nextSigIndex(tokens, n1 + 1);
          if (n2 < tokens.length && tokens[n2].type === "ident" && tokens[n2].value === "interface") {
            skipTo(skipStatement(tokens, i));
            continue;
          }
        }
        if (tok.value === "export" && tokens[n1].value === "enum") {
          const compiled = compileEnumDeclaration(tokens, n1);
          if (compiled) {
            out += `export ${compiled.js}${preservedNewlines(i, compiled.nextIdx)}`;
            i = compiled.nextIdx;
            continue;
          }
        }
        if (tok.value === "export" && tokens[n1].value === "const") {
          const n2 = nextSigIndex(tokens, n1 + 1);
          if (n2 < tokens.length && tokens[n2].value === "enum") {
            const compiled = compileEnumDeclaration(tokens, n2);
            if (compiled) {
              out += `export ${compiled.js}${preservedNewlines(i, compiled.nextIdx)}`;
              i = compiled.nextIdx;
              continue;
            }
          }
        }
      }
      const isStaticImport =
        tok.value === "import" &&
        n1 < tokens.length &&
        tokens[n1].value !== "(" &&
        tokens[n1].value !== ".";
      const isExportClause =
        tok.value === "export" &&
        n1 < tokens.length &&
        (tokens[n1].value === "{" || tokens[n1].value === "*");
      if (isStaticImport || isExportClause) {
        inImportExportClause = true;
      }
    }

    // Inline `type` en import { a, type B, type C as D }
    if (inImportExportClause && tok.type === "ident" && tok.value === "type") {
      const n1 = nextSigIndex(tokens, i + 1);
      if (n1 < tokens.length && tokens[n1].type === "ident" && tokens[n1].value !== "as") {
        let endSpec = n1;
        const afterName = nextSigIndex(tokens, n1 + 1);
        if (afterName < tokens.length && tokens[afterName].type === "ident" && tokens[afterName].value === "as") {
          const aliasIdx = nextSigIndex(tokens, afterName + 1);
          if (aliasIdx < tokens.length && tokens[aliasIdx].type === "ident") {
            endSpec = aliasIdx;
          }
        }
        const afterSpec = nextSigIndex(tokens, endSpec + 1);
        skipTo(afterSpec < tokens.length && tokens[afterSpec].value === "," ? afterSpec + 1 : endSpec + 1);
        continue;
      }
    }

    // Declaraciones puras de TS a nivel de bloque o módulo (incluyendo ASI tras salto de línea)
    const startsTsStmt =
      !prev ||
      (prev.value !== "." &&
        prev.value !== "?." &&
        (prev.value === ";" ||
          prev.value === "{" ||
          prev.value === "}" ||
          prev.value === "export" ||
          hasNewlineBeforeToken(tokens, i)));

    if (tok.type === "ident" && startsTsStmt) {
      if (tok.value === "interface") {
        const n1 = nextSigIndex(tokens, i + 1);
        if (n1 < tokens.length && tokens[n1].type === "ident") {
          skipTo(skipStatement(tokens, i));
          continue;
        }
      }
      if (tok.value === "declare") {
        const n1 = nextSigIndex(tokens, i + 1);
        if (n1 < tokens.length && tokens[n1].type === "ident" && DECLARE_FOLLOWERS.has(tokens[n1].value)) {
          skipTo(skipStatement(tokens, i));
          continue;
        }
      }
      if (tok.value === "type") {
        const n1 = nextSigIndex(tokens, i + 1);
        const n2 = n1 < tokens.length ? nextSigIndex(tokens, n1 + 1) : tokens.length;
        if (
          n1 < tokens.length &&
          tokens[n1].type === "ident" &&
          (tokens[n2]?.value === "=" || tokens[n2]?.value === "<")
        ) {
          skipTo(skipStatement(tokens, i));
          continue;
        }
      }
    }

    if (tok.type === "ident" && tok.value === "enum") {
      const compiled = compileEnumDeclaration(tokens, i);
      if (compiled) {
        out += `${compiled.js}${preservedNewlines(i, compiled.nextIdx)}`;
        i = compiled.nextIdx;
        continue;
      }
    }

    if (tok.type === "ident" && (tok.value === "const" || tok.value === "let" || tok.value === "var")) {
      const n1 = nextSigIndex(tokens, i + 1);
      if (tok.value === "const" && n1 < tokens.length && tokens[n1].value === "enum") {
        const compiled = compileEnumDeclaration(tokens, n1);
        if (compiled) {
          out += `${compiled.js}${preservedNewlines(i, compiled.nextIdx)}`;
          i = compiled.nextIdx;
          continue;
        }
      }
      inVarDecl = true;
      inVarInit = false;
    }

    if (
      tok.type === "ident" &&
      (tok.value === "case" ||
        (tok.value === "default" && tokens[nextSigIndex(tokens, i + 1)]?.value === ":"))
    ) {
      inCaseExpr = true;
    }

    // Decoradores TypeScript (`@Dec`, `@Dec(args)`, `@ns.Dec`, `@(expr)`) antes de clases, miembros o parámetros
    if (tok.type === "punct" && tok.value === "@") {
      skipTo(skipDecoratorExpression(tokens, i));
      continue;
    }

    if (tok.type === "ident" && tok.value === "class") {
      pendingClassBody = true;
      classExpectsNameGeneric = true;
      classInExtends = false;
      const curSuper = activeSuperInject();
      if (curSuper && curSuper.nestedSkipDepth === -1) {
        pendingNestedFnOrClassInCtor = true;
      }
    }

    if (tok.type === "ident" && tok.value === "function") {
      const curSuper = activeSuperInject();
      if (curSuper && curSuper.nestedSkipDepth === -1) {
        pendingNestedFnOrClassInCtor = true;
      }
    }

    if (pendingClassBody && tok.type === "ident" && tok.value === "extends" && !currentParen() && !currentBracket()) {
      classExpectsNameGeneric = false;
      classInExtends = true;
    }

    if (tok.type === "ident" && tok.value === "implements") {
      const braceIdx = skipTypeAnnotation(tokens, i + 1, IMPLEMENTS_TYPE_STOP);
      skipTo(braceIdx);
      continue;
    }

    // Omitir sobrecargas de función sin cuerpo: `[export] [async] function foo<T>(a: number): void;`
    if (
      tok.type === "ident" &&
      startsTsStmt &&
      (tok.value === "function" || tok.value === "async" || tok.value === "export")
    ) {
      const overloadEnd = isFunctionOverloadStart(tokens, i);
      if (overloadEnd !== -1) {
        skipTo(overloadEnd);
        continue;
      }
    }

    if (tok.type === "ident" && MODIFIER_KEYWORDS.has(tok.value)) {
      const brace = findTopBrace(stack);
      const paren = currentParen();
      const inClassScope = Boolean(brace?.inClass) || (paren?.isParams && pendingConstructorParams !== null);
      const nextTokIdx = nextSigIndex(tokens, i + 1);
      const nextTok = nextTokIdx < tokens.length ? tokens[nextTokIdx] : null;
      // Método o propiedad `abstract` sin cuerpo dentro de una clase: omitir declaración completa
      if (
        tok.value === "abstract" &&
        brace?.inClass &&
        !paren &&
        nextTok &&
        nextTok.value !== "class" &&
        (nextTok.type === "ident" || nextTok.value === "[" || nextTok.value === "#" || nextTok.value === "*")
      ) {
        let scan = nextTokIdx;
        let hasBodyBrace = false;
        while (scan < tokens.length) {
          const st = tokens[scan];
          if (st.type === "punct") {
            if (st.value === "(") {
              scan = skipBalancedPair(tokens, scan, "(", ")");
              continue;
            }
            if (st.value === "[") {
              scan = skipBalancedPair(tokens, scan, "[", "]");
              continue;
            }
            if (st.value === "<") {
              const gc = scanBalancedGenericCloseIndex(tokens, scan);
              if (gc !== -1) {
                scan = gc + 1;
                continue;
              }
            }
            if (st.value === ":") {
              scan = skipTypeAnnotation(tokens, scan + 1, ABSTRACT_TYPE_STOP);
              continue;
            }
            if (st.value === "{") {
              hasBodyBrace = true;
              break;
            }
            if (st.value === ";" || st.value === "}") break;
          } else if (st.type === "ws" && st.value.includes("\n")) {
            break;
          }
          scan += 1;
        }
        if (!hasBodyBrace) {
          skipTo(tokens[scan]?.value === ";" ? scan + 1 : scan);
          continue;
        }
      }
      if (
        (tok.value === "abstract" && nextTok?.value === "class") ||
        (inClassScope &&
          nextTok &&
          (nextTok.type === "ident" || nextTok.value === "[" || nextTok.value === "#"))
      ) {
        if (
          paren?.isParams &&
          stack.length - 1 === constructorParenDepth &&
          pendingConstructorParams !== null &&
          nextTok.type === "ident" &&
          !MODIFIER_KEYWORDS.has(nextTok.value)
        ) {
          pendingConstructorParams.push(nextTok.value);
        }
        i += 1;
        continue;
      }
    }

    if (tok.type === "ident" && tok.value === "constructor" && findTopBrace(stack)?.inClass) {
      pendingConstructorParams = [];
      constructorParenDepth = stack.length;
    }

    // as Type / satisfies Type (fuera de import/export, llamadas `as(...)` y accesos `obj.as`)
    const prevCanEndExpr =
      prev &&
      ((prev.type === "ident" && !EXPR_START_KEYWORDS.has(prev.value)) ||
        prev.type === "number" ||
        prev.type === "string" ||
        prev.type === "regex" ||
        prev.type === "template_full" ||
        prev.type === "template_tail" ||
        prev.value === ")" ||
        prev.value === "]" ||
        (prev.value === "}" && !hasNewlineBeforeToken(tokens, i)));
    if (
      tok.type === "ident" &&
      (tok.value === "as" || tok.value === "satisfies") &&
      !inImportExportClause &&
      prevCanEndExpr &&
      prev.value !== "." &&
      prev.value !== "?."
    ) {
      const n1 = nextSigIndex(tokens, i + 1);
      const nTok = n1 < tokens.length ? tokens[n1] : null;
      const startsType =
        nTok &&
        (nTok.type === "ident" ||
          nTok.type === "string" ||
          nTok.type === "number" ||
          nTok.type === "template_full" ||
          nTok.type === "template_head" ||
          nTok.value === "{" ||
          nTok.value === "[" ||
          nTok.value === "(");
      if (startsType) {
        const afterType = skipTypeAnnotation(tokens, i + 1, AS_TYPE_STOP);
        skipTo(afterType);
        continue;
      }
    }

    // Genéricos de llamada, flecha o cabecera de clase <T>
    if (tok.type === "punct" && tok.value === "<") {
      const isArrowGen =
        isArrowGenericAhead(tokens, i) &&
        (!prev || prev.type === "punct" || EXPR_START_KEYWORDS.has(prev.value || "") || prev.value === "function" || prev.value === "async");
      const isClassHeaderGen =
        pendingClassBody &&
        !currentParen() &&
        !currentBracket() &&
        (classExpectsNameGeneric || classInExtends) &&
        scanBalancedGenericCloseIndex(tokens, i) !== -1;
      if (isClassHeaderGen || isArrowGen || looksLikeCallGeneric(tokens, i)) {
        const closeIdx = scanBalancedGenericCloseIndex(tokens, i);
        skipTo(closeIdx !== -1 ? closeIdx + 1 : skipBalancedPair(tokens, i, "<", ">"));
        continue;
      }
    }

    // Postfix `!` no-nulo: `ident!` o `)!` o `]!` sin salto de línea previo (ASI) ni operador prefijo tras keyword
    if (tok.type === "punct" && tok.value === "!") {
      const n1 = nextSigIndex(tokens, i + 1);
      const hasNewlineBefore = hasNewlineBeforeToken(tokens, i);
      if (
        !hasNewlineBefore &&
        prev &&
        (prev.type === "ident" || prev.value === ")" || prev.value === "]") &&
        !(prev.type === "ident" && EXPR_BEFORE_REGEX_KEYWORDS.has(prev.value)) &&
        (!tokens[n1] || tokens[n1].value !== "=")
      ) {
        i += 1;
        continue;
      }
    }

    // `?` ternario vs `?:` parámetro/propiedad opcional
    if (tok.type === "punct" && tok.value === "?") {
      const n1 = nextSigIndex(tokens, i + 1);
      if (n1 < tokens.length && tokens[n1].type === "punct" && tokens[n1].value === ":") {
        // `?: Type` -> saltar `?` y dejar que la rama de `:` borre `: Type`
        i += 1;
        continue;
      }
      incCurrentTernaryDepth();
      out += tok.value;
      i += 1;
      continue;
    }

    if (tok.type === "punct" && tok.value === ":") {
      if (inCaseExpr) {
        inCaseExpr = false;
        out += tok.value;
        i += 1;
        continue;
      }

      const top = stack[stack.length - 1];
      const brace = findTopBrace(stack);
      const paren = currentParen();

      // Parámetros tipados `(x: number)` tienen prioridad sobre ternarios externos (solo si no hay ternario abierto dentro del propio paréntesis)
      if (top?.kind === "paren" && top.isParams && getCurrentTernaryDepth() === 0) {
        const stopIdx = skipTypeAnnotation(tokens, i + 1, PARAM_TYPE_STOP);
        const stopTok = tokens[stopIdx];
        const nl = preservedNewlines(i, stopIdx);
        if (nl) {
          out += nl;
        } else if (stopTok && stopTok.value === "=" && out.length > 0 && !/\s$/.test(out)) {
          out += " ";
        }
        i = stopIdx;
        continue;
      }

      // Tipo de retorno de función flecha dentro de ternario: `cond ? (x): number => x : (x): number => x`
      if (
        getCurrentTernaryDepth() > 0 &&
        prev &&
        prev.value === ")" &&
        lastClosedParen?.token === prev &&
        lastClosedParen.isParams
      ) {
        const retStopIdx = skipTypeAnnotation(tokens, i + 1, ARROW_RET_TYPE_STOP);
        const retNextIdx = nextSigIndex(tokens, retStopIdx);
        if (retNextIdx < tokens.length && tokens[retNextIdx].value === "=>") {
          if (out.length > 0 && !/\s$/.test(out)) {
            out += " ";
          }
          i = retStopIdx;
          continue;
        }
      }

      if (getCurrentTernaryDepth() > 0) {
        decCurrentTernaryDepth();
        out += tok.value;
        i += 1;
        continue;
      }

      if (prev && (prev.value === ")" || prev.value === "]")) {
        // Destructuring tipado `const [a, b]: [number, string] = ...`
        if (prev.value === "]" && inVarDecl && !inVarInit && (!brace || (!brace.isObject && !brace.isPattern))) {
          const stopIdx = skipTypeAnnotation(tokens, i + 1, TOP_TYPE_STOP);
          const stopTok = tokens[stopIdx];
          const nl = preservedNewlines(i, stopIdx);
          if (nl) {
            out += nl;
          } else if (stopTok && (stopTok.value === "=" || stopTok.value === "in" || stopTok.value === "of") && out.length > 0 && !/\s$/.test(out)) {
            out += " ";
          }
          i = stopIdx;
          continue;
        }
        const useMethodStop =
          prev.value === ")" &&
          lastClosedParen?.token === prev &&
          lastClosedParen.isMethodOrFunc;
        const stopIdx = skipTypeAnnotation(tokens, i + 1, useMethodStop ? METHOD_RET_TYPE_STOP : RET_TYPE_STOP);
        const stopTok = tokens[stopIdx];
        const nextSigIdx = nextSigIndex(tokens, stopIdx);
        const nextSigTok = nextSigIdx < tokens.length ? tokens[nextSigIdx] : null;
        const canStripInObj =
          prev.value === ")" && (nextSigTok?.value === "{" || nextSigTok?.value === "=>");
        if (!brace?.isObject || canStripInObj) {
          if (prev.value === ")" && nextSigTok?.value === "{") {
            pendingFunctionBodyIdx = nextSigIdx;
          }
          const nl = stopTok?.value === "=>" ? "" : preservedNewlines(i, stopIdx);
          if (nl) {
            out += nl;
          } else if (stopTok && (stopTok.value === "{" || stopTok.value === "=>") && out.length > 0 && !/\s$/.test(out)) {
            out += " ";
          }
          i = stopIdx;
          continue;
        }
      }

      if (brace && brace.isObject) {
        out += tok.value;
        i += 1;
        continue;
      }

      if (
        ((!brace || (!brace.isObject && !brace.isPattern)) && !paren?.isParams && inVarDecl && !inVarInit) ||
        (brace?.inClass && !paren)
      ) {
        const stopIdx = skipTypeAnnotation(tokens, i + 1, TOP_TYPE_STOP);
        const stopTok = tokens[stopIdx];
        const nl = preservedNewlines(i, stopIdx);
        if (nl) {
          out += nl;
        } else if (stopTok && (stopTok.value === "=" || stopTok.value === "in" || stopTok.value === "of") && out.length > 0 && !/\s$/.test(out)) {
          out += " ";
        }
        i = stopIdx;
        continue;
      }

      out += tok.value;
      i += 1;
      continue;
    }

    // Inyección de propiedades de parámetro de constructor tras cada llamada `super(...)` en cualquier rama
    if (tok.type === "ident" && tok.value === "super") {
      const curSuper = activeSuperInject();
      if (curSuper && curSuper.nestedSkipDepth === -1 && curSuper.superParenDepth === -1) {
        const nxtIdx = nextSigIndex(tokens, i + 1);
        if (nxtIdx < tokens.length && tokens[nxtIdx].type === "punct" && tokens[nxtIdx].value === "(") {
          curSuper.superParenDepth = stack.length;
          out += "(super";
          i += 1;
          continue;
        }
      }
    }

    if (tok.type === "punct" && (tok.value === "." || tok.value === "?.")) {
      out += tok.value;
      i += 1;
      continue;
    }

    if (tok.type === "punct" && tok.value === "[") {
      stack.push({ kind: "bracket", ternaryDepth: 0 });
      out += tok.value;
      i += 1;
      continue;
    }

    if (tok.type === "punct" && tok.value === "]") {
      if (stack.length > 0 && stack[stack.length - 1].kind === "bracket") {
        stack.pop();
      }
      out += tok.value;
      i += 1;
      continue;
    }

    if (tok.type === "punct" && tok.value === "(") {
      const parenMeta = classifyParamParen(tokens, i, stack);
      stack.push({ kind: "paren", isParams: parenMeta.isParams, isMethodOrFunc: parenMeta.isMethodOrFunc, ternaryDepth: 0 });
      out += tok.value;
      if (parenMeta.isParams) {
        // Parámetro explícito `this: Type` de TypeScript (debe eliminarse completo en JS)
        const firstParam = nextSigIndex(tokens, i + 1);
        if (firstParam < tokens.length && tokens[firstParam].type === "ident" && tokens[firstParam].value === "this") {
          const afterThis = nextSigIndex(tokens, firstParam + 1);
          if (afterThis < tokens.length && tokens[afterThis].type === "punct" && tokens[afterThis].value === ":") {
            let afterThisType = skipTypeAnnotation(tokens, afterThis + 1, THIS_PARAM_TYPE_STOP);
            if (afterThisType < tokens.length && tokens[afterThisType].type === "punct" && tokens[afterThisType].value === ",") {
              afterThisType += 1;
              while (afterThisType < tokens.length && tokens[afterThisType].type === "ws") {
                afterThisType += 1;
              }
            }
            out += preservedNewlines(firstParam, afterThisType);
            i = afterThisType;
            continue;
          }
        }
      }
      i += 1;
      continue;
    }

    if (tok.type === "punct" && tok.value === ")") {
      if (stack.length > 0 && stack[stack.length - 1].kind === "paren") {
        const closed = stack.pop();
        lastClosedParen = { token: tok, isParams: closed.isParams, isMethodOrFunc: closed.isMethodOrFunc };
        if (
          closed.isParams &&
          stack.length === constructorParenDepth &&
          pendingConstructorParams &&
          pendingConstructorParams.length > 0
        ) {
          injectConstructorThis = pendingConstructorParams;
          pendingConstructorParams = null;
          constructorParenDepth = -1;
        } else if (stack.length === constructorParenDepth) {
          pendingConstructorParams = null;
          constructorParenDepth = -1;
        }
      }
      const curSuper = activeSuperInject();
      if (curSuper && curSuper.superParenDepth !== -1 && stack.length === curSuper.superParenDepth) {
        const assignments = curSuper.props.map((p) => `this.${p} = ${p}`).join(", ");
        curSuper.superParenDepth = -1;
        out += `), ${assignments}, this)`;
        i += 1;
        continue;
      }
      out += tok.value;
      i += 1;
      continue;
    }

    if (tok.type === "punct" && tok.value === "{") {
      if (pendingClassBody) {
        stack.push({ kind: "brace", isObject: false, isPattern: false, inClass: true, ternaryDepth: 0 });
        pendingClassBody = false;
        classExpectsNameGeneric = false;
        classInExtends = false;
        const curSuper = activeSuperInject();
        if (pendingNestedFnOrClassInCtor && curSuper && curSuper.nestedSkipDepth === -1) {
          curSuper.nestedSkipDepth = stack.length;
          pendingNestedFnOrClassInCtor = false;
        }
        out += tok.value;
        i += 1;
        continue;
      }
      const isPendingFuncBody = i === pendingFunctionBodyIdx;
      if (isPendingFuncBody) {
        pendingFunctionBodyIdx = -1;
      }
      const parentBrace = findTopBrace(stack);
      const parentParen = currentParen();
      const isPattern = Boolean(
        !isPendingFuncBody &&
          !inImportExportClause &&
          !parentBrace?.isObject &&
          ((inVarDecl && !inVarInit && !parentParen) || parentParen?.isParams)
      );
      const isObj =
        !isPendingFuncBody &&
        !isPattern &&
        !inImportExportClause &&
        (!inVarDecl || inVarInit) &&
        prev &&
        prev.type === "punct" &&
        OBJ_BEFORE_PUNCT.has(prev.value);
      const isObjFromKeyword =
        !isPendingFuncBody &&
        !isPattern &&
        prev &&
        prev.type === "ident" &&
        EXPR_START_KEYWORDS.has(prev.value);
      const braceIsObject = Boolean(isObj || isObjFromKeyword);
      stack.push({ kind: "brace", isObject: braceIsObject, isPattern, inClass: false, ternaryDepth: 0 });
      const curSuperForNested = activeSuperInject();
      if (pendingNestedFnOrClassInCtor && !braceIsObject && curSuperForNested && curSuperForNested.nestedSkipDepth === -1) {
        curSuperForNested.nestedSkipDepth = stack.length;
        pendingNestedFnOrClassInCtor = false;
      }
      out += tok.value;
      if (injectConstructorThis && !braceIsObject) {
        if (constructorBodyHasSuperCall(tokens, i)) {
          superInjectStack.push({
            props: injectConstructorThis,
            bodyDepth: stack.length,
            nestedSkipDepth: -1,
            superParenDepth: -1
          });
          injectConstructorThis = null;
        } else {
          const assignments = injectConstructorThis.map((p) => `this.${p} = ${p};`).join(" ");
          injectConstructorThis = null;
          out += ` ${assignments}`;
        }
      }
      i += 1;
      continue;
    }

    if (tok.type === "punct" && tok.value === "}") {
      const curSuper = activeSuperInject();
      if (curSuper) {
        if (curSuper.nestedSkipDepth !== -1 && stack.length === curSuper.nestedSkipDepth) {
          curSuper.nestedSkipDepth = -1;
        } else if (stack.length === curSuper.bodyDepth) {
          superInjectStack.pop();
        }
      }
      if (stack.length > 0 && stack[stack.length - 1].kind === "brace") {
        stack.pop();
      }
      inImportExportClause = false;
      out += tok.value;
      i += 1;
      continue;
    }

    if (tok.type === "ident" && (tok.value === "in" || tok.value === "of") && inVarDecl) {
      inVarDecl = false;
      inVarInit = false;
    }

    if (tok.type === "punct" && tok.value === "=") {
      if (inVarDecl && !currentParen()) {
        inVarInit = true;
      }
    }

    if (tok.type === "punct" && tok.value === ",") {
      if (inVarDecl) {
        const top = stack[stack.length - 1];
        const inDeclaratorList = !top || (top.kind === "brace" && !top.isObject && !top.isPattern && !top.inClass);
        if (inDeclaratorList) {
          inVarInit = false;
        }
      }
    }

    if (tok.type === "punct" && tok.value === ";") {
      inVarDecl = false;
      inVarInit = false;
      inImportExportClause = false;
      out += tok.value;
      i += 1;
      continue;
    }

    out += tok.value;
    i += 1;
  }

  return out;
}
