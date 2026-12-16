/**
 * Protección contra bucles infinitos en la vista previa de JS/HTML.
 *
 * Safari en iPadOS ejecuta el iframe de la vista previa en el mismo hilo que el IDE: un `while (true) {}`
 * congelaría toda la app. Para evitarlo se inserta una llamada a `__studioLoopGuard(línea)` al comienzo del
 * cuerpo de cada bucle. El guardián mide cuánto tiempo seguido estuvo bloqueada la página (sin que el
 * navegador pudiera atender otras tareas) y, si supera el límite, corta la ejecución con un error claro.
 */
const LOOP_GUARD_LIMIT_MS = 2500;

const LOOP_TYPES = new Set([
  "WhileStatement",
  "DoWhileStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement"
]);

function isLikelyCatastrophicRegex(source) {
  if (typeof source !== "string" || source.length < 4) return false;

  var isWordChar = function (ch) {
    return (
      (ch >= "a" && ch <= "z") ||
      (ch >= "A" && ch <= "Z") ||
      (ch >= "0" && ch <= "9") ||
      ch === "_"
    );
  };
  var isDigitChar = function (ch) {
    return ch >= "0" && ch <= "9";
  };
  var isSpaceChar = function (ch) {
    return ch === " " || ch === "\t" || ch === "\n" || ch === "\r" || ch === "\f" || ch === "\v";
  };

  var readQuantifier = function (src, pos) {
    if (pos >= src.length) return null;
    var ch = src[pos];
    var end = -1;
    var min = 0;
    var max = Infinity;
    var variable = false;
    var repeatsMultiple = false;

    if (ch === "+") {
      end = pos + 1;
      min = 1;
      variable = true;
      repeatsMultiple = true;
    } else if (ch === "*") {
      end = pos + 1;
      min = 0;
      variable = true;
      repeatsMultiple = true;
    } else if (ch === "?") {
      end = pos + 1;
      min = 0;
      max = 1;
      variable = true;
      repeatsMultiple = false;
    } else if (ch === "{") {
      var j = pos + 1;
      var mStart = j;
      while (j < src.length && isDigitChar(src[j])) j += 1;
      if (j === mStart) return null;
      min = Number(src.slice(mStart, j));
      if (j < src.length && src[j] === "}") {
        end = j + 1;
        max = min;
        variable = false;
        repeatsMultiple = min >= 2;
      } else if (j < src.length && src[j] === ",") {
        j += 1;
        var nStart = j;
        while (j < src.length && isDigitChar(src[j])) j += 1;
        if (j >= src.length || src[j] !== "}") return null;
        end = j + 1;
        if (j === nStart) {
          max = Infinity;
          variable = true;
          repeatsMultiple = true;
        } else {
          max = Number(src.slice(nStart, j));
          variable = max > min;
          repeatsMultiple = max >= 2;
        }
      } else {
        return null;
      }
    } else {
      return null;
    }

    if (end < src.length && (src[end] === "?" || src[end] === "+")) {
      end += 1;
    }
    return { min: min, max: max, variable: variable, repeatsMultiple: repeatsMultiple, end: end };
  };

  var classContainsChar = function (body, ch) {
    if (!body) return false;
    var idx = 0;
    var negated = false;
    if (body[0] === "^") {
      negated = true;
      idx = 1;
    }
    var matched = false;
    var prevChar = null;
    while (idx < body.length) {
      var cur = body[idx];
      if (cur === "\\" && idx + 1 < body.length) {
        var esc = body[idx + 1];
        idx += 2;
        prevChar = null;
        if (esc === "d" && isDigitChar(ch)) matched = true;
        else if (esc === "D" && !isDigitChar(ch)) matched = true;
        else if (esc === "w" && isWordChar(ch)) matched = true;
        else if (esc === "W" && !isWordChar(ch)) matched = true;
        else if (esc === "s" && isSpaceChar(ch)) matched = true;
        else if (esc === "S" && !isSpaceChar(ch)) matched = true;
        else if (esc === "n" && ch === "\n") matched = true;
        else if (esc === "r" && ch === "\r") matched = true;
        else if (esc === "t" && ch === "\t") matched = true;
        else if (esc === ch) {
          matched = true;
          prevChar = esc;
        } else {
          prevChar = esc;
        }
        continue;
      }
      if (cur === "-" && prevChar !== null && idx + 1 < body.length && body[idx + 1] !== "\\") {
        var rangeEnd = body[idx + 1];
        if (ch >= prevChar && ch <= rangeEnd) matched = true;
        idx += 2;
        prevChar = null;
        continue;
      }
      if (cur === ch) matched = true;
      prevChar = cur;
      idx += 1;
    }
    return negated ? !matched : matched;
  };

  var isDisjointDelimiter = function (delimAtom, otherAtom) {
    if (!delimAtom || delimAtom.kind !== "lit" || delimAtom.quant) return false;
    var ch = delimAtom.ch;
    if (!otherAtom) return false;
    if (otherAtom.kind === "dot" || otherAtom.kind === "group") return false;
    if (otherAtom.kind === "lit") return otherAtom.ch !== ch;
    if (otherAtom.kind === "esc") {
      var e = otherAtom.esc;
      if (e === "d") return !isDigitChar(ch);
      if (e === "D") return isDigitChar(ch);
      if (e === "w") return !isWordChar(ch);
      if (e === "W") return isWordChar(ch);
      if (e === "s") return !isSpaceChar(ch);
      if (e === "S") return isSpaceChar(ch);
      return true;
    }
    if (otherAtom.kind === "class") {
      return !classContainsChar(otherAtom.body, ch);
    }
    return false;
  };

  var atomMayMatchChar = function (atom, ch) {
    if (!atom) return false;
    if (atom.kind === "dot") return ch !== "\n" && ch !== "\r";
    if (atom.kind === "lit") return atom.ch === ch;
    if (atom.kind === "esc") {
      var e = atom.esc;
      if (e === "d") return isDigitChar(ch);
      if (e === "D") return !isDigitChar(ch);
      if (e === "w") return isWordChar(ch);
      if (e === "W") return !isWordChar(ch);
      if (e === "s") return isSpaceChar(ch);
      if (e === "S") return !isSpaceChar(ch);
      return false;
    }
    if (atom.kind === "class") return classContainsChar(atom.body, ch);
    return true;
  };

  var atomsCanOverlap = function (a, b) {
    if (!a || !b) return false;
    if (a.kind === "dot" || b.kind === "dot" || a.kind === "group" || b.kind === "group") return true;
    if (a.kind === "lit") return atomMayMatchChar(b, a.ch);
    if (b.kind === "lit") return atomMayMatchChar(a, b.ch);
    if (a.kind === "esc" && b.kind === "esc") {
      if (a.esc === b.esc) return true;
      if ((a.esc === "w" && b.esc === "d") || (a.esc === "d" && b.esc === "w")) return true;
      if ((a.esc === "D" && (b.esc === "w" || b.esc === "s")) || (b.esc === "D" && (a.esc === "w" || a.esc === "s"))) return true;
      if ((a.esc === "W" && (b.esc === "d" || b.esc === "s")) || (b.esc === "W" && (a.esc === "d" || a.esc === "s"))) return true;
      if ((a.esc === "S" && (b.esc === "w" || b.esc === "d")) || (b.esc === "S" && (a.esc === "w" || a.esc === "d"))) return true;
      return false;
    }
    var samples = "aAzZ09_ \t.-/";
    for (var sIdx = 0; sIdx < samples.length; sIdx += 1) {
      if (atomMayMatchChar(a, samples[sIdx]) && atomMayMatchChar(b, samples[sIdx])) return true;
    }
    return false;
  };

  var isBranchNullable = function (branch) {
    if (branch.atoms.length === 0) return true;
    for (var k = 0; k < branch.atoms.length; k += 1) {
      var atom = branch.atoms[k];
      if (!atom.quant || atom.quant.min > 0) return false;
    }
    return true;
  };

  var isSafeDelimitedBranch = function (branch) {
    if (branch.varQuantCount !== 1) return false;
    var varIdx = -1;
    for (var k = 0; k < branch.atoms.length; k += 1) {
      var q = branch.atoms[k].quant;
      if (q && q.variable) {
        varIdx = k;
        break;
      }
    }
    if (varIdx === -1) return false;
    var varAtom = branch.atoms[varIdx];
    if (varAtom.kind === "group" && varAtom.innerRisk) return false;
    for (var d = 0; d < branch.atoms.length; d += 1) {
      if (d === varIdx) continue;
      if (isDisjointDelimiter(branch.atoms[d], varAtom)) return true;
    }
    return false;
  };

  var hasOverlappingAlternation = function (branches) {
    if (branches.length < 2) return false;
    for (var bi = 0; bi < branches.length; bi += 1) {
      if (isBranchNullable(branches[bi])) return true;
    }
    var getLitPrefix = function (branch) {
      var out = "";
      var pureLit = true;
      for (var k = 0; k < branch.atoms.length; k += 1) {
        var a = branch.atoms[k];
        if (a.kind !== "lit" || a.quant) {
          pureLit = false;
          break;
        }
        out += a.ch;
      }
      return { text: out, pureLit: pureLit };
    };
    for (var x = 0; x < branches.length; x += 1) {
      for (var y = x + 1; y < branches.length; y += 1) {
        var px = getLitPrefix(branches[x]);
        var py = getLitPrefix(branches[y]);
        if (px.text && py.text) {
          if (px.text === py.text && px.pureLit && py.pureLit) return true;
          if (px.pureLit && py.text.indexOf(px.text) === 0) return true;
          if (py.pureLit && px.text.indexOf(py.text) === 0) return true;
          continue;
        }
        if (atomsCanOverlap(branches[x].atoms[0], branches[y].atoms[0])) {
          return true;
        }
      }
    }
    return false;
  };

  var newBranch = function () {
    return { atoms: [], hasVarQuant: false, varQuantCount: 0 };
  };
  var stack = [{ isLookaround: false, branches: [newBranch()] }];
  var i = 0;
  var len = source.length;

  var pushAtom = function (atom) {
    var topGroup = stack[stack.length - 1];
    var branch = topGroup.branches[topGroup.branches.length - 1];
    var prev = branch.atoms.length > 0 ? branch.atoms[branch.atoms.length - 1] : null;
    if (
      prev &&
      prev.quant &&
      prev.quant.max === Infinity &&
      atom.quant &&
      atom.quant.max === Infinity &&
      (prev.kind === "dot" || atom.kind === "dot")
    ) {
      return true;
    }
    branch.atoms.push(atom);
    if (atom.quant && atom.quant.variable) {
      branch.hasVarQuant = true;
      branch.varQuantCount += 1;
    } else if (atom.kind === "group" && atom.innerRisk) {
      branch.hasVarQuant = true;
      branch.varQuantCount += 1;
    }
    return false;
  };

  while (i < len) {
    var ch = source[i];
    if (ch === "\\") {
      if (i + 1 >= len) break;
      var escChar = source[i + 1];
      i += 2;
      if (escChar === "b" || escChar === "B") continue;
      var escAtom;
      if (escChar === "d" || escChar === "D" || escChar === "w" || escChar === "W" || escChar === "s" || escChar === "S") {
        escAtom = { kind: "esc", esc: escChar, quant: null };
      } else {
        var litFromEsc = escChar === "n" ? "\n" : escChar === "r" ? "\r" : escChar === "t" ? "\t" : escChar;
        escAtom = { kind: "lit", ch: litFromEsc, quant: null };
      }
      escAtom.quant = readQuantifier(source, i);
      if (escAtom.quant) i = escAtom.quant.end;
      if (pushAtom(escAtom)) return true;
      continue;
    }
    if (ch === "[") {
      var cStart = i + 1;
      var cIdx = cStart;
      while (cIdx < len) {
        if (source[cIdx] === "\\") {
          cIdx += 2;
          continue;
        }
        if (source[cIdx] === "]") break;
        cIdx += 1;
      }
      var classBody = source.slice(cStart, cIdx);
      i = cIdx < len ? cIdx + 1 : len;
      var clsAtom = { kind: "class", body: classBody, quant: null };
      clsAtom.quant = readQuantifier(source, i);
      if (clsAtom.quant) i = clsAtom.quant.end;
      if (pushAtom(clsAtom)) return true;
      continue;
    }
    if (ch === "(") {
      var isLookaround = false;
      var gIdx = i + 1;
      if (gIdx < len && source[gIdx] === "?") {
        var next1 = source[gIdx + 1];
        if (next1 === "=" || next1 === "!") {
          isLookaround = true;
          gIdx += 2;
        } else if (next1 === "<" && (source[gIdx + 2] === "=" || source[gIdx + 2] === "!")) {
          isLookaround = true;
          gIdx += 3;
        } else if (next1 === ":") {
          gIdx += 2;
        } else if (next1 === "<") {
          var closeName = source.indexOf(">", gIdx + 2);
          gIdx = closeName !== -1 ? closeName + 1 : gIdx + 1;
        }
      }
      stack.push({ isLookaround: isLookaround, branches: [newBranch()] });
      i = gIdx;
      continue;
    }
    if (ch === "|") {
      stack[stack.length - 1].branches.push(newBranch());
      i += 1;
      continue;
    }
    if (ch === ")") {
      i += 1;
      if (stack.length <= 1) continue;
      var closedGroup = stack.pop();
      var outerQuant = readQuantifier(source, i);
      if (outerQuant) i = outerQuant.end;
      var groupHasVar = false;
      var groupUnsafe = false;
      for (var bi = 0; bi < closedGroup.branches.length; bi += 1) {
        var br = closedGroup.branches[bi];
        if (br.hasVarQuant) {
          groupHasVar = true;
          if (!isSafeDelimitedBranch(br)) {
            groupUnsafe = true;
          }
        }
      }
      if (!closedGroup.isLookaround && outerQuant && outerQuant.repeatsMultiple) {
        if (groupUnsafe) return true;
        if (hasOverlappingAlternation(closedGroup.branches)) return true;
      }
      var grpAtom = {
        kind: "group",
        quant: outerQuant,
        innerRisk: groupHasVar && (!outerQuant || outerQuant.repeatsMultiple || outerQuant.variable)
      };
      if (pushAtom(grpAtom)) return true;
      continue;
    }
    if (ch === "^" || ch === "$") {
      i += 1;
      continue;
    }
    i += 1;
    var singleAtom = ch === "." ? { kind: "dot", quant: null } : { kind: "lit", ch: ch, quant: null };
    singleAtom.quant = readQuantifier(source, i);
    if (singleAtom.quant) i = singleAtom.quant.end;
    if (pushAtom(singleAtom)) return true;
  }

  return false;
}

