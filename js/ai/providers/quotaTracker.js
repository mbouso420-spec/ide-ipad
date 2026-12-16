import {
  LOCAL_USAGE_PREFIX,
  RATE_LIMIT_PREFIX,
  getKeyStorageMode,
  getProviderQuotaCadence,
  getStorageArea,
  isKnownProviderId,
  notifyQuotaUpdated,
  removeStorageKeyAcrossAreas
} from "./credentialsStore.js";

const MAX_TRACKED_RESET_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
const QUOTA_RESET_NOTICE_TTL_MS = 5 * 60 * 1000;
const QUOTA_WARNING_THRESHOLD_PCT = 20;
const MAX_RATE_LIMIT_HEADER_LEN = 128;
const MAX_QUOTA_COUNT = 1_000_000_000_000;
const MAX_OPENROUTER_USD = 1_000_000;
const MAX_OPENROUTER_RESET_LEN = 64;
const UTC_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const PACIFIC_TIMEZONE = "America/Los_Angeles";
const ROLLING_24H_MS = 24 * 3_600_000;

export function getUtcDayKey(nowMs) {
  try {
    return new Date(nowMs).toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

function getQuotaStorageArea() {
  return getStorageArea(getKeyStorageMode() === "session" ? "sessionStorage" : "localStorage");
}

/**
 * Parsea encabezados de tiempo de restablecimiento de cuota (`x-ratelimit-reset-*` estilo Groq/OpenAI
 * como "14h23m12s", "2m59.56s", "7.66s", "500ms", "250µs", segundos numéricos `retry-after`, o fecha HTTP/ISO)
 * devolviendo milisegundos restantes (> 0) o 0 si no es válido.
 * @param {string | number | null | undefined} rawValue
 * @param {number} [nowMs=Date.now()]
 * @returns {number}
 */
export function parseRateLimitResetDurationMs(rawValue, nowMs = Date.now()) {
  if (rawValue == null) return 0;
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const raw = String(rawValue).trim();
  if (!raw || raw.length > MAX_RATE_LIMIT_HEADER_LEN) return 0;

  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return 0;
    // Epoch en segundos (Unix timestamp futuro > 1e9) vs duración en segundos
    if (num > 1_000_000_000) {
      const targetMs = num > 1_000_000_000_000 ? num : num * 1000;
      const diff = targetMs - safeNow;
      return diff > 0 ? Math.min(Math.round(diff), MAX_TRACKED_RESET_WINDOW_MS) : 0;
    }
    return Math.min(Math.round(num * 1000), MAX_TRACKED_RESET_WINDOW_MS);
  }

  let totalMs = 0;
  let matchedDuration = false;
  const tokenRe = /(\d+(?:\.\d+)?)(ms|us|µs|μs|ns|d|h|m|s)/gi;
  let m;
  let consumed = "";
  while ((m = tokenRe.exec(raw)) !== null) {
    matchedDuration = true;
    consumed += m[0];
    const val = Number(m[1]);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(val) || val < 0) continue;
    if (unit === "ns") totalMs += val / 1_000_000;
    else if (unit === "us" || unit === "µs" || unit === "μs") totalMs += val / 1000;
    else if (unit === "ms") totalMs += val;
    else if (unit === "s") totalMs += val * 1000;
    else if (unit === "m") totalMs += val * 60_000;
    else if (unit === "h") totalMs += val * 3_600_000;
    else if (unit === "d") totalMs += val * 86_400_000;
  }
  if (matchedDuration && consumed.length === raw.replace(/\s+/g, "").length) {
    return totalMs > 0 ? Math.min(Math.max(1, Math.round(totalMs)), MAX_TRACKED_RESET_WINDOW_MS) : 0;
  }

  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    const diff = parsedDate - safeNow;
    return diff > 0 ? Math.min(Math.round(diff), MAX_TRACKED_RESET_WINDOW_MS) : 0;
  }
  return 0;
}

function readHeaderSafe(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === "function") {
    return headers.get(name);
  }
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

function parseNonNegInt(val) {
  if (val == null || typeof val === "object" || String(val).trim() === "") return null;
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 && n <= MAX_QUOTA_COUNT ? Math.floor(n) : null;
}

function isPlainRecordObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sanitizeStoredCount(val) {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > MAX_QUOTA_COUNT) {
    return null;
  }
  return Math.floor(val);
}

function sanitizeStoredTimestamp(val, maxTs) {
  if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
    return null;
  }
  const floored = Math.floor(val);
  const clamped = Math.min(floored, maxTs);
  return Number.isFinite(clamped) && clamped > 0 ? clamped : null;
}

