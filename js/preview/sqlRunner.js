/**
 * Motor interactivo de SQLite en memoria para archivos .sql en la Vista Previa.
 * Utiliza sql.js (compilado a WebAssembly) cargado desde CDN autorizado por CSP.
 * Permite ejecutar DDL/DML, tablas formateadas para SELECT, consultas interactivas y exportación a CSV/JSON.
 */

import {
  escapeHtml,
  escapeJsonForInlineScript,
  buildProjectHistoryStorageKey,
  loadBoundedStorageHistory,
  saveBoundedStorageHistoryEntry
} from "./previewUtils.js";

/**
 * Convierte un conjunto de resultados de sql.js a formato CSV estándar.
 * @param {Array<{ columns: string[], values: any[][] }>} results
 * @param {number} [maxRows] Límite de filas a serializar para prevenir desbordes de memoria.
 * @returns {string}
 */
export function convertResultsToCsv(results, maxRows = Infinity) {
  if (!Array.isArray(results) || results.length === 0) {
    return "";
  }

  const sections = [];
  const limit = Number.isFinite(maxRows) && maxRows > 0 ? maxRows : Infinity;

  for (const res of results) {
    if (!res || !Array.isArray(res.columns)) continue;
    const rowCount = Array.isArray(res.values) ? Math.min(res.values.length, limit) : 0;
    const lines = new Array(rowCount + 1);
    let lineIdx = 0;

    // Cabeceras
    lines[lineIdx++] = res.columns.map(escapeCsvField).join(",");

    // Filas con protección de volumen sin asignar un arreglo temporal .map() por fila
    if (Array.isArray(res.values)) {
      const cells = [];
      for (let i = 0; i < rowCount; i++) {
        const row = res.values[i];
        if (!Array.isArray(row)) continue;
        const cols = row.length;
        cells.length = cols;
        for (let c = 0; c < cols; c++) {
          cells[c] = escapeCsvField(row[c]);
        }
        lines[lineIdx++] = cells.join(",");
      }
      lines.length = lineIdx;
    }

    sections.push(lines.join("\r\n"));
  }

  return sections.join("\r\n\r\n");
}