export { isLikelyCatastrophicRegex };

/**
 * Inserta el guardián en cada bucle del código. Si el código no se puede analizar, se devuelve intacto
 * (el navegador mostrará su propio error de sintaxis).
 * @param {string} code
 * @param {{ parse: Function }} acorn módulo acorn (se inyecta para poder probarlo en Node)
 * @param {{ module?: boolean }} [options]
 * @returns {{ code: string, loops: number, instrumented: boolean }}
 */
export function instrumentLoops(code, acorn, { module = false } = {}) {
  const source = String(code ?? "");
  if (!acorn || typeof acorn.parse !== "function" || !/\b(for|while|do)\b/.test(source)) {
    return { code: source, loops: 0, instrumented: false };
  }

  let ast;
  try {
    ast = acorn.parse(source, {
      ecmaVersion: "latest",
      sourceType: module ? "module" : "script",
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      allowHashBang: true,
      locations: true
    });
  } catch {
    return { code: source, loops: 0, instrumented: false };
  }

  /** @type {Array<{ line: number, body: any, inWith: boolean }>} */
  const loopsList = [];
  let hasShadowRisk = Boolean(module);
  let hasGlobalThisShadow = false;
  let hasWindowOrSelfShadow = false;
  const usedIds = new Set();
  const visit = (node, inWith = false) => {
    if (!node || typeof node.type !== "string") return;
    const nextInWith = inWith || node.type === "WithStatement";
    if (node.type === "WithStatement") {
      hasShadowRisk = true;
    } else if (node.type === "Identifier") {
      usedIds.add(node.name);
      if (node.name === "__studioLoopGuard") hasShadowRisk = true;
      if (node.name === "globalThis") hasGlobalThisShadow = true;
      if (node.name === "window" || node.name === "self") hasWindowOrSelfShadow = true;
    }
    if (LOOP_TYPES.has(node.type) && node.body) {
      loopsList.push({
        line: node.loc?.start?.line ?? 0,
        body: node.body,
        inWith: nextInWith
      });
    }
    for (const key of Object.keys(node)) {
      if (key === "loc") continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (const child of value) visit(child, nextInWith);
      } else if (value && typeof value.type === "string") {
        visit(value, nextInWith);
      }
    }
  };
  visit(ast, false);

  if (loopsList.length === 0) {
    return { code: source, loops: 0, instrumented: false };
  }

  let hoistedBindingDecl = "";
  let hoistedInsertPos = 0;
  let guardCallee = "__studioLoopGuard";
  if (hasShadowRisk) {
    if (!hasGlobalThisShadow) {
      guardCallee = "globalThis.__studioLoopGuard";
    } else {
      // globalThis está sombreado: capturar referencia inmutable al inicio con identificador único libre
      let suffix = 0;
      let uniqueBinding = "__sg_guard";
      while (usedIds.has(uniqueBinding) || source.includes(uniqueBinding)) {
        suffix += 1;
        uniqueBinding = `__sg_guard_${suffix}`;
      }
      const rootGuardExpr = !hasWindowOrSelfShadow
        ? `${module ? "self" : "window"}.__studioLoopGuard`
        : '((function(){})["__studioLoopGuard"] || (function(){})["constructor"]("return globalThis.__studioLoopGuard")())';
      hoistedBindingDecl = `${module ? "const" : "var"} ${uniqueBinding} = ${rootGuardExpr};\n`;
      // Respetar hashbang `#!` o directiva `"use strict"` inicial si existe
      if (source.startsWith("#!")) {
        const nl = source.indexOf("\n");
        hoistedInsertPos = nl === -1 ? source.length : nl + 1;
      } else if (
        Array.isArray(ast.body) &&
        ast.body.length > 0 &&
        ast.body[0].type === "ExpressionStatement" &&
        typeof ast.body[0].directive === "string"
      ) {
        hoistedInsertPos = ast.body[0].end;
        if (source[hoistedInsertPos] === ";") hoistedInsertPos += 1;
      }
      guardCallee = uniqueBinding;
    }
  }

  /** @type {Array<{ pos: number, text: string }>} */
  const edits = [];
  if (hoistedBindingDecl) {
    edits.push({ pos: hoistedInsertPos, text: hoistedBindingDecl });
  }
  for (const item of loopsList) {
    const call = item.inWith
      ? `((function(){})["__studioLoopGuard"] || (function(){})["constructor"]("return globalThis.__studioLoopGuard")())(${item.line});`
      : `${guardCallee}(${item.line});`;
    if (item.body.type === "BlockStatement") {
      edits.push({ pos: item.body.start + 1, text: call });
    } else {
      edits.push({ pos: item.body.start, text: `{${call}` });
      edits.push({ pos: item.body.end, text: "}" });
    }
  }

  // Aplicar en orden ascendente mediante join lineal O(N + E log E)
  edits.sort((a, b) => a.pos - b.pos);
  const chunks = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.pos > cursor) {
      chunks.push(source.slice(cursor, edit.pos));
    }
    chunks.push(edit.text);
    cursor = edit.pos;
  }
  if (cursor < source.length) {
    chunks.push(source.slice(cursor));
  }
  return { code: chunks.join(""), loops: loopsList.length, instrumented: true };
}