function sanitizeStoredUsd(val) {
  if (typeof val !== "number" || !Number.isFinite(val) || val < 0 || val > MAX_OPENROUTER_USD) {
    return null;
  }
  return val;
}

function sanitizeQuotaRecord(raw, nowMs = Date.now()) {
  if (!isPlainRecordObject(raw)) return null;
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const maxResetTs = safeNow + MAX_TRACKED_RESET_WINDOW_MS;
  const maxNoticeTs = safeNow + QUOTA_RESET_NOTICE_TTL_MS;
  const maxPastTs = safeNow + 60_000;

  const clean = {};
  let hasAny = false;

  const assignCount = (key) => {
    if (!Object.hasOwn(raw, key)) return;
    const v = sanitizeStoredCount(raw[key]);
    if (v !== null) {
      clean[key] = v;
      hasAny = true;
    }
  };

  const assignTs = (key, maxTs) => {
    if (!Object.hasOwn(raw, key)) return;
    const v = sanitizeStoredTimestamp(raw[key], maxTs);
    if (v !== null) {
      clean[key] = v;
      hasAny = true;
    }
  };

  assignCount("limitRequests");
  assignCount("remainingRequests");
  assignCount("limitTokens");
  assignCount("remainingTokens");

  assignTs("retryAfterAt", maxResetTs);
  assignTs("resetTokensAt", maxResetTs);
  assignTs("resetRequestsAt", maxResetTs);
  assignTs("lastResetAt", maxPastTs);
  assignTs("lastResetNoticeUntil", maxNoticeTs);
  assignTs("updatedAt", maxPastTs);

  if (Object.hasOwn(raw, "openRouterUsage") && isPlainRecordObject(raw.openRouterUsage)) {
    const src = raw.openRouterUsage;
    const limit = Object.hasOwn(src, "limit") ? sanitizeStoredUsd(src.limit) : null;
    const limitRemaining = Object.hasOwn(src, "limitRemaining") ? sanitizeStoredUsd(src.limitRemaining) : null;
    const usageDaily = Object.hasOwn(src, "usageDaily") ? sanitizeStoredUsd(src.usageDaily) : null;
    const limitReset =
      Object.hasOwn(src, "limitReset") && typeof src.limitReset === "string"
        ? src.limitReset.trim().slice(0, MAX_OPENROUTER_RESET_LEN) || null
        : null;
    const usageDayUtc =
      Object.hasOwn(src, "usageDayUtc") && typeof src.usageDayUtc === "string" && UTC_DAY_RE.test(src.usageDayUtc)
        ? src.usageDayUtc
        : null;
    if (limit !== null || limitRemaining !== null || usageDaily !== null) {
      clean.openRouterUsage = { limit, limitRemaining, usageDaily, limitReset, usageDayUtc };
      hasAny = true;
    }
  }

  return hasAny ? clean : null;
}

function readProviderScopedRecord(prefix, providerId, sanitizer, nowMs = Date.now()) {
  if (!isKnownProviderId(providerId)) return null;
  try {
    const raw = getQuotaStorageArea()?.getItem(`${prefix}${providerId}`);
    if (!raw) return null;
    return sanitizer(JSON.parse(raw), nowMs);
  } catch {
    return null;
  }
}

function writeProviderScopedRecord(prefix, providerId, record) {
  if (!isKnownProviderId(providerId)) return;
  const key = `${prefix}${providerId}`;
  try {
    if (!record) {
      removeStorageKeyAcrossAreas(key);
      return;
    }
    const target = getQuotaStorageArea();
    if (!target) return;
    target.setItem(key, JSON.stringify(record));
    if (getKeyStorageMode() === "session") {
      getStorageArea("localStorage")?.removeItem(key);
    }
  } catch {
    // Entorno restringido
  }
}

function readRawQuotaRecord(providerId, nowMs = Date.now()) {
  return readProviderScopedRecord(RATE_LIMIT_PREFIX, providerId, sanitizeQuotaRecord, nowMs);
}

function writeRawQuotaRecord(providerId, record) {
  writeProviderScopedRecord(RATE_LIMIT_PREFIX, providerId, record);
}