function escapeCsvField(val) {
  if (val === null || val === undefined) return "";
  if (typeof val === "number") return String(val);
  let str;
  if (val instanceof Uint8Array || (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(val))) {
    const bytes = val instanceof Uint8Array ? val : new Uint8Array(val.buffer, val.byteOffset, val.byteLength);
    const previewLen = Math.min(bytes.byteLength, 32);
    let hex = "";
    for (let b = 0; b < previewLen; b += 1) {
      hex += bytes[b].toString(16).padStart(2, "0");
    }
    str =
      bytes.byteLength <= 32
        ? `0x${hex}`
        : `<BLOB ${bytes.byteLength} bytes: 0x${hex}…>`;
  } else {
    str = String(val);
    if (str.length > 32768) {
      str = `${str.slice(0, 32768)}… [truncado]`;
    }
  }
  if (str.length === 0) return "";
  const firstCode = str.charCodeAt(0);
  const trimmedLead = str.replace(/^[ \t\r\n]+/, "");
  const leadCode = trimmedLead.length > 0 ? trimmedLead.charCodeAt(0) : 0;
  const needsFormulaNeutralization =
    firstCode === 9 || // '\t'
    firstCode === 10 || // '\n'
    firstCode === 13 || // '\r'
    leadCode === 61 || // '='
    leadCode === 43 || // '+'
    leadCode === 64 || // '@'
    (leadCode === 45 && !/^-\d+(?:\.\d+)?$/.test(trimmedLead)); // '-' no numérico
  if (needsFormulaNeutralization) {
    str = `'${str}`;
  }
  if (
    needsFormulaNeutralization ||
    str.indexOf(",") !== -1 ||
    str.indexOf('"') !== -1 ||
    str.indexOf("\n") !== -1 ||
    str.indexOf("\r") !== -1
  ) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Elimina comentarios SQL (-- y /* * /) respetando literales entre comillas simples, dobles, backticks o [corchetes].
 * @param {string} sql
 * @returns {string}
 */
function stripSqlCommentsSafe(sql) {
  const src = String(sql || "");
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1] || "";
    if (ch === "'" || ch === '"' || ch === "`") {
      const q = ch;
      out += ch;
      i += 1;
      while (i < src.length) {
        out += src[i];
        if (src[i] === q) {
          if (src[i + 1] === q) {
            out += src[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "[") {
      const closeBracket = src.indexOf("]", i + 1);
      if (closeBracket === -1) {
        out += src.slice(i);
        break;
      }
      out += src.slice(i, closeBracket + 1);
      i = closeBracket + 1;
      continue;
    }
    if (ch === "-" && next === "-") {
      while (i < src.length && src[i] !== "\n") i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = src.indexOf("*/", i + 2);
      i = end === -1 ? src.length : end + 2;
      out += " ";
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function hasMultipleSqlStatements(sql) {
  const src = stripSqlCommentsSafe(sql);
  let i = 0;
  let seenSemicolon = false;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === "`") {
      const q = ch;
      i += 1;
      while (i < src.length) {
        if (src[i] === q) {
          if (src[i + 1] === q) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "[") {
      const closeBracket = src.indexOf("]", i + 1);
      i = closeBracket === -1 ? src.length : closeBracket + 1;
      continue;
    }
    if (ch === ";") {
      seenSemicolon = true;
    } else if (seenSemicolon && !/\s/.test(ch)) {
      return true;
    }
    i += 1;
  }
  return false;
}

/**
 * Divide un script SQL en sentencias ejecutables conservando la línea 1-based de inicio
 * real de cada sentencia (ignorando espacios y comentarios previos) y respetando cadenas,
 * identificadores entrecomillados y bloques BEGIN ... END en CREATE TRIGGER.
 * @param {string} sql
 * @returns {Array<{ sql: string, startLine: number }>}
 */
export function splitSqlStatementsWithLines(sql) {
  const src = String(sql || "");
  const backtick = String.fromCharCode(96);
  const statements = [];
  let i = 0;
  let line = 1;
  let stmtStartIdx = -1;
  let stmtStartLine = 0;
  let firstWords = [];
  let isCreateTrigger = false;
  let triggerBeginDepth = 0;
  let caseDepth = 0;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1] || "";

    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f") {
      i += 1;
      continue;
    }

    // Comentario de línea --
    if (ch === "-" && next === "-") {
      i += 2;
      while (i < src.length && src[i] !== "\n") {
        i += 1;
      }
      continue;
    }

    // Comentario de bloque /* ... */
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < src.length) {
        if (src[i] === "\n") {
          line += 1;
          i += 1;
          continue;
        }
        if (src[i] === "*" && src[i + 1] === "/") {
          i += 2;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Cadenas / identificadores entrecomillados
    if (ch === "'" || ch === '"' || ch === backtick) {
      if (stmtStartIdx === -1) {
        stmtStartIdx = i;
        stmtStartLine = line;
      }
      const q = ch;
      i += 1;
      while (i < src.length) {
        if (src[i] === "\n") {
          line += 1;
        }
        if (src[i] === q) {
          if (src[i + 1] === q) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Identificador entre corchetes [...]
    if (ch === "[") {
      if (stmtStartIdx === -1) {
        stmtStartIdx = i;
        stmtStartLine = line;
      }
      i += 1;
      while (i < src.length) {
        if (src[i] === "\n") {
          line += 1;
        }
        if (src[i] === "]") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Separador de sentencia
    if (ch === ";") {
      if (triggerBeginDepth === 0) {
        if (stmtStartIdx !== -1) {
          const piece = src.slice(stmtStartIdx, i + 1).trim();
          if (piece) {
            statements.push({ sql: piece, startLine: stmtStartLine });
          }
        }
        stmtStartIdx = -1;
        stmtStartLine = 0;
        firstWords = [];
        isCreateTrigger = false;
        triggerBeginDepth = 0;
        caseDepth = 0;
      }
      i += 1;
      continue;
    }

    if (stmtStartIdx === -1) {
      stmtStartIdx = i;
      stmtStartLine = line;
    }

    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < src.length && /[A-Za-z0-9_$]/.test(src[end])) {
        end += 1;
      }
      const upper = src.slice(i, end).toUpperCase();
      if (firstWords.length < 3) {
        firstWords.push(upper);
        if (
          (firstWords[0] === "CREATE" && firstWords[1] === "TRIGGER") ||
          (firstWords[0] === "CREATE" &&
            (firstWords[1] === "TEMP" || firstWords[1] === "TEMPORARY") &&
            firstWords[2] === "TRIGGER")
        ) {
          isCreateTrigger = true;
        }
      }
      if (isCreateTrigger) {
        if (upper === "BEGIN") {
          triggerBeginDepth += 1;
        } else if (triggerBeginDepth > 0 && upper === "CASE") {
          caseDepth += 1;
        } else if (upper === "END") {
          if (caseDepth > 0) {
            caseDepth -= 1;
          } else if (triggerBeginDepth > 0) {
            triggerBeginDepth -= 1;
          }
        }
      }
      i = end;
      continue;
    }

    i += 1;
  }

  if (stmtStartIdx !== -1) {
    const tail = src.slice(stmtStartIdx).trim();
    if (tail) {
      statements.push({ sql: tail, startLine: stmtStartLine });
    }
  }

  return statements;
}

/**
 * Convierte los resultados de sql.js a una estructura JSON limpia con nombres de columna como claves.
 * @param {Array<{ columns: string[], values: any[][] }>} results
 * @param {number} [maxRows] Límite de filas a serializar.
 * @returns {Array<Record<string, any>>}
 */
function serializeSqlCellForJson(cell) {
  if (cell === null || cell === undefined) return null;
  if (cell instanceof Uint8Array || (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(cell))) {
    const bytes = cell instanceof Uint8Array ? cell : new Uint8Array(cell.buffer, cell.byteOffset, cell.byteLength);
    const previewLen = Math.min(bytes.byteLength, 32);
    let hex = "";
    for (let b = 0; b < previewLen; b += 1) {
      hex += bytes[b].toString(16).padStart(2, "0");
    }
    return bytes.byteLength <= 32 ? `0x${hex}` : `<BLOB ${bytes.byteLength} bytes: 0x${hex}…>`;
  }
  if (typeof cell === "string" && cell.length > 32768) {
    return `${cell.slice(0, 32768)}… [truncado]`;
  }
  return cell;
}

/**
 * Convierte resultados de sql.js a un array de objetos JSON (seguro frente a `__proto__` y BLOBs enormes).
 * @param {Array<{ columns: string[], values: any[][] }>} results
 * @param {number} [maxRows] Límite de filas a serializar.
 * @returns {Array<Record<string, any>>}
 */
export function convertResultsToJson(results, maxRows = Infinity) {
  if (!Array.isArray(results) || results.length === 0) {
    return [];
  }

  const out = [];
  const limit = Number.isFinite(maxRows) && maxRows > 0 ? maxRows : Infinity;

  for (const res of results) {
    if (!res || !Array.isArray(res.columns) || !Array.isArray(res.values)) continue;
    const cols = res.columns;
    const rowLimit = Math.min(res.values.length, limit);
    for (let rowIndex = 0; rowIndex < rowLimit; rowIndex++) {
      const row = res.values[rowIndex];
      if (!Array.isArray(row)) continue;
      const obj = {};
      for (let i = 0; i < cols.length; i += 1) {
        Object.defineProperty(obj, cols[i], {
          value: serializeSqlCellForJson(row[i]),
          enumerable: true,
          writable: true,
          configurable: true
        });
      }
      out.push(obj);
    }
  }

  return out;
}

function isWithSelectStatement(strippedSql) {
  const src = String(strippedSql || "");
  const backtick = String.fromCharCode(96);
  let i = 0;
  let depth = 0;
  // Estados: "start" -> "cte_name" -> "after_cte_name" -> "expect_cte_body" -> "after_cte_body"
  let state = "start";
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === backtick) {
      const q = ch;
      i += 1;
      while (i < src.length) {
        if (src[i] === q) {
          if (src[i + 1] === q) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      if (depth === 0 && state === "cte_name") {
        state = "after_cte_name";
      }
      continue;
    }
    if (ch === "[") {
      const closeBracket = src.indexOf("]", i + 1);
      i = closeBracket === -1 ? src.length : closeBracket + 1;
      if (depth === 0 && state === "cte_name") {
        state = "after_cte_name";
      }
      continue;
    }
    if (ch === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && state === "expect_cte_body") {
          state = "after_cte_body";
        }
      }
      i += 1;
      continue;
    }
    if (depth === 0 && ch === ",") {
      if (state === "after_cte_body") {
        state = "cte_name";
      }
      i += 1;
      continue;
    }
    if (depth === 0 && /[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < src.length && /[A-Za-z0-9_$]/.test(src[end])) {
        end += 1;
      }
      const word = src.slice(i, end).toUpperCase();
      if (state === "start") {
        if (word === "WITH") {
          state = "cte_name";
        } else {
          return false;
        }
      } else if (state === "cte_name") {
        if (word !== "RECURSIVE") {
          state = "after_cte_name";
        }
      } else if (state === "after_cte_name") {
        if (word === "AS") {
          state = "expect_cte_body";
        }
      } else if (state === "expect_cte_body") {
        // Permite modificadores SQLite: AS NOT MATERIALIZED (...) / AS MATERIALIZED (...)
        if (word !== "NOT" && word !== "MATERIALIZED") {
          return false;
        }
      } else if (state === "after_cte_body") {
        if (
          word === "SELECT" ||
          word === "VALUES" ||
          word === "INSERT" ||
          word === "UPDATE" ||
          word === "DELETE" ||
          word === "REPLACE" ||
          word === "CREATE" ||
          word === "DROP" ||
          word === "ALTER" ||
          word === "PRAGMA"
        ) {
          return word === "SELECT" || word === "VALUES";
        }
        return false;
      }
      i = end;
      continue;
    }
    i += 1;
  }
  return false;
}

/**
 * Determina si una consulta SQL corresponde a una sentencia de selección (SELECT o WITH ... SELECT).
 * @param {string} sql
 * @returns {boolean}
 */
export function isSelectQuery(sql) {
  if (!sql || typeof sql !== "string") return false;
  if (hasMultipleSqlStatements(sql)) return false;
  const stripped = stripSqlCommentsSafe(sql).trim();
  if (/^SELECT\b/i.test(stripped)) return true;
  if (/^WITH\b/i.test(stripped)) return isWithSelectStatement(stripped);
  return false;
}

/**
 * Comprueba si la consulta ya contiene una cláusula LIMIT explícita a nivel externo
 * (ignorando comentarios, cadenas de texto y subconsultas/CTEs).
 * @param {string} sql
 * @param {(s: string) => string} [stripComments]
 * @returns {boolean}
 */
export function hasLimitClause(sql, stripComments = stripSqlCommentsSafe) {
  if (!sql || typeof sql !== "string") return false;
  const src = stripComments(sql);
  const backtick = String.fromCharCode(96);
  const NON_CLAUSE_PREV_WORDS = new Set([
    "SELECT", "AS", "AND", "OR", "NOT", "WHERE", "ON",
    "WHEN", "THEN", "ELSE", "CASE", "FROM", "JOIN", "SET", "INTO", "VALUES"
  ]);
  const NON_CLAUSE_PREV_CHARS = new Set([",", ".", "(", "=", "<", ">", "!", "+", "-", "*", "/", "%", "|"]);
  let i = 0;
  let depth = 0;
  let prevNonWs = "";
  let prevWord = "";
  while (i < src.length) {
    const ch = src[i];
    if (ch === "'" || ch === '"' || ch === backtick) {
      const q = ch;
      i += 1;
      while (i < src.length) {
        if (src[i] === q) {
          if (src[i + 1] === q) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      prevNonWs = q;
      prevWord = "";
      continue;
    }
    if (ch === "[") {
      const closeBracket = src.indexOf("]", i + 1);
      i = closeBracket === -1 ? src.length : closeBracket + 1;
      prevNonWs = "]";
      prevWord = "";
      continue;
    }
    if (ch === "(") {
      depth += 1;
      prevNonWs = "(";
      prevWord = "";
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (depth > 0) depth -= 1;
      prevNonWs = ")";
      prevWord = "";
      i += 1;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let end = i + 1;
      while (end < src.length && /[A-Za-z0-9_$]/.test(src[end])) end += 1;
      const word = src.slice(i, end);
      const upper = word.toUpperCase();
      if (
        depth === 0 &&
        upper === "LIMIT" &&
        !NON_CLAUSE_PREV_CHARS.has(prevNonWs) &&
        !NON_CLAUSE_PREV_WORDS.has(prevWord)
      ) {
        let j = end;
        while (j < src.length && /\s/.test(src[j])) j += 1;
        const tail = src.slice(j);
        if (/^(?:\(|\d|[+-]\s*\d|\?|[:@$][A-Za-z0-9_]*)/.test(tail)) {
          return true;
        }
      }
      prevNonWs = "id";
      prevWord = upper;
      i = end;
      continue;
    }
    if (!/\s/.test(ch)) {
      prevNonWs = ch;
      prevWord = "";
    }
    i += 1;
  }
  return false;
}

/**
 * Aplica paginación real a nivel de motor SQL mediante cláusulas LIMIT y OFFSET,
 * evitando materializar en la memoria de WebAssembly/JavaScript conjuntos masivos de filas.
 * @param {string} query Consulta SQL cruda
 * @param {number} [limit=50] Tamaño de página
 * @param {number} [offset=0] Desplazamiento inicial
 * @returns {string} Consulta SQL paginada
 */
export function applySqlPagination(query, limit = 50, offset = 0) {
  if (!query || typeof query !== "string") return "";
  const cleaned = stripSqlCommentsSafe(query).trim().replace(/;+\s*$/, "");
  if (!cleaned) return "";
  if (!isSelectQuery(cleaned) || hasLimitClause(cleaned)) {
    return cleaned + ";";
  }
  const safeLimit = Math.max(1, parseInt(limit, 10) || 50);
  const safeOffset = Math.max(0, parseInt(offset, 10) || 0);
  return `${cleaned} LIMIT ${safeLimit} OFFSET ${safeOffset};`;
}

/**
 * Genera una consulta de conteo para determinar el total de filas de un SELECT.
 * @param {string} query
 * @returns {string}
 */
export function buildCountQuery(query) {
  if (!query || typeof query !== "string") return "";
  const cleaned = stripSqlCommentsSafe(query).trim().replace(/;+\s*$/, "");
  if (!isSelectQuery(cleaned)) return "";
  // Evitar COUNT(*) sin acotar sobre CTEs recursivos (pueden ser infinitos sin LIMIT)
  if (/^WITH\s+RECURSIVE\b/i.test(cleaned) && !hasLimitClause(cleaned)) {
    return "";
  }
  return `SELECT COUNT(*) AS total_rows FROM (${cleaned});`;
}

const SQL_HISTORY_MAX = 10;
const SQL_HISTORY_MAX_CHARS = 4000;

export function getSqlHistoryKey(projectId) {
  return buildProjectHistoryStorageKey("ide.preview.sqlHistory", projectId);
}

export function loadSqlQueryHistory(projectId, storage = (typeof localStorage !== "undefined" ? localStorage : null)) {
  return loadBoundedStorageHistory(
    getSqlHistoryKey(projectId),
    storage,
    SQL_HISTORY_MAX,
    SQL_HISTORY_MAX_CHARS
  );
}

export function saveSqlQueryHistoryEntry(projectId, rawQuery, storage = (typeof localStorage !== "undefined" ? localStorage : null)) {
  return saveBoundedStorageHistoryEntry(
    getSqlHistoryKey(projectId),
    rawQuery,
    storage,
    SQL_HISTORY_MAX,
    SQL_HISTORY_MAX_CHARS
  );
}

/**
 * Punto de entrada ejecutado dentro del Blob Web Worker dedicado para SQLite WASM (sql.js).
 * Se serializa con Function.prototype.toString() dentro del documento HTML de vista previa.
 * @param {string} cdnBaseParam
 */
function sqlWorkerEntry(cdnBaseParam) {
  var SQL = null;
  var db = null;
  var disposed = false;
  var lastExecResults = [];
  var EXPORT_MAX_ROWS = 10000;
  var MAX_UI_ROWS = 5000;

  function summarizeCellForTransfer(cell, maxBytes, maxChars) {
    if (cell === null || cell === undefined) return cell;
    if (cell instanceof Uint8Array || (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(cell))) {
      var bytes = cell instanceof Uint8Array ? cell : new Uint8Array(cell.buffer, cell.byteOffset, cell.byteLength);
      if (bytes.byteLength > maxBytes) {
        var hex = "";
        for (var b = 0; b < maxBytes; b++) {
          hex += bytes[b].toString(16).padStart(2, "0");
        }
        return "<BLOB " + bytes.byteLength + " bytes: 0x" + hex + "…>";
      }
      return bytes;
    }
    if (typeof cell === "string" && cell.length > maxChars) {
      return cell.slice(0, maxChars) + "… [truncado]";
    }
    return cell;
  }

  function sanitizeResultsForTransfer(rawResults, maxRows, keepOriginalCount) {
    var list = Array.isArray(rawResults) ? rawResults : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (!r || !Array.isArray(r.columns)) continue;
      var vals = Array.isArray(r.values) ? r.values : [];
      var rowCap = typeof maxRows === "number" && maxRows > 0 ? Math.min(vals.length, maxRows) : vals.length;
      var safeRows = new Array(rowCap);
      for (var ri = 0; ri < rowCap; ri++) {
        var row = vals[ri];
        if (!Array.isArray(row)) {
          safeRows[ri] = row;
          continue;
        }
        var safeRow = new Array(row.length);
        for (var ci = 0; ci < row.length; ci++) {
          safeRow[ci] = summarizeCellForTransfer(row[ci], 32, 32768);
        }
        safeRows[ri] = safeRow;
      }
      var item = { columns: r.columns, values: safeRows };
      if (keepOriginalCount) {
        item.originalRowCount = vals.length;
      }
      out.push(item);
    }
    return out;
  }

  function applyExportRowCapWorker(rawResults, maxRows) {
    var limit = typeof maxRows === "number" && maxRows > 0 ? maxRows : EXPORT_MAX_ROWS;
    var truncated = false;
    var list = Array.isArray(rawResults) ? rawResults : [];
    var trimmedList = [];
    for (var i = 0; i < list.length; i++) {
      var r = list[i];
      if (!r || !Array.isArray(r.columns)) continue;
      var vals = Array.isArray(r.values) ? r.values : [];
      if (vals.length > limit) {
        truncated = true;
        trimmedList.push({ columns: r.columns, values: vals.slice(0, limit) });
      } else {
        trimmedList.push(r);
      }
    }
    return {
      results: sanitizeResultsForTransfer(trimmedList, limit, false),
      truncated: truncated
    };
  }

  function ensureSqlEngine(cdnBase) {
    if (SQL) return Promise.resolve(SQL);
    var base = cdnBase || cdnBaseParam;
    var attempt = 0;
    function tryInit() {
      attempt += 1;
      if (disposed) return Promise.reject(new Error("Worker cerrado"));
      if (attempt > 1) {
        self.postMessage({
          type: "status",
          status: "retrying",
          message: "Reintentando carga de SQLite WebAssembly..."
        });
      }
      return new Promise(function (resolve, reject) {
        try {
          if (typeof self.initSqlJs !== "function") {
            self.importScripts(base + "sql-wasm.js");
          }
          if (typeof self.initSqlJs !== "function") {
            reject(new Error("No se pudo cargar sql.js desde CDN."));
            return;
          }
          self.initSqlJs({
            locateFile: function (file) {
              return base + file;
            }
          }).then(function (engine) {
            if (disposed) {
              reject(new Error("Worker cerrado"));
              return;
            }
            SQL = engine;
            resolve(engine);
          }).catch(reject);
        } catch (err) {
          reject(err);
        }
      }).catch(function (err) {
        if (disposed) throw err;
        if (attempt < 2) {
          return new Promise(function (r) { setTimeout(r, 600); }).then(tryInit);
        }
        throw err;
      });
    }
    return tryInit();
  }

  function createFreshDb() {
    if (db && typeof db.close === "function") {
      try { db.close(); } catch (_) {}
    }
    db = new SQL.Database();
    try {
      db.run("PRAGMA max_page_count = 16384;");
    } catch (_) {}
  }

  function runStatementsInWorker(sqlText, applyRecursiveLimit) {
    var stmts = splitSqlStatementsWithLines(sqlText || "");
    var currentStartLine = stmts.length > 0 ? stmts[0].startLine : 1;
    var warnings = [];
    try {
      var res = [];
      for (var sIdx = 0; sIdx < stmts.length; sIdx++) {
        currentStartLine = stmts[sIdx].startLine || 1;
        var stmtSql = stmts[sIdx].sql;
        if (applyRecursiveLimit) {
          var cleanStmt = stripSqlCommentsSafe(stmtSql).trim().replace(/;+\s*$/, "");
          if (/^WITH\s+RECURSIVE\b/i.test(cleanStmt) && isWithSelectStatement(cleanStmt) && !hasLimitClause(cleanStmt, stripSqlCommentsSafe)) {
            stmtSql = cleanStmt + " LIMIT 5000;";
            warnings.push("Se aplicó LIMIT 5000 automático a una consulta WITH RECURSIVE sin límite para evitar congelar la pestaña.");
          }
        }
        var stmtRes = db.exec(stmtSql);
        if (Array.isArray(stmtRes) && stmtRes.length > 0) {
          for (var rIdx = 0; rIdx < stmtRes.length; rIdx++) {
            res.push(stmtRes[rIdx]);
          }
        }
      }
      var exportCache = [];
      for (var ei = 0; ei < res.length; ei++) {
        var er = res[ei];
        if (!er || !Array.isArray(er.columns)) continue;
        var ev = Array.isArray(er.values) ? er.values : [];
        exportCache.push({
          columns: er.columns,
          values: ev.length > EXPORT_MAX_ROWS + 1 ? ev.slice(0, EXPORT_MAX_ROWS + 1) : ev
        });
      }
      return {
        ok: true,
        exportCache: exportCache,
        uiResults: sanitizeResultsForTransfer(res, MAX_UI_ROWS, true),
        warnings: warnings
      };
    } catch (e) {
      return {
        ok: false,
        error: e && e.message ? String(e.message) : String(e),
        startLine: currentStartLine,
        warnings: warnings
      };
    }
  }

  self.onmessage = function (ev) {
    var msg = ev && ev.data;
    if (!msg || disposed) return;

    if (msg.type === "dispose") {
      disposed = true;
      if (db && typeof db.close === "function") {
        try { db.close(); } catch (_) {}
      }
      db = null;
      SQL = null;
      lastExecResults = [];
      try { self.close(); } catch (_) {}
      return;
    }

    if (msg.type === "init") {
      ensureSqlEngine(msg.cdnBase).then(function () {
        if (disposed) return;
        createFreshDb();
        lastExecResults = [];
        self.postMessage({ id: msg.id, ok: true, type: "init" });
      }).catch(function (err) {
        if (disposed) return;
        self.postMessage({
          id: msg.id,
          ok: false,
          type: "init",
          error: err && err.message ? String(err.message) : String(err)
        });
      });
      return;
    }

    if (msg.type === "reset") {
      ensureSqlEngine(msg.cdnBase).then(function () {
        if (disposed) return;
        createFreshDb();
        lastExecResults = [];
        var resetOut = runStatementsInWorker(msg.sql || "", msg.applyRecursiveLimit !== false);
        if (resetOut.ok) {
          lastExecResults = resetOut.exportCache;
          self.postMessage({
            id: msg.id,
            ok: true,
            type: "reset",
            results: resetOut.uiResults,
            warnings: resetOut.warnings
          });
        } else {
          lastExecResults = [];
          self.postMessage({
            id: msg.id,
            ok: false,
            type: "reset",
            error: resetOut.error,
            startLine: resetOut.startLine,
            warnings: resetOut.warnings
          });
        }
      }).catch(function (err) {
        if (disposed) return;
        self.postMessage({
          id: msg.id,
          ok: false,
          type: "reset",
          error: err && err.message ? String(err.message) : String(err),
          startLine: 1
        });
      });
      return;
    }

    if (msg.type === "exec") {
      if (!db) {
        self.postMessage({
          id: msg.id,
          ok: false,
          type: "exec",
          error: "Base de datos SQLite no inicializada.",
          startLine: 1
        });
        return;
      }
      var execOut = runStatementsInWorker(msg.sql || "", msg.applyRecursiveLimit !== false);
      if (execOut.ok) {
        lastExecResults = execOut.exportCache;
        self.postMessage({
          id: msg.id,
          ok: true,
          type: "exec",
          results: execOut.uiResults,
          warnings: execOut.warnings
        });
      } else {
        lastExecResults = [];
        self.postMessage({
          id: msg.id,
          ok: false,
          type: "exec",
          error: execOut.error,
          startLine: execOut.startLine,
          warnings: execOut.warnings
        });
      }
      return;
    }

    if (msg.type === "queryPage") {
      if (!db) {
        self.postMessage({
          id: msg.id,
          ok: false,
          type: "queryPage",
          error: "Base de datos SQLite no inicializada.",
          startLine: msg.startLine || 1
        });
        return;
      }
      var clean = String(msg.query || "");
      var safePage = Math.max(1, parseInt(msg.page, 10) || 1);
      var safePageSize = Math.max(1, parseInt(msg.pageSize, 10) || 50);
      var totalRows = msg.totalRows !== undefined ? msg.totalRows : null;
      if (msg.computeCount) {
        totalRows = null;
        if (!/^WITH\s+RECURSIVE\b/i.test(clean)) {
          try {
            var countSql = "SELECT COUNT(*) AS total_rows FROM (" + clean + ");";
            var countRes = db.exec(countSql);
            if (countRes && countRes[0] && countRes[0].values && countRes[0].values[0]) {
              totalRows = countRes[0].values[0][0];
            }
          } catch (_) {
            totalRows = null;
          }
        }
      }
      var offset = (safePage - 1) * safePageSize;
      var paginatedSql = clean + " LIMIT " + safePageSize + " OFFSET " + offset + ";";
      try {
        var pageRes = db.exec(paginatedSql);
        var safePageRes = sanitizeResultsForTransfer(pageRes || [], safePageSize, false);
        self.postMessage({
          id: msg.id,
          ok: true,
          type: "queryPage",
          results: safePageRes,
          totalRows: totalRows,
          page: safePage,
          pageSize: safePageSize,
          paginatedSql: paginatedSql
        });
      } catch (err) {
        self.postMessage({
          id: msg.id,
          ok: false,
          type: "queryPage",
          error: err && err.message ? String(err.message) : String(err),
          startLine: msg.startLine || 1
        });
      }
      return;
    }

    if (msg.type === "exportAll") {
      var maxRows = typeof msg.maxRows === "number" && msg.maxRows > 0 ? msg.maxRows : EXPORT_MAX_ROWS;
      if (db && msg.isPaginated && msg.query) {
        try {
          var boundedSql = String(msg.query) + " LIMIT " + (maxRows + 1) + ";";
          var fullRes = db.exec(boundedSql);
          if (fullRes && fullRes.length > 0) {
            var bounded = applyExportRowCapWorker(fullRes, maxRows);
            self.postMessage({
              id: msg.id,
              ok: true,
              type: "exportAll",
              results: bounded.results,
              isFull: !bounded.truncated,
              truncated: bounded.truncated
            });
            return;
          }
        } catch (_) {}
      }
      var cappedLast = applyExportRowCapWorker(lastExecResults, maxRows);
      self.postMessage({
        id: msg.id,
        ok: true,
        type: "exportAll",
        results: cappedLast.results,
        isFull: !msg.isPaginated && !cappedLast.truncated,
        truncated: cappedLast.truncated
      });
    }
  };
}

let cachedSqlPreviewParts = null;

function getSqlPreviewParts() {
  if (cachedSqlPreviewParts) return cachedSqlPreviewParts;
  cachedSqlPreviewParts = [
    `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https://cdn.jsdelivr.net blob:; connect-src https://cdn.jsdelivr.net blob: data:; worker-src blob:; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; object-src 'none'; form-action 'none';">
  <title>`,
    ` — SQLite en Vivo</title>
  <style>
    :root {
      --bg: oklch(15% 0.011 255);
      --card: oklch(20.5% 0.014 255);
      --card-alt: oklch(17.5% 0.012 255);
      --border: oklch(33% 0.016 255 / 0.65);
      --border-focus: oklch(72% 0.145 252);
      --ink: oklch(94.5% 0.007 255);
      --ink-dim: oklch(81% 0.012 255);
      --muted: oklch(67% 0.014 255);
      --accent: oklch(74% 0.13 252);
      --accent-solid: oklch(52% 0.165 252);
      --accent-hover: oklch(57% 0.165 252);
      --accent-ink: oklch(98% 0.005 252);
      --ok: oklch(66% 0.14 152);
      --ok-soft: oklch(66% 0.14 152 / 0.18);
      --warn: oklch(74% 0.14 75);
      --err: oklch(62% 0.18 25);
      --err-soft: oklch(62% 0.18 25 / 0.18);
      --font-body: "Plus Jakarta Sans", system-ui, -apple-system, sans-serif;
      --font-mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      background: var(--bg);
      color: var(--ink);
      font-family: var(--font-body);
      font-size: 13px;
      line-height: 1.5;
    }
    .sql-shell {
      max-width: 1000px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .sql-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
      padding: 12px 16px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
    }
    .sql-title-group {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .sql-title {
      font-weight: 600;
      font-size: 14px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .sql-badge {
      font-family: var(--font-mono);
      font-size: 11px;
      padding: 2px 8px;
      border-radius: 4px;
      background: var(--card-alt);
      border: 1px solid var(--border);
      color: var(--accent);
    }
    .sql-actions {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 6px;
      font-family: var(--font-body);
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
      border: 1px solid var(--border);
      background: var(--card-alt);
      color: var(--ink);
      transition: background 120ms ease;
    }
    .btn:hover { background: oklch(24% 0.015 255); }
    .btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .btn-primary {
      background: var(--accent-solid);
      color: var(--accent-ink);
      border-color: transparent;
    }
    .btn-primary:hover { background: var(--accent-hover); }
    .btn-danger {
      border-color: var(--err);
      color: var(--err);
    }
    .btn-danger:hover:not(:disabled) {
      background: var(--err-soft);
    }
    @media (pointer: coarse) {
      .btn { min-height: 44px; padding: 8px 14px; }
    }
    .sql-query-box {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .sql-query-label {
      font-size: 12px;
      color: var(--muted);
      font-weight: 500;
    }
    .sql-textarea {
      width: 100%;
      height: 72px;
      padding: 8px 10px;
      background: var(--bg);
      border: 1px solid var(--border);
      border-radius: 6px;
      color: var(--ink);
      font-family: var(--font-mono);
      font-size: 12px;
      resize: vertical;
      line-height: 1.4;
    }
    .sql-textarea:focus {
      outline: 2px solid var(--border-focus);
      outline-offset: -1px;
    }
    .sql-query-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .sql-hint {
      font-size: 11px;
      color: var(--muted);
    }
    .sql-results-container {
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .sql-result-card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
      overflow: hidden;
    }
    .sql-card-head {
      padding: 8px 14px;
      background: var(--card-alt);
      border-bottom: 1px solid var(--border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 12px;
    }
    .sql-card-query {
      font-family: var(--font-mono);
      color: var(--ink-dim);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 75%;
    }
    .sql-card-count {
      color: var(--muted);
      font-size: 11px;
    }
    .sql-table-wrap {
      overflow-x: auto;
      max-height: 380px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      text-align: left;
      font-size: 12px;
      font-family: var(--font-mono);
    }
    th {
      background: oklch(18% 0.013 255);
      color: var(--accent);
      padding: 8px 12px;
      border-bottom: 1px solid var(--border);
      position: sticky;
      top: 0;
      font-weight: 600;
      white-space: nowrap;
    }
    td {
      padding: 7px 12px;
      border-bottom: 1px solid oklch(27% 0.015 255 / 0.5);
      color: var(--ink);
      white-space: nowrap;
    }
    tr:last-child td { border-bottom: none; }
    tr:hover td { background: oklch(22% 0.014 255); }
    .status-banner {
      padding: 10px 14px;
      border-radius: 6px;
      font-size: 12px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .status-ok {
      background: var(--ok-soft);
      border: 1px solid var(--ok);
      color: var(--ok);
    }
    .status-err {
      background: var(--err-soft);
      border: 1px solid var(--err);
      color: var(--err);
      font-family: var(--font-mono);
      white-space: pre-wrap;
    }
    .status-loading {
      color: var(--warn);
    }
    .sql-pagination-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 10px;
      padding: 8px 14px;
      background: var(--card-alt);
      border-top: 1px solid var(--border);
      font-size: 11px;
      color: var(--muted);
    }
    .sql-pagination-info {
      font-variant-numeric: tabular-nums;
      color: var(--ink);
    }
    .sql-pagination-actions {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .sql-pagination-actions .btn {
      padding: 4px 10px;
      font-size: 11px;
    }
    .sql-pagination-actions .btn:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .sql-history-bar {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .sql-history-bar[hidden] {
      display: none;
    }
    .sql-history-label {
      font-size: 11px;
      color: var(--muted);
    }
    .sql-history-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .sql-history-chip {
      max-width: 240px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding: 3px 8px;
      border-radius: 999px;
      border: 1px solid var(--border);
      background: var(--card-alt);
      color: var(--ink-dim);
      font-family: var(--font-mono);
      font-size: 11px;
      cursor: pointer;
    }
    .sql-history-chip:hover {
      border-color: var(--accent);
      color: var(--ink);
    }
  </style>
  <link rel="preconnect" href="https://cdn.jsdelivr.net" crossorigin>
</head>
<body>
  <div class="sql-shell">
    <div class="sql-header">
      <div class="sql-title-group">
        <span class="sql-title">SQLite 3 (En Vivo)</span>
        <span class="sql-badge">`,
    `</span>
        <span id="engine-status" class="sql-hint status-loading">Iniciando motor SQLite...</span>
      </div>
      <div class="sql-actions">
        <button type="button" id="btn-stop-sql" class="btn btn-danger" title="Detener ejecución SQL en curso" disabled>Detener</button>
        <button type="button" id="btn-export-csv" class="btn" title="Descargar todos los resultados de la consulta en CSV">Exportar CSV</button>
        <button type="button" id="btn-export-json" class="btn" title="Descargar todos los resultados de la consulta en JSON">Exportar JSON</button>
        <button type="button" id="btn-reset-db" class="btn" title="Reiniciar base de datos">Reiniciar DB</button>
      </div>
    </div>

    <div class="sql-query-box">
      <label for="interactive-sql" class="sql-query-label">Consulta SQL adicional sobre la base de datos en memoria:</label>
      <textarea id="interactive-sql" class="sql-textarea" placeholder="SELECT * FROM tabla WHERE ...;" spellcheck="false"></textarea>
      <div id="sql-history-bar" class="sql-history-bar" hidden>
        <span class="sql-history-label">Consultas recientes:</span>
        <div id="sql-history-chips" class="sql-history-chips"></div>
      </div>
      <div class="sql-query-footer">
        <span class="sql-hint">Presioná Ctrl + Enter para ejecutar la consulta</span>
        <button type="button" id="btn-run-query" class="btn btn-primary">Ejecutar consulta</button>
      </div>
    </div>

    <div id="results-area" class="sql-results-container"></div>
  </div>

  <script>
    (function () {
      var initialScript = `,
    `;
      var bridgeNonce = `,
    `;
      var recentQueries = `,
    `;
      var scriptTitle = `,
    `;
      var SQL_CDN_BASE = "https://cdn.jsdelivr.net/npm/sql.js@1.12.0/dist/";
      var SQL_WASM_JS_URL = SQL_CDN_BASE + "sql-wasm.js";
      var SQL_EXEC_TIMEOUT_MS = 15000;
      var db = null;
      var sqlEngine = null;
      var isDisposed = false;
      var isBusy = false;
      var useWorkerMode = true;
      var activeWorker = null;
      var workerBlobUrl = null;
      var sawWorkerMessage = false;
      var workerReqSeq = 0;
      var pendingWorkerOp = null;
      var workerReady = false;
      var workerBootPromise = null;
      var canReplayInitialOnRespawn = false;
      var execTimeoutId = 0;
      var retryTimerId = 0;
      var mainThreadGen = 0;
      var opSeq = 0;
      var lastResults = [];
      var lastFullQuery = null;
      var isPaginatedQuery = false;
      var resultsArea = document.getElementById("results-area");
      var statusEl = document.getElementById("engine-status");
      var queryInput = document.getElementById("interactive-sql");
      var historyBar = document.getElementById("sql-history-bar");
      var historyChips = document.getElementById("sql-history-chips");
      var btnRun = document.getElementById("btn-run-query");
      var btnStop = document.getElementById("btn-stop-sql");
      var btnReset = document.getElementById("btn-reset-db");
      var btnCsv = document.getElementById("btn-export-csv");
      var btnJson = document.getElementById("btn-export-json");

      function safeSetTimeout(fn, ms) {
        if (typeof setTimeout === "function") return setTimeout(fn, ms);
        if (typeof window !== "undefined" && typeof window.setTimeout === "function") return window.setTimeout(fn, ms);
        return 0;
      }

      function safeClearTimeout(id) {
        if (!id) return;
        if (typeof clearTimeout === "function") {
          clearTimeout(id);
          return;
        }
        if (typeof window !== "undefined" && typeof window.clearTimeout === "function") {
          window.clearTimeout(id);
        }
      }

      function clearExecTimeout() {
        safeClearTimeout(execTimeoutId);
        execTimeoutId = 0;
      }

      function clearRetryTimer() {
        safeClearTimeout(retryTimerId);
        retryTimerId = 0;
      }

      function setBusy(nextBusy) {
        isBusy = Boolean(nextBusy);
        if (btnStop) {
          btnStop.disabled = !isBusy;
        }
      }

      function revokeWorkerBlobUrl() {
        if (workerBlobUrl) {
          var urlToRevoke = workerBlobUrl;
          workerBlobUrl = null;
          try {
            if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
              URL.revokeObjectURL(urlToRevoke);
            }
          } catch (_) {}
        }
      }

      function showErrorBanner(text) {
        if (!resultsArea) return;
        var errDiv = document.createElement("div");
        errDiv.className = "status-banner status-err";
        errDiv.textContent = text;
        resultsArea.appendChild(errDiv);
      }

      function terminateWorker(cancelReason) {
        clearExecTimeout();
        var pending = pendingWorkerOp;
        pendingWorkerOp = null;
        workerReady = false;
        workerBootPromise = null;
        if (activeWorker) {
          var w = activeWorker;
          activeWorker = null;
          w.onmessage = null;
          w.onerror = null;
          try { w.terminate(); } catch (_) {}
        }
        revokeWorkerBlobUrl();
        if (pending && typeof pending.reject === "function") {
          var err = new Error(cancelReason || "Worker SQLite detenido.");
          err.isCancelled = true;
          pending.reject(err);
        }
      }

      function renderRecentQueries() {
        if (!historyBar || !historyChips) return;
        historyChips.innerHTML = "";
        if (!Array.isArray(recentQueries) || recentQueries.length === 0) {
          historyBar.hidden = true;
          return;
        }
        historyBar.hidden = false;
        for (var i = 0; i < recentQueries.length; i++) {
          (function (qText) {
            var chip = document.createElement("button");
            chip.type = "button";
            chip.className = "sql-history-chip";
            var oneLine = String(qText).replace(/\\s+/g, " ").trim();
            chip.textContent = oneLine.length > 42 ? oneLine.slice(0, 41) + "\\u2026" : oneLine;
            chip.title = qText;
            chip.addEventListener("click", function () {
              queryInput.value = qText;
              if (typeof queryInput.focus === "function") queryInput.focus();
            });
            historyChips.appendChild(chip);
          })(recentQueries[i]);
        }
      }

      function recordRecentQuery(rawQuery) {
        var trimmed = String(rawQuery || "").trim();
        if (!trimmed || trimmed.length > 4000) return;
        if (!Array.isArray(recentQueries)) recentQueries = [];
        if (recentQueries[0] !== trimmed) {
          recentQueries.unshift(trimmed);
          if (recentQueries.length > 10) recentQueries.length = 10;
        }
        renderRecentQueries();
        postToParent({
          source: "studio-ide-preview",
          action: "sql-history-push",
          query: trimmed
        });
      }

      function disposeDb() {
        if (isDisposed) return;
        isDisposed = true;
        mainThreadGen += 1;
        opSeq += 1;
        clearExecTimeout();
        clearRetryTimer();
        terminateWorker("Sesión SQL cerrada.");
        if (db && typeof db.close === "function") {
          try { db.close(); } catch (_) {}
        }
        db = null;
        sqlEngine = null;
        try { window.SQL = null; } catch (_) {}
        lastResults = [];
        lastFullQuery = null;
        isPaginatedQuery = false;
        setBusy(false);
      }

      function suspendWorkerOnHide() {
        if (isDisposed || !useWorkerMode) return;
        opSeq += 1;
        clearExecTimeout();
        clearRetryTimer();
        var wasBusy = isBusy;
        if (activeWorker) {
          terminateWorker("Ejecución SQL pausada al ocultar la pestaña.");
        }
        if (wasBusy) {
          setBusy(false);
          if (statusEl) {
            statusEl.textContent = "Ejecución SQL pausada al ocultar la pestaña.";
            statusEl.style.color = "var(--warn)";
          }
        }
      }

      function postToParent(payload) {
        if (bridgeNonce) {
          payload.nonce = bridgeNonce;
        }
        try {
          parent.postMessage(payload, "*");
        } catch (_) {}
      }

      function sendLog(level, text) {
        postToParent({
          source: "studio-ide-preview",
          level: level,
          text: text
        });
      }

      function loadSqlJsScriptTag(onLoaded, onError) {
        if (typeof window.initSqlJs === "function") {
          onLoaded();
          return;
        }
        if (!document || !document.head || typeof document.createElement !== "function") {
          onError(new Error("No se pudo cargar sql.js desde CDN."));
          return;
        }
        var s = document.createElement("script");
        s.src = SQL_WASM_JS_URL;
        s.crossOrigin = "anonymous";
        s.onload = function () {
          if (typeof window.initSqlJs === "function") {
            onLoaded();
          } else {
            onError(new Error("No se pudo cargar sql.js desde CDN."));
          }
        };
        s.onerror = function () {
          try { if (s.parentNode) s.parentNode.removeChild(s); } catch (_) {}
          onError(new Error("No se pudo cargar sql.js desde CDN."));
        };
        document.head.appendChild(s);
      }

      function initMainThreadDatabase(attempt, afterReady) {
        var tryNum = attempt || 1;
        var initGen = mainThreadGen;
        setBusy(true);
        statusEl.textContent = tryNum > 1 ? "Reintentando carga de SQLite WebAssembly..." : "Cargando WebAssembly...";
        statusEl.style.color = "var(--warn)";

        function onInitFail(err) {
          if (isDisposed || initGen !== mainThreadGen) return;
          if (tryNum < 2) {
            retryTimerId = safeSetTimeout(function () {
              retryTimerId = 0;
              if (!isDisposed && initGen === mainThreadGen) {
                initMainThreadDatabase(tryNum + 1, afterReady);
              }
            }, 600);
            return;
          }
          setBusy(false);
          var msg = err && err.message ? err.message : String(err || "No se pudo cargar sql.js desde CDN.");
          statusEl.textContent = "Error al iniciar SQLite: " + msg;
          statusEl.style.color = "var(--err)";
          sendLog("error", "Error SQLite: " + msg);
        }

        loadSqlJsScriptTag(function () {
          if (isDisposed || initGen !== mainThreadGen) return;
          if (!window.initSqlJs) {
            setBusy(false);
            statusEl.textContent = "Error: no se pudo cargar sql.js desde CDN.";
            statusEl.style.color = "var(--err)";
            return;
          }
          window.initSqlJs({
            locateFile: function (file) {
              return SQL_CDN_BASE + file;
            }
          }).then(function (SQL) {
            if (isDisposed || initGen !== mainThreadGen) return;
            sqlEngine = SQL;
            window.SQL = SQL;
            if (db && typeof db.close === "function") {
              try { db.close(); } catch (_) {}
            }
            db = new SQL.Database();
            try {
              db.run("PRAGMA max_page_count = 16384;");
            } catch (_) {}
            statusEl.textContent = "Listo para consultas";
            statusEl.style.color = "var(--ok)";
            if (typeof afterReady === "function") {
              setBusy(false);
              afterReady();
            } else {
              runFullScriptMainThread(initialScript);
              setBusy(false);
            }
          }).catch(onInitFail);
        }, onInitFail);
      }

      function buildSqlWorkerSource() {
        return [
          stripSqlCommentsSafe.toString(),
          hasMultipleStatementsClient.toString(),
          hasLimitClauseClient.toString(),
          isWithSelectStatementClient.toString(),
          splitSqlStatementsWithLinesClient.toString(),
          sqlWorkerEntryClient.toString(),
          "sqlWorkerEntry(" + JSON.stringify(SQL_CDN_BASE) + ");"
        ].join("\\n");
      }

      function spawnSqlWorker() {
        if (isDisposed || !useWorkerMode) return null;
        if (
          typeof Worker !== "function" ||
          typeof Blob !== "function" ||
          typeof URL === "undefined" ||
          typeof URL.createObjectURL !== "function"
        ) {
          useWorkerMode = false;
          return null;
        }
        try {
          var src = buildSqlWorkerSource();
          var blob = new Blob([src], { type: "text/javascript" });
          workerBlobUrl = URL.createObjectURL(blob);
          var w = new Worker(workerBlobUrl);
          sawWorkerMessage = false;
          workerReady = false;
          activeWorker = w;

          w.onmessage = function (ev) {
            if (w !== activeWorker || isDisposed) return;
            sawWorkerMessage = true;
            revokeWorkerBlobUrl();
            var msg = ev && ev.data;
            if (!msg) return;
            if (msg.type === "status") {
              if (msg.message && statusEl) {
                statusEl.textContent = msg.message;
                statusEl.style.color = "var(--warn)";
              }
              return;
            }
            if (pendingWorkerOp && msg.id === pendingWorkerOp.id) {
              clearExecTimeout();
              var op = pendingWorkerOp;
              pendingWorkerOp = null;
              op.resolve(msg);
            }
          };

          w.onerror = function (ev) {
            if (ev && typeof ev.preventDefault === "function") {
              ev.preventDefault();
            }
            if (w !== activeWorker || isDisposed) return;
            var hadMessage = sawWorkerMessage;
            var errMsg = ev && ev.message ? String(ev.message) : "Error en el Worker SQLite.";
            var pending = pendingWorkerOp;
            pendingWorkerOp = null;
            terminateWorker(errMsg);
            if (!hadMessage) {
              useWorkerMode = false;
              if (pending && typeof pending.reject === "function") {
                var fbErr = new Error("WORKER_UNAVAILABLE");
                fbErr.isFallback = true;
                pending.reject(fbErr);
              } else {
                initMainThreadDatabase(1);
              }
              return;
            }
            if (pending && typeof pending.reject === "function") {
              pending.reject(new Error(errMsg));
            }
          };

          return w;
        } catch (_) {
          revokeWorkerBlobUrl();
          useWorkerMode = false;
          return null;
        }
      }

      function sendWorkerRequest(payload, options) {
        var opts = options || {};
        return new Promise(function (resolve, reject) {
          if (isDisposed) {
            var disposedErr = new Error("Sesión SQL cerrada.");
            disposedErr.isCancelled = true;
            reject(disposedErr);
            return;
          }
          if (!activeWorker) {
            if (!spawnSqlWorker()) {
              var noWorkerErr = new Error("WORKER_UNAVAILABLE");
              noWorkerErr.isFallback = true;
              reject(noWorkerErr);
              return;
            }
          }
          var reqId = ++workerReqSeq;
          var msg = Object.assign({}, payload, { id: reqId });
          pendingWorkerOp = {
            id: reqId,
            resolve: resolve,
            reject: reject,
            onFallback: opts.onFallback || null
          };
          clearExecTimeout();
          if (opts.withTimeout) {
            execTimeoutId = safeSetTimeout(function () {
              execTimeoutId = 0;
              if (isDisposed || !pendingWorkerOp || pendingWorkerOp.id !== reqId) return;
              opSeq += 1;
              var timeoutMsg = "Tiempo máximo de ejecución SQL excedido (15s). Consulta detenida.";
              terminateWorker(timeoutMsg);
              setBusy(false);
              if (statusEl) {
                statusEl.textContent = timeoutMsg;
                statusEl.style.color = "var(--err)";
              }
              sendLog("error", timeoutMsg);
              showErrorBanner(timeoutMsg);
            }, SQL_EXEC_TIMEOUT_MS);
          }
          try {
            activeWorker.postMessage(msg);
          } catch (postErr) {
            clearExecTimeout();
            pendingWorkerOp = null;
            terminateWorker("No se pudo enviar mensaje al Worker SQLite.");
            reject(postErr);
          }
        });
      }

      function ensureWorkerInitialized(replayInitialOnRespawn, expectedOpSeq) {
        if (isDisposed || (expectedOpSeq !== undefined && expectedOpSeq !== opSeq)) {
          return Promise.reject(Object.assign(new Error("Operación SQL cancelada."), { isCancelled: true }));
        }
        if (!useWorkerMode) return Promise.reject(Object.assign(new Error("WORKER_UNAVAILABLE"), { isFallback: true }));
        if (activeWorker && workerReady) return Promise.resolve();
        if (workerBootPromise) return workerBootPromise;

        var shouldReplay = Boolean(replayInitialOnRespawn && canReplayInitialOnRespawn && String(initialScript || "").trim());
        workerBootPromise = sendWorkerRequest(
          { type: "init", cdnBase: SQL_CDN_BASE },
          { withTimeout: false }
        ).then(function (resp) {
          if (isDisposed || (expectedOpSeq !== undefined && expectedOpSeq !== opSeq)) {
            throw Object.assign(new Error("Operación SQL cancelada."), { isCancelled: true });
          }
          if (!resp || !resp.ok) {
            throw new Error((resp && resp.error) || "No se pudo iniciar SQLite.");
          }
          workerReady = true;
          if (!shouldReplay) return;
          return sendWorkerRequest(
            { type: "exec", sql: initialScript, applyRecursiveLimit: true },
            { withTimeout: true }
          ).then(function (execResp) {
            if (!execResp || !execResp.ok) {
              throw new Error((execResp && execResp.error) || "Error al reconstruir esquema inicial.");
            }
          });
        }).finally(function () {
          workerBootPromise = null;
        });

        return workerBootPromise;
      }

      function formatSqlCellDisplay(cell) {
        if (cell === null || cell === undefined) return "NULL";
        if (cell instanceof Uint8Array || (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(cell))) {
          var bytes = cell instanceof Uint8Array ? cell : new Uint8Array(cell.buffer, cell.byteOffset, cell.byteLength);
          var prevLen = Math.min(bytes.byteLength, 16);
          var hex = "";
          for (var b = 0; b < prevLen; b++) {
            hex += bytes[b].toString(16).padStart(2, "0");
          }
          return "<BLOB " + bytes.byteLength + " bytes: 0x" + hex + (bytes.byteLength > 16 ? "…" : "") + ">";
        }
        var str = String(cell);
        if (str.length > 2000) {
          return str.slice(0, 2000) + "… [" + str.length + " chars]";
        }
        return str;
      }

      function formatSqlCellJson(cell) {
        if (cell === null || cell === undefined) return null;
        if (cell instanceof Uint8Array || (typeof ArrayBuffer !== "undefined" && ArrayBuffer.isView(cell))) {
          var bytes = cell instanceof Uint8Array ? cell : new Uint8Array(cell.buffer, cell.byteOffset, cell.byteLength);
          var prevLen = Math.min(bytes.byteLength, 32);
          var hex = "";
          for (var b = 0; b < prevLen; b++) {
            hex += bytes[b].toString(16).padStart(2, "0");
          }
          return bytes.byteLength <= 32 ? ("0x" + hex) : ("<BLOB " + bytes.byteLength + " bytes: 0x" + hex + "…>");
        }
        if (typeof cell === "string" && cell.length > 32768) {
          return cell.slice(0, 32768) + "… [truncado]";
        }
        return cell;
      }

      function renderResults(results, queryContext, meta) {
        if (!results || results.length === 0) {
          var note = document.createElement("div");
          note.className = "status-banner status-ok";
          note.textContent = "\\u2713 Sentencia ejecutada con éxito (sin filas devueltas).";
          resultsArea.appendChild(note);
          return;
        }

        var MAX_SQL_DISPLAY_ROWS = 5000;
        results.forEach(function (res, idx) {
          var originalRowCount = typeof res.originalRowCount === "number"
            ? res.originalRowCount
            : (res.values ? res.values.length : 0);
          var isTruncated = !meta && originalRowCount > MAX_SQL_DISPLAY_ROWS;
          var activeValues = isTruncated && res.values.length > MAX_SQL_DISPLAY_ROWS
            ? res.values.slice(0, MAX_SQL_DISPLAY_ROWS)
            : res.values;

          var card = document.createElement("div");
          card.className = "sql-result-card";

          var head = document.createElement("div");
          head.className = "sql-card-head";

          var querySpan = document.createElement("span");
          querySpan.className = "sql-card-query";
          querySpan.textContent = queryContext || ("Resultado #" + (idx + 1));

          var countSpan = document.createElement("span");
          countSpan.className = "sql-card-count";
          if (meta && meta.totalRows !== null && meta.totalRows !== undefined) {
            countSpan.textContent = meta.totalRows + " fila(s) totales / " + res.columns.length + " columna(s)";
          } else if (isTruncated) {
            countSpan.textContent = MAX_SQL_DISPLAY_ROWS + " de " + originalRowCount + " filas (límite de memoria) / " + res.columns.length + " cols";
            countSpan.title = "La consulta superó el lote de 5.000 filas. Se muestran las primeras 5.000 para optimizar el DOM y la memoria de WebKit.";
          } else {
            countSpan.textContent = res.values.length + " fila(s) / " + res.columns.length + " columna(s)";
          }

          head.appendChild(querySpan);
          head.appendChild(countSpan);
          card.appendChild(head);

          if (isTruncated) {
            var warnBanner = document.createElement("div");
            warnBanner.className = "sql-hint";
            warnBanner.style.padding = "6px 12px";
            warnBanner.style.color = "var(--warn)";
            warnBanner.textContent = "\\u26a0\\ufe0f La consulta devolvió " + originalRowCount + " filas. Se muestran las primeras " + MAX_SQL_DISPLAY_ROWS + " para prevenir saturación de memoria. Usá LIMIT y OFFSET para paginar consultas masivas.";
            card.appendChild(warnBanner);
          }

          var tableWrap = document.createElement("div");
          tableWrap.className = "sql-table-wrap";

          var table = document.createElement("table");
          var thead = document.createElement("thead");
          var headerRow = document.createElement("tr");

          res.columns.forEach(function (col) {
            var th = document.createElement("th");
            th.textContent = col;
            headerRow.appendChild(th);
          });
          thead.appendChild(headerRow);
          table.appendChild(thead);

          var tbody = document.createElement("tbody");
          table.appendChild(tbody);
          tableWrap.appendChild(table);
          card.appendChild(tableWrap);

          var PAGE_SIZE = 50;

          if (meta && meta.isRealPagination) {
            // Paginación real en el motor SQLite (LIMIT y OFFSET)
            var pagBar = document.createElement("div");
            pagBar.className = "sql-pagination-bar";

            var pageInfo = document.createElement("span");
            pageInfo.className = "sql-pagination-info";
            var startIdx = (meta.currentPage - 1) * meta.pageSize + 1;
            var endIdx = meta.totalRows !== null ? Math.min(meta.totalRows, meta.currentPage * meta.pageSize) : (startIdx + res.values.length - 1);
            pageInfo.textContent = "Página " + meta.currentPage + " de " + meta.totalPages + (meta.totalRows !== null ? " (filas " + startIdx + " a " + endIdx + " de " + meta.totalRows + ")" : "") + " [Paginación SQL: LIMIT " + meta.pageSize + "]";

            var btnPrev = document.createElement("button");
            btnPrev.type = "button";
            btnPrev.className = "btn";
            btnPrev.textContent = "\\u2039 Anterior";
            btnPrev.disabled = meta.currentPage <= 1;

            var btnNext = document.createElement("button");
            btnNext.type = "button";
            btnNext.className = "btn";
            btnNext.textContent = "Siguiente \\u203a";
            btnNext.disabled = meta.currentPage >= meta.totalPages || res.values.length < meta.pageSize;

            btnPrev.addEventListener("click", function () {
              if (meta.currentPage > 1) meta.onPageChange(meta.currentPage - 1);
            });
            btnNext.addEventListener("click", function () {
              if (meta.currentPage < meta.totalPages) meta.onPageChange(meta.currentPage + 1);
            });

            var actionsWrap = document.createElement("div");
            actionsWrap.className = "sql-pagination-actions";
            actionsWrap.appendChild(btnPrev);
            actionsWrap.appendChild(btnNext);

            var btnPageCsv = document.createElement("button");
            btnPageCsv.type = "button";
            btnPageCsv.className = "btn";
            btnPageCsv.title = "Descargar únicamente las filas mostradas en esta página (" + res.values.length + " filas)";
            btnPageCsv.textContent = "CSV (Esta página)";
            btnPageCsv.addEventListener("click", function () {
              var lines = [res.columns.map(safeCsvCell).join(",")];
              res.values.forEach(function (row) {
                lines.push(row.map(safeCsvCell).join(","));
              });
              downloadBlob("resultados_sql_pagina_" + meta.currentPage + ".csv", lines.join("\\r\\n"), "text/csv;charset=utf-8");
              sendLog("log", "Exportada página " + meta.currentPage + " en CSV (" + res.values.length + " filas)");
            });
            actionsWrap.appendChild(btnPageCsv);

            pagBar.appendChild(pageInfo);
            pagBar.appendChild(actionsWrap);
            card.appendChild(pagBar);

            res.values.forEach(function (row) {
              var tr = document.createElement("tr");
              row.forEach(function (cell) {
                var td = document.createElement("td");
                td.textContent = formatSqlCellDisplay(cell);
                tr.appendChild(td);
              });
              tbody.appendChild(tr);
            });
          } else if (activeValues.length > PAGE_SIZE) {
            var currentPage = 1;
            var totalPages = Math.ceil(activeValues.length / PAGE_SIZE);

            var pagBar = document.createElement("div");
            pagBar.className = "sql-pagination-bar";

            var pageInfo = document.createElement("span");
            pageInfo.className = "sql-pagination-info";

            var btnPrev = document.createElement("button");
            btnPrev.type = "button";
            btnPrev.className = "btn";
            btnPrev.textContent = "\\u2039 Anterior";

            var btnNext = document.createElement("button");
            btnNext.type = "button";
            btnNext.className = "btn";
            btnNext.textContent = "Siguiente \\u203a";

            function renderPage(page) {
              currentPage = Math.max(1, Math.min(page, totalPages));
              tbody.innerHTML = "";
              var startIdx = (currentPage - 1) * PAGE_SIZE;
              var endIdx = Math.min(activeValues.length, startIdx + PAGE_SIZE);
              pageInfo.textContent = "Página " + currentPage + " de " + totalPages + " (filas " + (startIdx + 1) + " a " + endIdx + " de " + activeValues.length + ")" + (isTruncated ? " [primeras " + MAX_SQL_DISPLAY_ROWS + "]" : "");
              btnPrev.disabled = currentPage === 1;
              btnNext.disabled = currentPage === totalPages;

              for (var i = startIdx; i < endIdx; i++) {
                var row = activeValues[i];
                var tr = document.createElement("tr");
                row.forEach(function (cell) {
                  var td = document.createElement("td");
                  td.textContent = formatSqlCellDisplay(cell);
                  tr.appendChild(td);
                });
                tbody.appendChild(tr);
              }
            }

            btnPrev.addEventListener("click", function () { renderPage(currentPage - 1); });
            btnNext.addEventListener("click", function () { renderPage(currentPage + 1); });

            var actionsWrap = document.createElement("div");
            actionsWrap.className = "sql-pagination-actions";
            actionsWrap.appendChild(btnPrev);
            actionsWrap.appendChild(btnNext);

            pagBar.appendChild(pageInfo);
            pagBar.appendChild(actionsWrap);
            card.appendChild(pagBar);

            renderPage(1);
          } else {
            activeValues.forEach(function (row) {
              var tr = document.createElement("tr");
              row.forEach(function (cell) {
                var td = document.createElement("td");
                td.textContent = formatSqlCellDisplay(cell);
                tr.appendChild(td);
              });
              tbody.appendChild(tr);
            });
          }

          resultsArea.appendChild(card);
        });
      }

      function formatSqlErrorWithLine(err, startLine) {
        var rawMsg = err && err.message ? String(err.message) : String(err);
        var lineNum = Number(startLine);
        if (lineNum > 0 && !/\\(l[ií]nea\\s+\\d+\\)/i.test(rawMsg)) {
          return rawMsg + " (línea " + Math.floor(lineNum) + ")";
        }
        return rawMsg;
      }

      function applyWorkerExecResponse(resp, labelContext) {
        if (resp && Array.isArray(resp.warnings)) {
          for (var wi = 0; wi < resp.warnings.length; wi++) {
            sendLog("warn", resp.warnings[wi]);
          }
        }
        if (resp && resp.ok) {
          var res = Array.isArray(resp.results) ? resp.results : [];
          lastResults = res;
          lastFullQuery = initialScript;
          isPaginatedQuery = false;
          canReplayInitialOnRespawn = true;
          renderResults(res, "Script inicial (" + labelContext + ")");
          statusEl.textContent = "Listo para consultas";
          statusEl.style.color = "var(--ok)";
          sendLog("log", "SQL ejecutado: " + (res.length > 0 ? res.length + " consulta(s) con datos" : "Sentencias DDL/DML exitosas"));
          return true;
        }
        lastResults = [];
        isPaginatedQuery = false;
        canReplayInitialOnRespawn = true;
        var initErrMsg = formatSqlErrorWithLine((resp && resp.error) || "Error SQLite", resp && resp.startLine);
        showErrorBanner("Error de SQLite: " + initErrMsg);
        statusEl.textContent = "Listo para consultas";
        statusEl.style.color = "var(--ok)";
        sendLog("error", "Error SQLite: " + initErrMsg);
        return false;
      }

      function runFullScriptMainThread(code) {
        if (!db) return;
        resultsArea.innerHTML = "";
        var stmts = splitSqlStatementsWithLinesClient(code);
        var currentStartLine = stmts.length > 0 ? stmts[0].startLine : 1;
        try {
          var res = [];
          for (var sIdx = 0; sIdx < stmts.length; sIdx++) {
            currentStartLine = stmts[sIdx].startLine || 1;
            var stmtSql = stmts[sIdx].sql;
            var cleanStmt = stripSqlCommentsSafe(stmtSql).trim().replace(/;+\\s*$/, "");
            if (/^WITH\\s+RECURSIVE\\b/i.test(cleanStmt) && isWithSelectStatementClient(cleanStmt) && !hasLimitClauseClient(cleanStmt, stripSqlCommentsSafe)) {
              stmtSql = cleanStmt + " LIMIT 5000;";
              sendLog("warn", "Se aplicó LIMIT 5000 automático a una consulta WITH RECURSIVE sin límite para evitar congelar la pestaña.");
            }
            var stmtRes = db.exec(stmtSql);
            if (Array.isArray(stmtRes) && stmtRes.length > 0) {
              for (var rIdx = 0; rIdx < stmtRes.length; rIdx++) {
                res.push(stmtRes[rIdx]);
              }
            }
          }
          lastResults = res;
          lastFullQuery = code;
          isPaginatedQuery = false;
          renderResults(res, "Script inicial (" + scriptTitle + ")");
          sendLog("log", "SQL ejecutado: " + (res.length > 0 ? res.length + " consulta(s) con datos" : "Sentencias DDL/DML exitosas"));
        } catch (e) {
          lastResults = [];
          isPaginatedQuery = false;
          var initErrMsg = formatSqlErrorWithLine(e, currentStartLine);
          showErrorBanner("Error de SQLite: " + initErrMsg);
          sendLog("error", "Error SQLite: " + initErrMsg);
        }
      }

      function initDatabase() {
        if (isDisposed) return;
        if (!useWorkerMode) {
          initMainThreadDatabase(1);
          return;
        }
        if (!spawnSqlWorker()) {
          initMainThreadDatabase(1);
          return;
        }
        var myOpSeq = ++opSeq;
        setBusy(true);
        statusEl.textContent = "Cargando WebAssembly...";
        statusEl.style.color = "var(--warn)";
        ensureWorkerInitialized(false, myOpSeq).then(function () {
          if (isDisposed || myOpSeq !== opSeq) return;
          statusEl.textContent = "Ejecutando script inicial...";
          statusEl.style.color = "var(--warn)";
          return sendWorkerRequest(
            { type: "exec", sql: initialScript, applyRecursiveLimit: true },
            { withTimeout: true }
          );
        }).then(function (resp) {
          if (isDisposed || myOpSeq !== opSeq || !resp) return;
          setBusy(false);
          resultsArea.innerHTML = "";
          applyWorkerExecResponse(resp, scriptTitle);
        }).catch(function (err) {
          if (isDisposed || myOpSeq !== opSeq) return;
          if (err && err.isCancelled) return;
          if (err && err.isFallback) {
            useWorkerMode = false;
            initMainThreadDatabase(1);
            return;
          }
          if (typeof window.initSqlJs === "function") {
            useWorkerMode = false;
            terminateWorker("Fallback a hilo principal.");
            initMainThreadDatabase(1);
            return;
          }
          setBusy(false);
          var msg = err && err.message ? err.message : String(err);
          statusEl.textContent = "Error al iniciar SQLite: " + msg;
          statusEl.style.color = "var(--err)";
          sendLog("error", "Error SQLite: " + msg);
        });
      }

      var safeCsvCell = ${escapeCsvField.toString()};
      var stripSqlCommentsSafe = ${stripSqlCommentsSafe.toString()};
      var hasMultipleStatementsClient = ${hasMultipleSqlStatements.toString()};
      var hasLimitClauseClient = ${hasLimitClause.toString()};
      var isWithSelectStatementClient = ${isWithSelectStatement.toString()};
      var splitSqlStatementsWithLinesClient = ${splitSqlStatementsWithLines.toString()};
      var sqlWorkerEntryClient = ${sqlWorkerEntry.toString()};

      function runCustomQueryMainThread(rawQueryInput, query, customStmts, clean, isSelect, hasLimit) {
        if (!db) return;
        if (isSelect && !hasLimit) {
          lastFullQuery = clean;
          isPaginatedQuery = true;
          var PAGE_SIZE = 50;
          var totalRows = null;
          var paginatedStartLine = customStmts.length > 0 ? customStmts[0].startLine : 1;
          var isRecursiveCte = /^WITH\\s+RECURSIVE\\b/i.test(clean);
          if (!isRecursiveCte) {
            try {
              var countSql = "SELECT COUNT(*) AS total_rows FROM (" + clean + ");";
              var countRes = db.exec(countSql);
              if (countRes && countRes[0] && countRes[0].values && countRes[0].values[0]) {
                totalRows = countRes[0].values[0][0];
              }
            } catch (_) {
              totalRows = null;
            }
          }

          var totalPages = totalRows !== null ? Math.max(1, Math.ceil(totalRows / PAGE_SIZE)) : 1;

          function executePageMain(page) {
            resultsArea.innerHTML = "";
            var offset = (page - 1) * PAGE_SIZE;
            var paginatedSql = clean + " LIMIT " + PAGE_SIZE + " OFFSET " + offset + ";";
            try {
              var res = db.exec(paginatedSql);
              lastResults = res || [];
              renderResults(res, query, {
                isRealPagination: true,
                currentPage: page,
                pageSize: PAGE_SIZE,
                totalRows: totalRows,
                totalPages: totalPages,
                onPageChange: executePageMain
              });
              sendLog("log", "Consulta SQL paginada (pág " + page + "): " + paginatedSql);
              return true;
            } catch (e) {
              lastResults = [];
              var pageErrMsg = formatSqlErrorWithLine(e, paginatedStartLine);
              showErrorBanner("Error en consulta paginada: " + pageErrMsg);
              sendLog("error", "Error SQL: " + pageErrMsg);
              return false;
            }
          }

          if (executePageMain(1)) {
            recordRecentQuery(query);
            queryInput.value = "";
          }
          return;
        }

        resultsArea.innerHTML = "";
        var customErrLine = customStmts.length > 0 ? customStmts[0].startLine : 1;
        try {
          var res = [];
          var execList = customStmts.length > 0 ? customStmts : [{ sql: query, startLine: 1 }];
          for (var cIdx = 0; cIdx < execList.length; cIdx++) {
            customErrLine = execList[cIdx].startLine || 1;
            var cRes = db.exec(execList[cIdx].sql);
            if (Array.isArray(cRes) && cRes.length > 0) {
              for (var crIdx = 0; crIdx < cRes.length; crIdx++) {
                res.push(cRes[crIdx]);
              }
            }
          }
          lastResults = res || [];
          lastFullQuery = query;
          isPaginatedQuery = false;
          renderResults(res, query);
          sendLog("log", "Consulta SQL: " + query + " (" + (res && res[0] ? res[0].values.length : 0) + " filas)");
          recordRecentQuery(query);
          queryInput.value = "";
        } catch (e) {
          lastResults = [];
          isPaginatedQuery = false;
          var queryErrMsg = formatSqlErrorWithLine(e, customErrLine);
          showErrorBanner("Error en consulta: " + queryErrMsg);
          sendLog("error", "Error SQL: " + queryErrMsg);
        }
      }

      function runCustomQuery() {
        var rawQueryInput = String(queryInput.value || "");
        var query = rawQueryInput.trim();
        if (!query || isDisposed || isBusy) return;

        var customStmts = splitSqlStatementsWithLinesClient(rawQueryInput);
        var clean = stripSqlCommentsSafe(query).trim().replace(/;+\\s*$/, "");
        var isSingle = !hasMultipleStatementsClient(query);
        var isSelect = isSingle && (/^SELECT\\b/i.test(clean) || (/^WITH\\b/i.test(clean) && isWithSelectStatementClient(clean)));
        var hasLimit = hasLimitClauseClient(clean, stripSqlCommentsSafe);

        if (!useWorkerMode) {
          runCustomQueryMainThread(rawQueryInput, query, customStmts, clean, isSelect, hasLimit);
          return;
        }

        if (isSelect && !hasLimit) {
          lastFullQuery = clean;
          isPaginatedQuery = true;
          var PAGE_SIZE = 50;
          var cachedTotalRows = undefined;
          var recordedHistory = false;
          var paginatedStartLine = customStmts.length > 0 ? customStmts[0].startLine : 1;

          function executePageWorker(page) {
            if (isDisposed || isBusy) return;
            var myOpSeq = ++opSeq;
            setBusy(true);
            statusEl.textContent = "Ejecutando consulta...";
            statusEl.style.color = "var(--warn)";
            resultsArea.innerHTML = "";
            var reqOpts = {
              withTimeout: true,
              onFallback: function () {
                initMainThreadDatabase(1, function () {
                  runCustomQueryMainThread(rawQueryInput, query, customStmts, clean, isSelect, hasLimit);
                });
              }
            };
            var pageReqPayload = {
              type: "queryPage",
              query: clean,
              page: page,
              pageSize: PAGE_SIZE,
              computeCount: cachedTotalRows === undefined,
              totalRows: cachedTotalRows,
              startLine: paginatedStartLine
            };
            var pagePromise = (activeWorker && workerReady)
              ? sendWorkerRequest(pageReqPayload, reqOpts)
              : ensureWorkerInitialized(true, myOpSeq).then(function () {
                  if (isDisposed || myOpSeq !== opSeq) return null;
                  return sendWorkerRequest(pageReqPayload, reqOpts);
                });
            pagePromise.then(function (resp) {
              if (isDisposed || myOpSeq !== opSeq || !resp) return;
              setBusy(false);
              if (resp.ok) {
                if (cachedTotalRows === undefined) {
                  cachedTotalRows = resp.totalRows;
                }
                var totalPages = cachedTotalRows !== null && cachedTotalRows !== undefined
                  ? Math.max(1, Math.ceil(cachedTotalRows / PAGE_SIZE))
                  : 1;
                var pageRes = resp.results || [];
                lastResults = pageRes;
                renderResults(pageRes, query, {
                  isRealPagination: true,
                  currentPage: resp.page,
                  pageSize: PAGE_SIZE,
                  totalRows: cachedTotalRows,
                  totalPages: totalPages,
                  onPageChange: executePageWorker
                });
                statusEl.textContent = "Listo para consultas";
                statusEl.style.color = "var(--ok)";
                sendLog("log", "Consulta SQL paginada (pág " + resp.page + "): " + resp.paginatedSql);
                if (!recordedHistory && resp.page === 1) {
                  recordedHistory = true;
                  recordRecentQuery(query);
                  queryInput.value = "";
                }
              } else {
                lastResults = [];
                statusEl.textContent = "Listo para consultas";
                statusEl.style.color = "var(--ok)";
                var pageErrMsg = formatSqlErrorWithLine(resp.error || "Error SQLite", resp.startLine || paginatedStartLine);
                showErrorBanner("Error en consulta paginada: " + pageErrMsg);
                sendLog("error", "Error SQL: " + pageErrMsg);
              }
            }).catch(function (err) {
              if (isDisposed || myOpSeq !== opSeq) return;
              if (err && err.isCancelled) return;
              setBusy(false);
              if (err && err.isFallback) {
                useWorkerMode = false;
                initMainThreadDatabase(1, function () {
                  runCustomQueryMainThread(rawQueryInput, query, customStmts, clean, isSelect, hasLimit);
                });
                return;
              }
              var msg = formatSqlErrorWithLine(err, paginatedStartLine);
              statusEl.textContent = "Listo para consultas";
              statusEl.style.color = "var(--ok)";
              showErrorBanner("Error en consulta paginada: " + msg);
              sendLog("error", "Error SQL: " + msg);
            });
          }

          executePageWorker(1);
          return;
        }

        var myExecOpSeq = ++opSeq;
        setBusy(true);
        statusEl.textContent = "Ejecutando consulta...";
        statusEl.style.color = "var(--warn)";
        resultsArea.innerHTML = "";
        var customErrLine = customStmts.length > 0 ? customStmts[0].startLine : 1;
        var execReqPayload = { type: "exec", sql: rawQueryInput, applyRecursiveLimit: true };
        var execReqOpts = {
          withTimeout: true,
          onFallback: function () {
            initMainThreadDatabase(1, function () {
              runCustomQueryMainThread(rawQueryInput, query, customStmts, clean, isSelect, hasLimit);
            });
          }
        };
        var execPromise = (activeWorker && workerReady)
          ? sendWorkerRequest(execReqPayload, execReqOpts)
          : ensureWorkerInitialized(true, myExecOpSeq).then(function () {
              if (isDisposed || myExecOpSeq !== opSeq) return null;
              return sendWorkerRequest(execReqPayload, execReqOpts);
            });

        execPromise.then(function (resp) {
          if (isDisposed || myExecOpSeq !== opSeq || !resp) return;
          setBusy(false);
          if (Array.isArray(resp.warnings)) {
            for (var wi = 0; wi < resp.warnings.length; wi++) {
              sendLog("warn", resp.warnings[wi]);
            }
          }
          if (resp.ok) {
            var res = resp.results || [];
            lastResults = res;
            lastFullQuery = query;
            isPaginatedQuery = false;
            renderResults(res, query);
            statusEl.textContent = "Listo para consultas";
            statusEl.style.color = "var(--ok)";
            sendLog("log", "Consulta SQL: " + query + " (" + (res && res[0] ? res[0].values.length : 0) + " filas)");
            recordRecentQuery(query);
            queryInput.value = "";
          } else {
            lastResults = [];
            isPaginatedQuery = false;
            statusEl.textContent = "Listo para consultas";
            statusEl.style.color = "var(--ok)";
            var queryErrMsg = formatSqlErrorWithLine(resp.error || "Error SQLite", resp.startLine || customErrLine);
            showErrorBanner("Error en consulta: " + queryErrMsg);
            sendLog("error", "Error SQL: " + queryErrMsg);
          }
        }).catch(function (err) {
          if (isDisposed || myExecOpSeq !== opSeq) return;
          if (err && err.isCancelled) return;
          setBusy(false);
          if (err && err.isFallback) {
            useWorkerMode = false;
            initMainThreadDatabase(1, function () {
              runCustomQueryMainThread(rawQueryInput, query, customStmts, clean, isSelect, hasLimit);
            });
            return;
          }
          var msg = formatSqlErrorWithLine(err, customErrLine);
          statusEl.textContent = "Listo para consultas";
          statusEl.style.color = "var(--ok)";
          showErrorBanner("Error en consulta: " + msg);
          sendLog("error", "Error SQL: " + msg);
        });
      }

      function stopSqlExecution() {
        if (isDisposed || !isBusy) return;
        mainThreadGen += 1;
        opSeq += 1;
        clearExecTimeout();
        clearRetryTimer();
        terminateWorker("Ejecución SQL detenida por el usuario.");
        setBusy(false);
        if (statusEl) {
          statusEl.textContent = "Ejecución SQL detenida por el usuario.";
          statusEl.style.color = "var(--err)";
        }
        sendLog("warn", "Ejecución SQL detenida por el usuario.");
        if (resultsArea && resultsArea.children.length === 0) {
          showErrorBanner("Ejecución SQL detenida por el usuario.");
        }
      }

      function downloadBlob(filename, text, mime) {
        if (typeof parent !== "undefined" && parent && parent !== window && typeof parent.postMessage === "function") {
          postToParent({
            source: "studio-ide-preview",
            action: "download",
            filename: filename,
            content: text,
            mime: mime
          });
          return;
        }
        var blob = new Blob([text], { type: mime });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        safeSetTimeout(function () {
          try { URL.revokeObjectURL(url); } catch (_) {}
        }, 30000);
      }

      if (btnStop) {
        btnStop.addEventListener("click", stopSqlExecution);
      }

      btnRun.addEventListener("click", runCustomQuery);
      queryInput.addEventListener("keydown", function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          runCustomQuery();
        }
      });

      btnReset.addEventListener("click", function () {
        if (isDisposed) return;
        if (!useWorkerMode) {
          var Engine = sqlEngine || window.SQL;
          if (Engine && Engine.Database) {
            if (db && typeof db.close === "function") {
              try { db.close(); } catch (_) {}
            }
            db = new Engine.Database();
            try {
              db.run("PRAGMA max_page_count = 16384;");
            } catch (_) {}
            runFullScriptMainThread(initialScript);
          }
          return;
        }

        if (isBusy) {
          terminateWorker("Reiniciando base de datos SQLite...");
        }
        var myResetOpSeq = ++opSeq;
        setBusy(true);
        resultsArea.innerHTML = "";
        statusEl.textContent = "Reiniciando base de datos...";
        statusEl.style.color = "var(--warn)";

        var resetPromise = activeWorker && workerReady
          ? sendWorkerRequest(
              { type: "reset", sql: initialScript, cdnBase: SQL_CDN_BASE, applyRecursiveLimit: true },
              { withTimeout: true }
            )
          : ensureWorkerInitialized(false, myResetOpSeq).then(function () {
              if (isDisposed || myResetOpSeq !== opSeq) return null;
              return sendWorkerRequest(
                { type: "exec", sql: initialScript, applyRecursiveLimit: true },
                { withTimeout: true }
              );
            });

        resetPromise.then(function (resp) {
          if (isDisposed || myResetOpSeq !== opSeq || !resp) return;
          setBusy(false);
          resultsArea.innerHTML = "";
          applyWorkerExecResponse(resp, scriptTitle);
        }).catch(function (err) {
          if (isDisposed || myResetOpSeq !== opSeq) return;
          if (err && err.isCancelled) return;
          setBusy(false);
          if (err && err.isFallback) {
            useWorkerMode = false;
            initMainThreadDatabase(1);
            return;
          }
          var msg = err && err.message ? err.message : String(err);
          statusEl.textContent = "Error al reiniciar SQLite: " + msg;
          statusEl.style.color = "var(--err)";
          showErrorBanner("Error al reiniciar SQLite: " + msg);
          sendLog("error", "Error SQLite: " + msg);
        });
      });

      var EXPORT_MAX_ROWS = 10000;
      function applyExportRowCap(rawResults) {
        var truncated = false;
        var capped = (rawResults || []).map(function (r) {
          if (r && Array.isArray(r.values) && r.values.length > EXPORT_MAX_ROWS) {
            truncated = true;
            return { columns: r.columns, values: r.values.slice(0, EXPORT_MAX_ROWS) };
          }
          return r;
        });
        if (truncated) {
          sendLog("warn", "Exportación limitada a " + EXPORT_MAX_ROWS + " filas para proteger la memoria del navegador.");
        }
        return { results: capped, truncated: truncated };
      }

      function getExportDataset() {
        if (isPaginatedQuery && lastFullQuery && db) {
          try {
            var baseQuery = stripSqlCommentsSafe(lastFullQuery).trim().replace(/;+\\s*$/, "");
            var boundedSql = baseQuery + " LIMIT " + (EXPORT_MAX_ROWS + 1) + ";";
            var fullRes = db.exec(boundedSql);
            if (fullRes && fullRes.length > 0) {
              var bounded = applyExportRowCap(fullRes);
              return { results: bounded.results, isFull: !bounded.truncated, truncated: bounded.truncated };
            }
          } catch (_) {}
        }
        var cappedLast = applyExportRowCap(lastResults);
        return {
          results: cappedLast.results,
          isFull: !isPaginatedQuery && !cappedLast.truncated,
          truncated: cappedLast.truncated
        };
      }

      function requestExportDataset(onReady) {
        if (isDisposed || isBusy) return;
        if (!useWorkerMode) {
          onReady(getExportDataset());
          return;
        }
        if (!isPaginatedQuery && (!activeWorker || !workerReady)) {
          onReady(applyExportRowCap(lastResults));
          return;
        }
        var baseQuery = isPaginatedQuery && lastFullQuery
          ? stripSqlCommentsSafe(lastFullQuery).trim().replace(/;+\\s*$/, "")
          : "";
        var myExportOpSeq = ++opSeq;
        setBusy(true);
        statusEl.textContent = "Exportando resultados...";
        statusEl.style.color = "var(--warn)";
        var exportReqPayload = {
          type: "exportAll",
          query: baseQuery,
          isPaginated: Boolean(isPaginatedQuery && baseQuery),
          maxRows: EXPORT_MAX_ROWS
        };
        var exportPromise = (activeWorker && workerReady)
          ? sendWorkerRequest(exportReqPayload, { withTimeout: true })
          : ensureWorkerInitialized(true, myExportOpSeq).then(function () {
              if (isDisposed || myExportOpSeq !== opSeq) return null;
              return sendWorkerRequest(exportReqPayload, { withTimeout: true });
            });
        exportPromise.then(function (resp) {
          if (isDisposed || myExportOpSeq !== opSeq || !resp) return;
          setBusy(false);
          statusEl.textContent = "Listo para consultas";
          statusEl.style.color = "var(--ok)";
          if (resp.truncated) {
            sendLog("warn", "Exportación limitada a " + EXPORT_MAX_ROWS + " filas para proteger la memoria del navegador.");
          }
          onReady({
            results: resp.results || [],
            isFull: Boolean(resp.isFull),
            truncated: Boolean(resp.truncated)
          });
        }).catch(function (err) {
          if (isDisposed || myExportOpSeq !== opSeq) return;
          if (err && err.isCancelled) return;
          setBusy(false);
          statusEl.textContent = "Listo para consultas";
          statusEl.style.color = "var(--ok)";
          onReady({ results: applyExportRowCap(lastResults).results, isFull: false, truncated: false });
        });
      }

      function performCsvExport(dataset) {
        var exportRes = dataset.results;
        if (!exportRes || exportRes.length === 0) {
          sendLog("warn", "No hay resultados de consultas SELECT para exportar.");
          return;
        }
        var lines = [];
        var totalRows = 0;
        exportRes.forEach(function (res) {
          lines.push(res.columns.map(safeCsvCell).join(","));
          res.values.forEach(function (row) {
            totalRows++;
            lines.push(row.map(safeCsvCell).join(","));
          });
        });
        var filename = dataset.isFull ? "resultados_sql_completos.csv" : "resultados_sql.csv";
        downloadBlob(filename, lines.join("\\r\\n"), "text/csv;charset=utf-8");
        sendLog("log", "Exportado CSV " + (dataset.isFull ? "completo (" : "(") + totalRows + " filas): " + filename);
      }

      function performJsonExport(dataset) {
        var exportRes = dataset.results;
        if (!exportRes || exportRes.length === 0) {
          sendLog("warn", "No hay resultados de consultas SELECT para exportar.");
          return;
        }
        var out = [];
        exportRes.forEach(function (res) {
          res.values.forEach(function (row) {
            var obj = {};
            res.columns.forEach(function (col, i) {
              Object.defineProperty(obj, col, {
                value: formatSqlCellJson(row[i]),
                enumerable: true,
                writable: true,
                configurable: true
              });
            });
            out.push(obj);
          });
        });
        var filename = dataset.isFull ? "resultados_sql_completos.json" : "resultados_sql.json";
        downloadBlob(filename, JSON.stringify(out, null, 2), "application/json;charset=utf-8");
        sendLog("log", "Exportado JSON " + (dataset.isFull ? "completo (" : "(") + out.length + " filas): " + filename);
      }

      btnCsv.addEventListener("click", function () {
        requestExportDataset(performCsvExport);
      });

      btnJson.addEventListener("click", function () {
        requestExportDataset(performJsonExport);
      });

      window.addEventListener("message", function (ev) {
        var d = ev.data;
        if (!d || d.source !== "studio-ide-repl") return;
        if (ev.source !== window.parent) return;
        if (bridgeNonce && d.nonce !== bridgeNonce) return;
        if (d.action === "dispose") {
          disposeDb();
        }
      });

      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", function () {
          if (document.hidden) {
            suspendWorkerOnHide();
          }
        });
      }

      window.addEventListener("pagehide", disposeDb);

      renderRecentQueries();
      initDatabase();
    })();
  </script>
</body>
</html>`
  ].map((chunk) => chunk.replace(/\n[ \t]+/g, "\n"));
  return cachedSqlPreviewParts;
}

/**
 * Construye el documento HTML completo del visor SQL interactivo para el iframe.
 * @param {{ path: string, shortName: string, content: string } | string} sqlFile
 * @param {{ bridgeNonce?: string, recentQueries?: string[] } | string} [options]
 * @returns {string}
 */
export function buildSqlRunnerPreview(sqlFile, options = {}) {
  const isLegacyStringCall = typeof sqlFile === "string";
  const rawTitle = isLegacyStringCall
    ? String(typeof options === "string" ? options : "consulta.sql")
    : String(sqlFile?.shortName || "consulta.sql");
  const rawSql = isLegacyStringCall ? sqlFile : (sqlFile?.content || "");
  const opts = options && typeof options === "object" && !Array.isArray(options) ? options : {};
  const bridgeNonce = typeof opts.bridgeNonce === "string" ? opts.bridgeNonce : "";
  const sanitizedHistory = [];
  if (Array.isArray(opts.recentQueries)) {
    for (const item of opts.recentQueries) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (!trimmed || trimmed.length > SQL_HISTORY_MAX_CHARS) continue;
      if (sanitizedHistory.length === 0 || sanitizedHistory[sanitizedHistory.length - 1] !== trimmed) {
        sanitizedHistory.push(trimmed);
      }
      if (sanitizedHistory.length >= SQL_HISTORY_MAX) break;
    }
  }
  const safeTitle = escapeHtml(rawTitle);
  const safeTitleJson = escapeJsonForInlineScript(rawTitle);
  const safeContent = escapeJsonForInlineScript(rawSql);
  const safeNonce = escapeJsonForInlineScript(bridgeNonce);
  const safeRecentQueries = escapeJsonForInlineScript(sanitizedHistory);
  const parts = getSqlPreviewParts();

  return (
    parts[0] +
    safeTitle +
    parts[1] +
    safeTitle +
    parts[2] +
    safeContent +
    parts[3] +
    safeNonce +
    parts[4] +
    safeRecentQueries +
    parts[5] +
    safeTitleJson +
    parts[6]
  );
}