/**
 * Código del guardián que se inyecta en la página de la vista previa (antes de cualquier script del usuario).
 * Mide el tiempo bloqueado con un temporizador protegido contra clearInterval/redeclaración.
 */
export function buildLoopGuardRuntime(limitMs = LOOP_GUARD_LIMIT_MS) {
  const numericLimit = Number(limitMs) || 2500;
  const formattedSeconds = (numericLimit / 1000).toLocaleString("es-AR");
  return `(function () {
  var _Date = Date;
  var _DateNow = typeof _Date.now === "function" ? _Date.now : null;
  var _Error = Error;
  var _origFnCtor = (function () {}).constructor;
  var _origFnProto = _origFnCtor && _origFnCtor.prototype ? _origFnCtor.prototype : null;
  var _Object = typeof Object !== "undefined" ? Object : null;
  var _ObjectDefineProperty = _Object && typeof _Object.defineProperty === "function" ? _Object.defineProperty : null;
  var _Promise = typeof Promise === "function" ? Promise : null;
  var _PromiseProto = _Promise && _Promise.prototype ? _Promise.prototype : null;
  var _PromiseThen = _PromiseProto && typeof _PromiseProto.then === "function" ? _PromiseProto.then : null;
  var _PromiseResolve = _Promise && typeof _Promise.resolve === "function" ? _Promise.resolve : null;
  var _RegExp = typeof RegExp === "function" ? RegExp : null;
  var _RegExpProto = _RegExp && _RegExp.prototype ? _RegExp.prototype : null;
  var _RegExpTest = _RegExpProto && typeof _RegExpProto.test === "function" ? _RegExpProto.test : null;
  var _RegExpExec = _RegExpProto && typeof _RegExpProto.exec === "function" ? _RegExpProto.exec : null;
  var _Array = typeof Array === "function" ? Array : null;
  var _ArrayFrom = _Array && typeof _Array.from === "function" ? _Array.from : null;
  var _ArrayIsArray = _Array && typeof _Array.isArray === "function" ? _Array.isArray : null;
  var _ArraySlice = _Array && _Array.prototype && typeof _Array.prototype.slice === "function" ? _Array.prototype.slice : null;
  var _SymbolIterator = typeof Symbol !== "undefined" && Symbol.iterator ? Symbol.iterator : null;
  var _Set = typeof Set === "function" ? Set : null;
  var _Map = typeof Map === "function" ? Map : null;
  var _ArrayBuffer = typeof ArrayBuffer === "function" ? ArrayBuffer : null;
  var _ArrayBufferIsView = _ArrayBuffer && typeof _ArrayBuffer.isView === "function" ? _ArrayBuffer.isView : null;
  var _MapCtor = typeof Map === "function" ? Map : null;
  var _setInterval = typeof setInterval === "function" ? setInterval : null;
  var _clearInterval = typeof clearInterval === "function" ? clearInterval : null;
  var _setTimeout = typeof setTimeout === "function" ? setTimeout : null;
  var _clearTimeout = typeof clearTimeout === "function" ? clearTimeout : null;
  var _console = typeof console !== "undefined" ? console : null;
  var _now = function () { return _DateNow ? _DateNow.call(_Date) : +new _Date(); };
  var _reTest = function (re, s) { return _RegExpTest ? _RegExpTest.call(re, s) : re.test(s); };
  var limit = ${numericLimit};
  var lastFree = _now();
  var tripped = false;
  var ticks = 0;
  var MICROTASK_LIMIT = 2500;
  var microtaskHops = 0;
  var microtaskTripped = false;
  var microtaskResetScheduled = false;
  var microtaskResetTimerId = null;
  var guardTimerId = null;
  var hiddenResetTimerId = null;
  var hiddenGraceUsed = false;
  var createLoopGuardError = function (msg) {
    var err = new _Error(msg);
    try { err.isLoopGuardError = true; } catch (_) {}
    return err;
  };
  var scheduleMicrotaskReset = function () {
    if (microtaskResetScheduled || !_setTimeout) return;
    microtaskResetScheduled = true;
    try {
      microtaskResetTimerId = _setTimeout(function () {
        microtaskResetTimerId = null;
        microtaskResetScheduled = false;
        microtaskHops = 0;
        microtaskTripped = false;
      }, 0);
    } catch (_) {
      microtaskResetScheduled = false;
      microtaskResetTimerId = null;
    }
  };
  var clearHiddenResetTimer = function () {
    if (hiddenResetTimerId !== null && _clearTimeout) {
      try { _clearTimeout(hiddenResetTimerId); } catch (_) {}
      hiddenResetTimerId = null;
    }
  };
  var startGuardTimer = function () {
    clearHiddenResetTimer();
    if (!_setInterval || guardTimerId !== null) return;
    hiddenGraceUsed = false;
    lastFree = _now();
    tripped = false;
    ticks = 0;
    microtaskHops = 0;
    microtaskTripped = false;
    guardTimerId = _setInterval(function () {
      lastFree = _now();
      tripped = false;
      ticks = 0;
      microtaskHops = 0;
      microtaskTripped = false;
    }, 100);
  };
  var stopGuardTimer = function () {
    clearHiddenResetTimer();
    if (guardTimerId !== null && _clearInterval) {
      try { _clearInterval(guardTimerId); } catch (_) {}
      guardTimerId = null;
    }
  };
  if (typeof document === "undefined" || !document.hidden) {
    startGuardTimer();
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", function (ev) {
      if (ev && ev.isTrusted === false) return;
      if (document.hidden) {
        stopGuardTimer();
      } else {
        startGuardTimer();
      }
    });
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pageshow", function (ev) {
      if (ev && ev.isTrusted === false) return;
      lastFree = _now();
      tripped = false;
      ticks = 0;
      microtaskHops = 0;
      microtaskTripped = false;
      if (typeof document === "undefined" || !document.hidden) {
        startGuardTimer();
      }
    });
    window.addEventListener("pagehide", function (ev) {
      if (ev && ev.isTrusted === false) return;
      stopGuardTimer();
    });
  }
  var matchesTimerId = function (id, target) {
    if (target === null || target === undefined) return false;
    if (id === target) return true;
    return (typeof id === "number" || typeof id === "string") && id !== "" && Number(id) === Number(target);
  };
  var isGuardTimerId = function (id) {
    return (
      matchesTimerId(id, guardTimerId) ||
      matchesTimerId(id, hiddenResetTimerId) ||
      matchesTimerId(id, microtaskResetTimerId)
    );
  };
  if (_clearInterval) {
    var safeClearInterval = function (id) {
      if (isGuardTimerId(id)) return;
      return _clearInterval(id);
    };
    try { window.clearInterval = safeClearInterval; } catch (_) {}
    if (typeof globalThis !== "undefined" && globalThis !== window) {
      try { globalThis.clearInterval = safeClearInterval; } catch (_) {}
    }
  }
  if (_clearTimeout) {
    var safeClearTimeout = function (id) {
      if (isGuardTimerId(id)) return;
      return _clearTimeout(id);
    };
    try { window.clearTimeout = safeClearTimeout; } catch (_) {}
    if (typeof globalThis !== "undefined" && globalThis !== window) {
      try { globalThis.clearTimeout = safeClearTimeout; } catch (_) {}
    }
  }
  // El tiempo con un alert/confirm/prompt realmente bloqueante (>=25ms) no cuenta como congelamiento
  ["alert", "confirm", "prompt"].forEach(function (name) {
    var original = window[name];
    if (typeof original !== "function") return;
    window[name] = function () {
      var _t0 = _now();
      try {
        return original.apply(window, arguments);
      } finally {
        if (_now() - _t0 >= 25) {
          lastFree = _now();
          tripped = false;
          ticks = 0;
        }
      }
    };
  });
  var _injectDynamicLoops = function (rawSrc) {
    var s = String(rawSrc || "");
    if (!_reTest(/\\b(?:while|for|do)\\b/, s) || s.indexOf("__studioLoopGuard") !== -1) return s;
    var out = "";
    var i = 0;
    var len = s.length;
    var skipStr = function (pos, q) {
      var j = pos + 1;
      while (j < len) {
        if (s[j] === "\\\\") { j += 2; continue; }
        if (s[j] === q) return j + 1;
        j += 1;
      }
      return len;
    };
    var skipWsAndComments = function (pos) {
      var j = pos;
      while (j < len) {
        if (_reTest(/\\s/, s[j])) { j += 1; continue; }
        if (s[j] === "/" && s[j + 1] === "/") {
          var nl = s.indexOf("\\n", j + 2);
          j = nl === -1 ? len : nl + 1;
          continue;
        }
        if (s[j] === "/" && s[j + 1] === "*") {
          var endC = s.indexOf("*/", j + 2);
          j = endC === -1 ? len : endC + 2;
          continue;
        }
        break;
      }
      return j;
    };
    var skipBalanced = function (pos) {
      var depth = 0;
      var j = pos;
      while (j < len) {
        var ch = s[j];
        if (ch === "'" || ch === '"' || ch === "\`") { j = skipStr(j, ch); continue; }
        if (ch === "/" && s[j + 1] === "/") { var nl = s.indexOf("\\n", j + 2); j = nl === -1 ? len : nl + 1; continue; }
        if (ch === "/" && s[j + 1] === "*") { var ec = s.indexOf("*/", j + 2); j = ec === -1 ? len : ec + 2; continue; }
        if (ch === "(") depth += 1;
        else if (ch === ")") { depth -= 1; if (depth === 0) return j + 1; }
        j += 1;
      }
      return -1;
    };
    while (i < len) {
      var c = s[i];
      if (c === "'" || c === '"' || c === "\`") { var endS = skipStr(i, c); out += s.slice(i, endS); i = endS; continue; }
      if (c === "/" && s[i + 1] === "/") { var nl2 = s.indexOf("\\n", i + 2); var endL = nl2 === -1 ? len : nl2 + 1; out += s.slice(i, endL); i = endL; continue; }
      if (c === "/" && s[i + 1] === "*") { var ec2 = s.indexOf("*/", i + 2); var endB = ec2 === -1 ? len : ec2 + 2; out += s.slice(i, endB); i = endB; continue; }
      if (_reTest(/[A-Za-z_$]/, c)) {
        var st = i;
        while (i < len && _reTest(/[A-Za-z0-9_$]/, s[i])) i += 1;
        var word = s.slice(st, i);
        out += word;
        if ((word === "while" || word === "for") && (st === 0 || s[st - 1] !== ".")) {
          var pStart = skipWsAndComments(i);
          if (pStart < len && s[pStart] === "(") {
            var pEnd = skipBalanced(pStart);
            if (pEnd !== -1) {
              var bodyStart = skipWsAndComments(pEnd);
              if (bodyStart < len && s[bodyStart] === "{") {
                out += s.slice(i, bodyStart + 1) + "globalThis.__studioLoopGuard(0);";
                i = bodyStart + 1;
                continue;
              }
              if (word === "while") {
                var condInner = s.slice(pStart + 1, pEnd - 1);
                out += s.slice(i, pStart + 1) + "(globalThis.__studioLoopGuard(0),(" + condInner + "))" + s.slice(pEnd - 1, pEnd);
                i = pEnd;
                continue;
              }
              // for (...) sin llaves: inyectar guardia en la cláusula de condición si es for(a;b;c)
              var headerInner = s.slice(pStart + 1, pEnd - 1);
              var semis = [];
              var hDepth = 0;
              for (var hk = 0; hk < headerInner.length; hk += 1) {
                var hc = headerInner[hk];
                if (hc === "'" || hc === '"' || hc === "\`") {
                  var qch = hc;
                  hk += 1;
                  while (hk < headerInner.length) {
                    if (headerInner[hk] === "\\\\") { hk += 2; continue; }
                    if (headerInner[hk] === qch) break;
                    hk += 1;
                  }
                  continue;
                }
                if (hc === "(" || hc === "[" || hc === "{") hDepth += 1;
                else if (hc === ")" || hc === "]" || hc === "}") hDepth = Math.max(0, hDepth - 1);
                else if (hc === ";" && hDepth === 0) semis.push(hk);
              }
              if (semis.length === 2) {
                var fInit = headerInner.slice(0, semis[0]);
                var fTest = headerInner.slice(semis[0] + 1, semis[1]).trim();
                var fUpd = headerInner.slice(semis[1] + 1);
                var guardedTest = fTest ? "(globalThis.__studioLoopGuard(0),(" + fTest + "))" : "(globalThis.__studioLoopGuard(0),true)";
                out += s.slice(i, pStart + 1) + fInit + ";" + guardedTest + ";" + fUpd + ")";
                i = pEnd;
                continue;
              }
              if (bodyStart < len && s[bodyStart] === ";") {
                out += s.slice(i, bodyStart) + "{globalThis.__studioLoopGuard(0);}";
                i = bodyStart + 1;
                continue;
              }
              // for (x of/in y) sin llaves: envolver la sentencia única siguiente
              var stmtEnd = bodyStart;
              var sDepth = 0;
              while (stmtEnd < len) {
                var sc = s[stmtEnd];
                if (sc === "'" || sc === '"' || sc === "\`") { stmtEnd = skipStr(stmtEnd, sc); continue; }
                if (sc === "(" || sc === "[" || sc === "{") sDepth += 1;
                else if (sc === ")" || sc === "]" || sc === "}") {
                  if (sDepth === 0) break;
                  sDepth -= 1;
                } else if ((sc === ";" || sc === "\\n") && sDepth === 0) {
                  if (sc === ";") stmtEnd += 1;
                  break;
                }
                stmtEnd += 1;
              }
              out += s.slice(i, bodyStart) + "{globalThis.__studioLoopGuard(0);" + s.slice(bodyStart, stmtEnd) + "}";
              i = stmtEnd;
              continue;
            }
          }
        } else if (word === "do" && (st === 0 || s[st - 1] !== ".")) {
          var dStart = skipWsAndComments(i);
          if (dStart < len && s[dStart] === "{") {
            out += s.slice(i, dStart + 1) + "globalThis.__studioLoopGuard(0);";
            i = dStart + 1;
            continue;
          }
        }
        continue;
      }
      out += c;
      i += 1;
    }
    return out;
  };
  if (_setTimeout) {
    var safeSetTimeout = function (fn, delay) {
      var args = _ArraySlice ? _ArraySlice.call(arguments) : [fn, delay];
      if (typeof fn === "string") {
        args[0] = _injectDynamicLoops(fn);
      }
      return _setTimeout.apply(window, args);
    };
    try { window.setTimeout = safeSetTimeout; } catch (_) {}
    if (typeof globalThis !== "undefined" && globalThis !== window) {
      try { globalThis.setTimeout = safeSetTimeout; } catch (_) {}
    }
  }
  if (_setInterval) {
    var safeSetInterval = function (fn, delay) {
      var args = _ArraySlice ? _ArraySlice.call(arguments) : [fn, delay];
      if (typeof fn === "string") {
        args[0] = _injectDynamicLoops(fn);
      }
      return _setInterval.apply(window, args);
    };
    try { window.setInterval = safeSetInterval; } catch (_) {}
    if (typeof globalThis !== "undefined" && globalThis !== window) {
      try { globalThis.setInterval = safeSetInterval; } catch (_) {}
    }
  }
  if (_origFnCtor) {
    var SafeFunction = function Function() {
      var args = [];
      for (var fi = 0; fi < arguments.length; fi += 1) args.push(arguments[fi]);
      if (args.length > 0) {
        args[args.length - 1] = _injectDynamicLoops(args[args.length - 1]);
      }
      return _origFnCtor.apply(this, args);
    };
    try { SafeFunction.prototype = _origFnProto; } catch (_) {}
    if (typeof window !== "undefined") {
      try { window.Function = SafeFunction; } catch (_) {}
    }
    if (typeof globalThis !== "undefined" && globalThis !== window) {
      try { globalThis.Function = SafeFunction; } catch (_) {}
    }
  }
  var __guardFn = function (line) {
    ticks += 1;
    if (tripped || _now() - lastFree > limit) {
      if (!tripped && guardTimerId === null && _setInterval && !hiddenGraceUsed) {
        // Heartbeat detenido (pestaña oculta): lastFree está obsoleto; se concede una renovación por turno de eventos.
        hiddenGraceUsed = true;
        lastFree = _now();
        if (_setTimeout && hiddenResetTimerId === null) {
          hiddenResetTimerId = _setTimeout(function () {
            hiddenResetTimerId = null;
            hiddenGraceUsed = false;
            lastFree = _now();
            ticks = 0;
          }, 0);
        }
        return;
      }
      var msg = "Bucle detenido en la línea " + line + ": la página quedó bloqueada más de ${formattedSeconds} s (posible bucle infinito). Se cortó para que el iPad no se congele.";
      if (!tripped) {
        tripped = true;
        if (_console && typeof _console.error === "function") {
          try { _console.error("[LoopGuard]", msg); } catch (_) {}
        }
      }
      throw createLoopGuardError(msg);
    }
  };
  if (_PromiseProto && _PromiseThen) {
    try {
      _PromiseProto.then = function (onFulfilled, onRejected) {
        microtaskHops += 1;
        scheduleMicrotaskReset();
        if (microtaskTripped || microtaskHops > MICROTASK_LIMIT) {
          var firstMicroTrip = !microtaskTripped;
          microtaskTripped = true;
          tripped = true;
          var mtMsg = "Bucle infinito de promesas/microtasks detectado y detenido por seguridad.";
          if (firstMicroTrip && _console && typeof _console.error === "function") {
            try { _console.error("[LoopGuard]", mtMsg); } catch (_) {}
          }
          try { _PromiseThen.call(this, undefined, function () {}); } catch (_) {}
          throw createLoopGuardError(mtMsg);
        }
        return _PromiseThen.call(this, onFulfilled, onRejected);
      };
    } catch (_) {}
  }
  if (_Promise && _PromiseResolve) {
    try {
      _Promise.resolve = function (value) {
        if (microtaskTripped) {
          throw createLoopGuardError("Bucle infinito de promesas/microtasks detectado y detenido por seguridad.");
        }
        return _PromiseResolve.call(this, value);
      };
    } catch (_) {}
  }
  ${isLikelyCatastrophicRegex.toString()}
  var regexSafetyCache = _MapCtor ? new _MapCtor() : null;
  var checkRegexAndNormalizeInput = function (re, str) {
    if (!re || typeof re.source !== "string") return { hasInput: false, value: str };
    var src = re.source;
    var isUnsafe;
    if (regexSafetyCache && regexSafetyCache.has(src)) {
      isUnsafe = regexSafetyCache.get(src);
    } else {
      isUnsafe = isLikelyCatastrophicRegex(src);
      if (regexSafetyCache) {
        if (regexSafetyCache.size >= 512) regexSafetyCache.clear();
        regexSafetyCache.set(src, isUnsafe);
      }
    }
    if (!isUnsafe) return { hasInput: false, value: str };
    if (typeof str === "symbol") return { hasInput: false, value: str };
    var inputStr = String(str);
    if (inputStr.length >= 24) {
      var redosMsg = "Expresión regular potencialmente catastrófica (ReDoS) detenida por seguridad.";
      if (!tripped) {
        tripped = true;
        if (_console && typeof _console.error === "function") {
          try { _console.error("[LoopGuard]", redosMsg); } catch (_) {}
        }
      }
      throw createLoopGuardError(redosMsg);
    }
    return { hasInput: true, value: inputStr };
  };
  if (_RegExpProto && _RegExpTest) {
    try {
      _RegExpProto.test = function (str) {
        var checked = checkRegexAndNormalizeInput(this, str);
        return _RegExpTest.call(this, checked.hasInput ? checked.value : str);
      };
    } catch (_) {}
  }
  if (_RegExpProto && _RegExpExec) {
    try {
      _RegExpProto.exec = function (str) {
        var checked = checkRegexAndNormalizeInput(this, str);
        return _RegExpExec.call(this, checked.hasInput ? checked.value : str);
      };
    } catch (_) {}
  }
  if (_Array && _ArrayFrom && _SymbolIterator) {
    var isBuiltinFastIterable = function (val) {
      if (typeof val === "string") return true;
      if (_ArrayIsArray && _ArrayIsArray(val)) return true;
      if (typeof String === "function" && val instanceof String) return true;
      if (_Set && val instanceof _Set) return true;
      if (_Map && val instanceof _Map) return true;
      if (_ArrayBufferIsView && _ArrayBufferIsView(val)) return true;
      return false;
    };
    try {
      _Array.from = function (iterable) {
        if (
          iterable !== null &&
          iterable !== undefined &&
          !isBuiltinFastIterable(iterable) &&
          typeof iterable[_SymbolIterator] === "function"
        ) {
          var origIterMethod = iterable[_SymbolIterator];
          var guardedIterable = {};
          guardedIterable[_SymbolIterator] = function () {
            var iter = origIterMethod.call(iterable);
            if (!iter || typeof iter.next !== "function") return iter;
            var origNext = iter.next;
            var guardedIter = {};
            guardedIter.next = function () {
              __guardFn(0);
              return origNext.apply(iter, arguments);
            };
            if (typeof iter["return"] === "function") {
              guardedIter["return"] = function () {
                return iter["return"].apply(iter, arguments);
              };
            }
            if (typeof iter["throw"] === "function") {
              guardedIter["throw"] = function () {
                return iter["throw"].apply(iter, arguments);
              };
            }
            guardedIter[_SymbolIterator] = function () {
              return guardedIter;
            };
            return guardedIter;
          };
          var callArgs = _ArraySlice ? _ArraySlice.call(arguments) : [iterable];
          callArgs[0] = guardedIterable;
          return _ArrayFrom.apply(this, callArgs);
        }
        return _ArrayFrom.apply(this, arguments);
      };
    } catch (_) {}
  }
  var __root = typeof globalThis !== "undefined" ? globalThis : window;
  try {
    if (_ObjectDefineProperty) {
      _ObjectDefineProperty(__root, "__studioLoopGuard", {
        value: __guardFn,
        writable: false,
        configurable: false,
        enumerable: false
      });
      if (typeof window !== "undefined" && window !== __root) {
        _ObjectDefineProperty(window, "__studioLoopGuard", {
          value: __guardFn,
          writable: false,
          configurable: false,
          enumerable: false
        });
      }
      if (_origFnProto) {
        _ObjectDefineProperty(_origFnProto, "__studioLoopGuard", {
          value: __guardFn,
          writable: false,
          configurable: false,
          enumerable: false
        });
        _ObjectDefineProperty(_origFnProto, "__studioOrigFnCtor", {
          value: _origFnCtor,
          writable: false,
          configurable: false,
          enumerable: false
        });
      }
    }
  } catch (_) {}
  if (typeof window !== "undefined" && !window.__studioLoopGuard) {
    window.__studioLoopGuard = function (line) {
      return __guardFn(line);
    };
  }
})();`;
}