function extractRetryDelayMsFromError(extraOptions, nowMs) {
  if (!extraOptions || typeof extraOptions !== "object") return 0;
  const body = extraOptions.errorBody;
  if (body && typeof body === "object") {
    const details = body?.error?.details;
    if (Array.isArray(details)) {
      for (const item of details) {
        if (item && typeof item === "object" && item.retryDelay != null) {
          const ms = parseRateLimitResetDurationMs(item.retryDelay, nowMs);
          if (ms > 0) return ms;
        }
      }
    }
    const metaReset =
      body?.error?.metadata?.headers?.["X-RateLimit-Reset"] ??
      body?.error?.metadata?.headers?.["x-ratelimit-reset"];
    if (metaReset != null) {
      const ms = parseRateLimitResetDurationMs(metaReset, nowMs);
      if (ms > 0) return ms;
    }
  }
  const msg = String(extraOptions.errorMessage || body?.error?.message || body?.message || "");
  if (msg) {
    const match = msg.match(/retry\s+(?:in|after)\s+(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hours?)/i);
    if (match) {
      const unitRaw = match[2].toLowerCase();
      const unit = unitRaw.startsWith("ms") || unitRaw.startsWith("milli")
        ? "ms"
        : unitRaw.startsWith("h")
          ? "h"
          : unitRaw.startsWith("m")
            ? "m"
            : "s";
      const ms = parseRateLimitResetDurationMs(`${match[1]}${unit}`, nowMs);
      if (ms > 0) return ms;
    }
  }
  return 0;
}

/**
 * Registra cabeceras reales de rate-limit (`x-ratelimit-*`, `retry-after`), variantes de Mistral,
 * `retryDelay` en JSON de Gemini o datos de OpenRouter `/key` para mostrar consumo real
 * y fecha exacta de restablecimiento automático en Configuración → Modelos.
 */
export function recordProviderRateLimitFromResponse(
  providerId,
  res,
  openRouterKeyData = null,
  nowMs = Date.now(),
  extraOptions = null
) {
  if (!isKnownProviderId(providerId) || !res) return null;
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();

  const headers = res.headers;
  const limitReq =
    parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-requests")) ??
    parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-req-minute"));
  const remReq =
    parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-requests")) ??
    parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-req-minute"));
  const resetReqMs = parseRateLimitResetDurationMs(
    readHeaderSafe(headers, "x-ratelimit-reset-requests") ??
      readHeaderSafe(headers, "x-ratelimit-reset-req-minute") ??
      readHeaderSafe(headers, "x-ratelimit-reset"),
    safeNow
  );

  const stdLimitTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-tokens"));
  const stdRemTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-tokens"));
  const minLimitTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-tokens-minute"));
  const minRemTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-tokens-minute"));
  const monLimitTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-limit-tokens-month"));
  const monRemTok = parseNonNegInt(readHeaderSafe(headers, "x-ratelimit-remaining-tokens-month"));

  let limitTok = stdLimitTok;
  let remTok = stdRemTok;
  let usedMonthlyTok = false;
  if (limitTok === null && remTok === null) {
    if (monLimitTok !== null && monRemTok === 0) {
      limitTok = monLimitTok;
      remTok = monRemTok;
      usedMonthlyTok = true;
    } else if (minLimitTok !== null || minRemTok !== null) {
      limitTok = minLimitTok;
      remTok = minRemTok;
    } else if (monLimitTok !== null || monRemTok !== null) {
      limitTok = monLimitTok;
      remTok = monRemTok;
      usedMonthlyTok = true;
    }
  }

  const resetTokMs = parseRateLimitResetDurationMs(
    readHeaderSafe(headers, "x-ratelimit-reset-tokens") ??
      (usedMonthlyTok
        ? readHeaderSafe(headers, "x-ratelimit-reset-tokens-month") ??
          readHeaderSafe(headers, "x-ratelimit-reset-tokens-minute")
        : readHeaderSafe(headers, "x-ratelimit-reset-tokens-minute") ??
          readHeaderSafe(headers, "x-ratelimit-reset-tokens-month")),
    safeNow
  );

  const retryAfterHeaderMs = parseRateLimitResetDurationMs(readHeaderSafe(headers, "retry-after"), safeNow);
  const retryDelayBodyMs = res.status === 429 ? extractRetryDelayMsFromError(extraOptions, safeNow) : 0;
  const retryAfterMs = retryAfterHeaderMs || retryDelayBodyMs;

  const orData =
    openRouterKeyData?.data && isPlainRecordObject(openRouterKeyData.data) ? openRouterKeyData.data : null;
  const orLimit = orData ? sanitizeStoredUsd(orData.limit) : null;
  const orRemaining = orData ? sanitizeStoredUsd(orData.limit_remaining) : null;
  const orDaily = orData ? sanitizeStoredUsd(orData.usage_daily) : null;
  const hasOrUsage = orLimit !== null || orRemaining !== null || orDaily !== null;

  const hasRateHeaders =
    limitReq !== null ||
    remReq !== null ||
    resetReqMs > 0 ||
    limitTok !== null ||
    remTok !== null ||
    resetTokMs > 0 ||
    retryAfterMs > 0 ||
    res.status === 429;

  const prev = readRawQuotaRecord(providerId, safeNow);

  if (!hasRateHeaders && !hasOrUsage) {
    // Una respuesta exitosa (p. ej. fallback a otro modelo o verificación OK) limpia cualquier bloqueo 429 previo
    if (res.ok && prev && (prev.retryAfterAt || prev.lastResetNoticeUntil)) {
      const cleaned = { ...prev, updatedAt: safeNow };
      delete cleaned.retryAfterAt;
      delete cleaned.lastResetNoticeUntil;
      delete cleaned.lastResetAt;
      const stillHasData = Boolean(
        cleaned.resetTokensAt ||
          cleaned.resetRequestsAt ||
          cleaned.remainingTokens != null ||
          cleaned.remainingRequests != null ||
          cleaned.openRouterUsage
      );
      writeRawQuotaRecord(providerId, stillHasData ? cleaned : null);
      notifyQuotaUpdated(providerId);
      return stillHasData ? cleaned : null;
    }
    return null;
  }

  const next = { ...(prev || {}), updatedAt: safeNow };
  delete next.lastResetNoticeUntil;
  delete next.lastResetAt;

  if (limitReq !== null) next.limitRequests = limitReq;
  if (remReq !== null) next.remainingRequests = remReq;
  if (resetReqMs > 0) {
    next.resetRequestsAt = safeNow + resetReqMs;
  } else if (remReq !== null && limitReq !== null && remReq < limitReq && !(next.resetRequestsAt > safeNow)) {
    // Ventana por defecto si el proveedor no incluyó cabecera de reset
    const isMistralMinute = readHeaderSafe(headers, "x-ratelimit-limit-req-minute") != null;
    next.resetRequestsAt = safeNow + (isMistralMinute ? 60_000 : 24 * 3_600_000);
  }

  if (limitTok !== null) next.limitTokens = limitTok;
  if (remTok !== null) next.remainingTokens = remTok;
  if (resetTokMs > 0) {
    next.resetTokensAt = safeNow + resetTokMs;
  } else if (remTok !== null && limitTok !== null && remTok < limitTok && !(next.resetTokensAt > safeNow)) {
    next.resetTokensAt = safeNow + (usedMonthlyTok ? 24 * 3_600_000 : 60_000);
  }

  if (res.status === 429) {
    const fallbackMs = retryAfterMs || resetTokMs || resetReqMs || 60_000;
    next.retryAfterAt = safeNow + fallbackMs;
  } else if (retryAfterMs > 0) {
    next.retryAfterAt = safeNow + retryAfterMs;
  } else if (res.ok && next.retryAfterAt) {
    delete next.retryAfterAt;
  }

  if (hasOrUsage) {
    next.openRouterUsage = {
      limit: orLimit,
      limitRemaining: orRemaining,
      usageDaily: orDaily,
      limitReset:
        typeof orData.limit_reset === "string"
          ? orData.limit_reset.trim().slice(0, MAX_OPENROUTER_RESET_LEN) || null
          : null,
      usageDayUtc: getUtcDayKey(safeNow)
    };
  }

  writeRawQuotaRecord(providerId, next);
  notifyQuotaUpdated(providerId);
  return next;
}

