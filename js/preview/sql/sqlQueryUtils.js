/**
 * Utilidades puras de análisis, paginación, formateo CSV/JSON e historial para consultas SQLite.
 */

import {
  buildProjectHistoryStorageKey,
  loadBoundedStorageHistory,
  saveBoundedStorageHistoryEntry
} from "../previewUtils.js";

export const SQL_HISTORY_MAX = 10;
export const SQL_HISTORY_MAX_CHARS = 4000;

/**
 * Escapa un campo individual para CSV neutralizando inyección de fórmulas y resumiendo BLOBs grandes.
 * @param {any} val
 * @returns {string}
 */
export function escapeCsvField(val) {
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

/**
 * Elimina comentarios SQL (-- y /* * /) respetando literales entre comillas simples, dobles, backticks o [corchetes].
 * @param {string} sql
 * @returns {string}
 */
export function stripSqlCommentsSafe(sql) {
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

/**
 * Detecta si un bloque SQL contiene más de una sentencia separada por `;`.
 * @param {string} sql
 * @returns {boolean}
 */
export function hasMultipleSqlStatements(sql) {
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
 * Serializa una celda SQLite para exportación JSON segura (resumiendo BLOBs y cadenas enormes).
 * @param {any} cell
 * @returns {any}
 */
export function serializeSqlCellForJson(cell) {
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

/**
 * Determina si una sentencia con cláusula `WITH` culmina en `SELECT` o `VALUES`.
 * @param {string} strippedSql
 * @returns {boolean}
 */
export function isWithSelectStatement(strippedSql) {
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

/**
 * Devuelve la clave de almacenamiento local del historial de consultas SQL del proyecto.
 * @param {string} projectId
 * @returns {string}
 */
export function getSqlHistoryKey(projectId) {
  return buildProjectHistoryStorageKey("ide.preview.sqlHistory", projectId);
}

/**
 * Carga el historial de consultas SQL recientes del proyecto.
 * @param {string} projectId
 * @param {Storage | null} [storage]
 * @returns {string[]}
 */
export function loadSqlQueryHistory(projectId, storage = (typeof localStorage !== "undefined" ? localStorage : null)) {
  return loadBoundedStorageHistory(
    getSqlHistoryKey(projectId),
    storage,
    SQL_HISTORY_MAX,
    SQL_HISTORY_MAX_CHARS
  );
}

/**
 * Guarda una consulta SQL en el historial reciente acotado del proyecto.
 * @param {string} projectId
 * @param {string} rawQuery
 * @param {Storage | null} [storage]
 * @returns {string[]}
 */
export function saveSqlQueryHistoryEntry(projectId, rawQuery, storage = (typeof localStorage !== "undefined" ? localStorage : null)) {
  return saveBoundedStorageHistoryEntry(
    getSqlHistoryKey(projectId),
    rawQuery,
    storage,
    SQL_HISTORY_MAX,
    SQL_HISTORY_MAX_CHARS
  );
}