function extractZonedParts(epochMs, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });
  const parts = fmt.formatToParts(new Date(epochMs));
  const map = {};
  for (const p of parts) {
    if (p.type !== "literal") map[p.type] = Number(p.value);
  }
  const hour = map.hour === 24 ? 0 : map.hour || 0;
  return {
    year: map.year,
    month: map.month,
    day: map.day,
    hour,
    minute: map.minute || 0,
    second: map.second || 0
  };
}

function getNextMidnightInTimeZone(nowMs, timeZone) {
  try {
    const cur = extractZonedParts(nowMs, timeZone);
    if (!Number.isFinite(cur.year) || !Number.isFinite(cur.month) || !Number.isFinite(cur.day)) {
      throw new Error("invalid zoned parts");
    }
    const periodKey = `${String(cur.year).padStart(4, "0")}-${String(cur.month).padStart(2, "0")}-${String(cur.day).padStart(2, "0")}`;
    const tomorrowUtc = new Date(Date.UTC(cur.year, cur.month - 1, cur.day + 1, 0, 0, 0));
    const ty = tomorrowUtc.getUTCFullYear();
    const tm = tomorrowUtc.getUTCMonth() + 1;
    const td = tomorrowUtc.getUTCDate();
    const targetWallMs = Date.UTC(ty, tm - 1, td, 0, 0, 0);

    let guess = Date.UTC(ty, tm - 1, td, 8, 0, 0);
    for (let i = 0; i < 3; i += 1) {
      const gp = extractZonedParts(guess, timeZone);
      const guessWallMs = Date.UTC(gp.year, gp.month - 1, gp.day, gp.hour, gp.minute, gp.second);
      const diff = targetWallMs - guessWallMs;
      if (diff === 0) break;
      guess += diff;
    }
    return { resetAt: guess, periodKey };
  } catch {
    // Respaldo estándar UTC-8 si Intl no soporta la zona horaria IANA
    const shifted = new Date(nowMs - 8 * 3_600_000);
    const y = shifted.getUTCFullYear();
    const m = shifted.getUTCMonth() + 1;
    const d = shifted.getUTCDate();
    const periodKey = `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const resetAt = Date.UTC(y, m - 1, d + 1, 8, 0, 0);
    return { resetAt, periodKey };
  }
}

/**
 * Calcula el próximo horario oficial de restablecimiento (en epoch UTC absoluto) para cada proveedor.
 * Al formatearlo luego con `Date` sin zona horaria fija, se adapta automáticamente a la ubicación/zona del dispositivo.
 * @param {string} providerId
 * @param {number} [nowMs=Date.now()]
 */
export function getNextOfficialQuotaResetAt(providerId, nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const d = new Date(safeNow);

  if (providerId === "gemini") {
    const { resetAt, periodKey } = getNextMidnightInTimeZone(safeNow, PACIFIC_TIMEZONE);
    return { resetAt, periodKey, periodLabel: "hoy", resetKind: "daily" };
  }
  if (providerId === "openrouter") {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const day = d.getUTCDate();
    const periodKey = `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    return {
      resetAt: Date.UTC(y, m, day + 1, 0, 0, 0),
      periodKey,
      periodLabel: "hoy",
      resetKind: "daily"
    };
  }
  if (providerId === "mistral") {
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth();
    const periodKey = `${String(y).padStart(4, "0")}-${String(m + 1).padStart(2, "0")}`;
    return {
      resetAt: Date.UTC(y, m + 1, 1, 0, 0, 0),
      periodKey,
      periodLabel: "este mes",
      resetKind: "monthly"
    };
  }
  if (providerId === "groq") {
    return {
      resetAt: null,
      periodKey: "",
      periodLabel: "últimas 24 h",
      resetKind: "rolling24h"
    };
  }
  return { resetAt: null, periodKey: "", periodLabel: "hoy", resetKind: "none" };
}

function sanitizeLocalUsageRecord(raw, nowMs = Date.now()) {
  if (!isPlainRecordObject(raw)) return null;
  const maxTs = (Number.isFinite(nowMs) ? nowMs : Date.now()) + MAX_TRACKED_RESET_WINDOW_MS;
  const requests = Object.hasOwn(raw, "requests") ? sanitizeStoredCount(raw.requests) : null;
  const tokens = Object.hasOwn(raw, "tokens") ? sanitizeStoredCount(raw.tokens) : null;
  const periodResetAt = Object.hasOwn(raw, "periodResetAt") ? sanitizeStoredTimestamp(raw.periodResetAt, maxTs) : null;
  const updatedAt = Object.hasOwn(raw, "updatedAt") ? sanitizeStoredTimestamp(raw.updatedAt, maxTs) : null;
  const periodKey =
    Object.hasOwn(raw, "periodKey") && typeof raw.periodKey === "string"
      ? raw.periodKey.trim().slice(0, 32)
      : "";
  if (requests === null && tokens === null) return null;
  return {
    requests: requests ?? 0,
    tokens: tokens ?? 0,
    periodKey,
    periodResetAt,
    updatedAt: updatedAt ?? 0
  };
}

function readRawLocalUsageRecord(providerId, nowMs = Date.now()) {
  return readProviderScopedRecord(LOCAL_USAGE_PREFIX, providerId, sanitizeLocalUsageRecord, nowMs);
}

function writeRawLocalUsageRecord(providerId, record) {
  writeProviderScopedRecord(LOCAL_USAGE_PREFIX, providerId, record);
}

/**
 * Registra el consumo real en este dispositivo (consultas y tokens) y lo reinicia automáticamente
 * cuando cambia el período oficial del proveedor.
 */
export function recordProviderLocalUsage(
  providerId,
  { promptTokens = 0, completionTokens = 0, totalTokens = 0, estimatedChars = 0 } = {},
  nowMs = Date.now()
) {
  if (!isKnownProviderId(providerId)) return null;
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const schedule = getNextOfficialQuotaResetAt(providerId, safeNow);

  const safeTotal = parseNonNegInt(totalTokens) || 0;
  const safePrompt = parseNonNegInt(promptTokens) || 0;
  const safeComp = parseNonNegInt(completionTokens) || 0;
  const safeChars = parseNonNegInt(estimatedChars) || 0;
  const addedTokens =
    safeTotal > 0
      ? safeTotal
      : safePrompt + safeComp > 0
        ? safePrompt + safeComp
        : safeChars > 0
          ? Math.max(1, Math.ceil(safeChars / 4))
          : 0;

  const prev = readRawLocalUsageRecord(providerId, safeNow);
  const expired =
    !prev ||
    (prev.periodResetAt && prev.periodResetAt <= safeNow) ||
    (schedule.periodKey && prev.periodKey && prev.periodKey !== schedule.periodKey);

  const nextResetAt =
    schedule.resetAt ||
    (!expired && prev?.periodResetAt && prev.periodResetAt > safeNow
      ? prev.periodResetAt
      : safeNow + ROLLING_24H_MS);

  const next = {
    requests: Math.min(MAX_QUOTA_COUNT, (expired ? 0 : prev.requests) + 1),
    tokens: Math.min(MAX_QUOTA_COUNT, (expired ? 0 : prev.tokens) + addedTokens),
    periodKey: schedule.periodKey || "",
    periodResetAt: nextResetAt,
    updatedAt: safeNow
  };

  writeRawLocalUsageRecord(providerId, next);
  notifyQuotaUpdated(providerId);
  return {
    ...next,
    periodLabel: schedule.periodLabel,
    resetKind: schedule.resetKind
  };
}

/**
 * Devuelve el consumo acumulado en este dispositivo para el período vigente del proveedor,
 * limpiándolo automáticamente si ya se cumplió el horario de reinicio.
 */
export function getProviderLocalUsage(providerId, nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const schedule = getNextOfficialQuotaResetAt(providerId, safeNow);
  const emptyUsage = (periodKey, periodResetAt) => ({
    requests: 0,
    tokens: 0,
    periodKey,
    periodResetAt,
    periodLabel: schedule.periodLabel,
    resetKind: schedule.resetKind,
    updatedAt: 0
  });
  if (!isKnownProviderId(providerId)) {
    return emptyUsage("", null);
  }
  const prev = readRawLocalUsageRecord(providerId, safeNow);
  const expired =
    prev &&
    ((prev.periodResetAt && prev.periodResetAt <= safeNow) ||
      (schedule.periodKey && prev.periodKey && prev.periodKey !== schedule.periodKey));
  if (expired) {
    writeRawLocalUsageRecord(providerId, null);
  }
  if (!prev || expired) {
    return emptyUsage(schedule.periodKey, schedule.resetAt);
  }
  return {
    requests: prev.requests,
    tokens: prev.tokens,
    periodKey: prev.periodKey || schedule.periodKey,
    periodResetAt: prev.periodResetAt || schedule.resetAt,
    periodLabel: schedule.periodLabel,
    resetKind: schedule.resetKind,
    updatedAt: prev.updatedAt || 0
  };
}

/**
 * Formatea una marca temporal de restablecimiento de cuota en texto legible en español
 * usando dinámicamente la zona horaria local del dispositivo (sin zona horaria fija).
 * @param {number} resetAt
 * @param {number} [nowMs=Date.now()]
 * @returns {string}
 */
export function formatQuotaResetLabel(resetAt, nowMs = Date.now()) {
  if (!Number.isFinite(resetAt) || resetAt <= 0 || !Number.isFinite(nowMs)) return "";
  const remainingMs = resetAt - nowMs;
  if (remainingMs <= 0) {
    return "Cuota restablecida";
  }

  const totalSec = Math.ceil(remainingMs / 1000);
  if (totalSec < 60) {
    return `Se restablece en ${totalSec} s`;
  }

  const totalMins = Math.ceil(totalSec / 60);
  const totalHours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  let countdown;
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const remHours = totalHours % 24;
    countdown = remHours > 0 ? `${days} d ${remHours} h` : `${days} d`;
  } else if (totalHours > 0) {
    countdown = mins > 0 ? `${totalHours} h ${mins} min` : `${totalHours} h`;
  } else {
    countdown = `${mins} min`;
  }

  try {
    const nowDate = new Date(nowMs);
    const resetDate = new Date(resetAt);
    if (Number.isNaN(nowDate.getTime()) || Number.isNaN(resetDate.getTime())) {
      return `Se restablece en ${countdown}`;
    }
    const timeStr = resetDate.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit", hour12: false });
    const sameDay =
      nowDate.getFullYear() === resetDate.getFullYear() &&
      nowDate.getMonth() === resetDate.getMonth() &&
      nowDate.getDate() === resetDate.getDate();
    if (sameDay) {
      return `Se restablece hoy a las ${timeStr} (en ${countdown})`;
    }
    const tomorrow = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() + 1);
    const isTomorrow =
      tomorrow.getFullYear() === resetDate.getFullYear() &&
      tomorrow.getMonth() === resetDate.getMonth() &&
      tomorrow.getDate() === resetDate.getDate();
    if (isTomorrow) {
      return `Se restablece mañana a las ${timeStr} (en ${countdown})`;
    }
    const dateStr = resetDate.toLocaleDateString("es", { day: "2-digit", month: "2-digit" });
    return `Se restablece el ${dateStr} a las ${timeStr} (en ${countdown})`;
  } catch {
    return `Se restablece en ${countdown}`;
  }
}

function evaluateQuotaRecordInternal(providerId, rawRecord, nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const resetCadence = getProviderQuotaCadence(providerId);
  const schedule = getNextOfficialQuotaResetAt(providerId, safeNow);
  const scheduledResetAt = schedule.resetAt;
  const scheduledResetLabel = scheduledResetAt ? formatQuotaResetLabel(scheduledResetAt, safeNow) : "";
  const rec = sanitizeQuotaRecord(rawRecord, safeNow);

  if (!rec) {
    return {
      mutated: Boolean(rawRecord != null),
      nextRecord: null,
      status: {
        providerId,
        state: "ready",
        availablePct: 100,
        remainingRequests: null,
        limitRequests: null,
        resetRequestsAt: null,
        remainingTokens: null,
        limitTokens: null,
        resetTokensAt: null,
        retryAfterAt: null,
        resetAt: null,
        remainingMs: 0,
        resetLabel: "",
        resetCadence,
        scheduledResetAt,
        scheduledResetLabel,
        resetKind: schedule.resetKind,
        periodLabel: schedule.periodLabel,
        openRouterUsage: null,
        updatedAt: 0,
        lastResetAt: null
      }
    };
  }

  let mutated = false;
  let expiredAt = null;
  const clean = { ...rec };

  if (clean.retryAfterAt && clean.retryAfterAt <= safeNow) {
    expiredAt = Math.max(expiredAt || 0, clean.retryAfterAt);
    delete clean.retryAfterAt;
    mutated = true;
  }
  if (clean.resetTokensAt && clean.resetTokensAt <= safeNow) {
    expiredAt = Math.max(expiredAt || 0, clean.resetTokensAt);
    delete clean.resetTokensAt;
    delete clean.remainingTokens;
    delete clean.limitTokens;
    mutated = true;
  }
  if (clean.resetRequestsAt && clean.resetRequestsAt <= safeNow) {
    expiredAt = Math.max(expiredAt || 0, clean.resetRequestsAt);
    delete clean.resetRequestsAt;
    delete clean.remainingRequests;
    delete clean.limitRequests;
    mutated = true;
  }
  const currentUtcDay = getUtcDayKey(safeNow);
  if (
    clean.openRouterUsage?.usageDayUtc &&
    currentUtcDay &&
    clean.openRouterUsage.usageDayUtc !== currentUtcDay
  ) {
    expiredAt = Math.max(expiredAt || 0, safeNow);
    delete clean.openRouterUsage;
    mutated = true;
  }

  const hasActiveWindow = Boolean(
    clean.retryAfterAt ||
      clean.resetTokensAt ||
      clean.resetRequestsAt ||
      clean.remainingTokens != null ||
      clean.remainingRequests != null
  );

  if (!hasActiveWindow) {
    if (expiredAt) {
      clean.lastResetAt = expiredAt;
      clean.lastResetNoticeUntil = safeNow + QUOTA_RESET_NOTICE_TTL_MS;
      mutated = true;
    } else if (clean.lastResetNoticeUntil && clean.lastResetNoticeUntil <= safeNow) {
      delete clean.lastResetNoticeUntil;
      delete clean.lastResetAt;
      mutated = true;
    }

    const showResetNotice = Boolean(
      expiredAt || (clean.lastResetNoticeUntil && clean.lastResetNoticeUntil > safeNow)
    );
    const keepRecord = showResetNotice || Boolean(clean.openRouterUsage);
    const effectiveLastResetAt = showResetNotice ? expiredAt || clean.lastResetAt || safeNow : null;

    return {
      mutated,
      nextRecord: keepRecord ? clean : null,
      status: {
        providerId,
        state: showResetNotice ? "reset" : "ready",
        availablePct: 100,
        remainingRequests: null,
        limitRequests: null,
        resetRequestsAt: null,
        remainingTokens: null,
        limitTokens: null,
        resetTokensAt: null,
        retryAfterAt: null,
        resetAt: null,
        remainingMs: 0,
        resetLabel: showResetNotice ? "Cuota restablecida" : "",
        resetCadence,
        scheduledResetAt,
        scheduledResetLabel,
        resetKind: schedule.resetKind,
        periodLabel: schedule.periodLabel,
        openRouterUsage: clean.openRouterUsage || null,
        updatedAt: clean.updatedAt || 0,
        lastResetAt: effectiveLastResetAt
      }
    };
  }

  const isLimited = Boolean(
    (clean.retryAfterAt && clean.retryAfterAt > safeNow) ||
      (clean.limitTokens > 0 && clean.remainingTokens === 0) ||
      (clean.limitRequests > 0 && clean.remainingRequests === 0)
  );

  // Elegir el próximo reset relevante (si está limitado, el que bloquea; si no, el más cercano activo)
  let governingResetAt = null;
  if (clean.retryAfterAt && clean.retryAfterAt > safeNow) {
    governingResetAt = clean.retryAfterAt;
  } else if (clean.limitTokens > 0 && clean.remainingTokens === 0 && clean.resetTokensAt > safeNow) {
    governingResetAt = clean.resetTokensAt;
  } else if (clean.limitRequests > 0 && clean.remainingRequests === 0 && clean.resetRequestsAt > safeNow) {
    governingResetAt = clean.resetRequestsAt;
  } else {
    const candidates = [clean.resetTokensAt, clean.resetRequestsAt].filter(
      (ts) => Number.isFinite(ts) && ts > safeNow
    );
    if (candidates.length > 0) {
      governingResetAt = Math.min(...candidates);
    }
  }

  const pctCandidates = [];
  if (clean.limitTokens > 0 && clean.remainingTokens != null) {
    const pct = Math.max(0, Math.min(100, Math.round((clean.remainingTokens / clean.limitTokens) * 100)));
    pctCandidates.push(pct === 0 && clean.remainingTokens > 0 ? 1 : pct);
  }
  if (clean.limitRequests > 0 && clean.remainingRequests != null) {
    const pct = Math.max(0, Math.min(100, Math.round((clean.remainingRequests / clean.limitRequests) * 100)));
    pctCandidates.push(pct === 0 && clean.remainingRequests > 0 ? 1 : pct);
  }
  const availablePct = isLimited ? 0 : pctCandidates.length > 0 ? Math.min(...pctCandidates) : 100;
  const remainingMs = governingResetAt ? Math.max(0, governingResetAt - safeNow) : 0;
  const state = isLimited
    ? "limited"
    : availablePct <= QUOTA_WARNING_THRESHOLD_PCT && availablePct > 0
      ? "warning"
      : "active";

  return {
    mutated,
    nextRecord: clean,
    status: {
      providerId,
      state,
      availablePct,
      remainingRequests: clean.remainingRequests ?? null,
      limitRequests: clean.limitRequests ?? null,
      resetRequestsAt: clean.resetRequestsAt ?? null,
      remainingTokens: clean.remainingTokens ?? null,
      limitTokens: clean.limitTokens ?? null,
      resetTokensAt: clean.resetTokensAt ?? null,
      retryAfterAt: clean.retryAfterAt ?? null,
      resetAt: governingResetAt,
      remainingMs,
      resetLabel: governingResetAt ? formatQuotaResetLabel(governingResetAt, safeNow) : "",
      resetCadence,
      scheduledResetAt,
      scheduledResetLabel,
      resetKind: schedule.resetKind,
      periodLabel: schedule.periodLabel,
      openRouterUsage: clean.openRouterUsage || null,
      updatedAt: clean.updatedAt || 0,
      lastResetAt: expiredAt
    }
  };
}

/**
 * Evalúa de forma pura (sin efectos secundarios en storage) un registro de cuota para un proveedor.
 * Compartido entre registros reales persistidos y el Modo Simulación visual de Configuración → Modelos.
 * @param {string} providerId
 * @param {Record<string, unknown> | null | undefined} rawRecord
 * @param {number} [nowMs=Date.now()]
 */
export function evaluateQuotaRecord(providerId, rawRecord, nowMs = Date.now()) {
  return evaluateQuotaRecordInternal(providerId, rawRecord, nowMs).status;
}

/**
 * Devuelve el estado vigente de cuota de API de un proveedor, expirando y restableciendo
 * automáticamente cualquier ventana cuyo horario de reset ya pasó (`nowMs >= resetAt`).
 * @param {string} providerId
 * @param {number} [nowMs=Date.now()]
 */
export function getProviderQuotaStatus(providerId, nowMs = Date.now()) {
  const safeNow = Number.isFinite(nowMs) ? nowMs : Date.now();
  const rec = readRawQuotaRecord(providerId, safeNow);
  const { status, nextRecord, mutated } = evaluateQuotaRecordInternal(providerId, rec, safeNow);
  if (mutated && isKnownProviderId(providerId)) {
    writeRawQuotaRecord(providerId, nextRecord);
  }
  return status;
}
