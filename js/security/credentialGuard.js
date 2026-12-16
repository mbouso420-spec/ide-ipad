/**
 * Módulo de seguridad para defensa contra fuerza bruta, bloqueo progresivo (Lockout / Cooldown),
 * validación de formato pre-vuelo, lista negra por huella criptográfica en sesión
 * y saneamiento estricto de credenciales en errores, DOM y logs.
 */

export const LOCKOUT_THRESHOLD = 4;
export const LOCKOUT_DURATIONS_MS = [30_000, 120_000, 300_000]; // 30s -> 2m -> 5m
export const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/;
export const CONTROL_CHARS_GLOBAL_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/g;
export const GITHUB_TOKEN_STORAGE_KEY = "ide.github.pat";
export const CREDENTIALS_UPDATED_EVENT = "studio-credentials-updated";
const LOCKOUT_STALE_RESET_MS = 3_600_000; // 1 hora sin incidentes reinicia historial viejo
const LOCKOUT_STORAGE_PREFIX = "ide.security.lockout.";
const MAX_REJECTED_HASHES_PER_SCOPE = 500;

/** @type {Map<string, { failedAttempts: number, lockoutUntil: number, updatedAt: number, monoLockoutUntil?: number, monoUpdatedAt?: number }>} */
const memoryLockoutFallback = new Map();

/** @type {Map<string, Set<string>>} */
const rejectedHashesByScope = new Map();

/** @type {Map<string, Set<string>>} */
const verifiedHashesByScope = new Map();

/** @type {Map<string, Promise<void>>} */
const authQueueByScope = new Map();

function getMonotonicMs() {
  try {
    if (typeof performance !== "undefined" && typeof performance.now === "function") {
      return performance.now();
    }
  } catch {
    // fallback si performance no está disponible
  }
  return Date.now();
}

/** Error lanzado cuando se supera el umbral de intentos de autenticación fallidos. */
export class AuthLockoutError extends Error {
  /**
   * @param {string} scope
   * @param {number} remainingMs
   * @param {number} failedAttempts
   */
  constructor(scope, remainingMs, failedAttempts) {
    const waitLabel = formatRemainingCooldown(remainingMs);
    super(
      `Demasiados intentos fallidos de autenticación. Esperá ${waitLabel} antes de volver a intentar.`
    );
    this.name = "AuthLockoutError";
    this.code = "ERR_AUTH_LOCKOUT";
    this.scope = scope;
    this.remainingMs = Math.max(0, remainingMs);
    this.retryAfterSec = Math.ceil(this.remainingMs / 1000);
    this.failedAttempts = failedAttempts;
    this.status = 429;
  }
}

/** Error lanzado cuando una credencial falla la validación local de formato pre-vuelo. */
export class CredentialFormatError extends Error {
  /**
   * @param {string} message
   * @param {string} [code="ERR_CREDENTIAL_FORMAT"]
   */
  constructor(message, code = "ERR_CREDENTIAL_FORMAT") {
    super(message);
    this.name = "CredentialFormatError";
    this.code = code;
    this.status = 400;
  }
}

function getBrowserStorageGetters() {
  if (typeof window === "undefined") return [];
  return [() => window.localStorage, () => window.sessionStorage];
}

function readPersistedLockoutRecord(scope) {
  const key = `${LOCKOUT_STORAGE_PREFIX}${scope}`;
  let best = { failedAttempts: 0, lockoutUntil: 0, updatedAt: 0 };
  const consider = (rec) => {
    if (!rec || typeof rec !== "object") return;
    const cand = {
      failedAttempts: Math.max(0, Number(rec.failedAttempts) || 0),
      lockoutUntil: Math.max(0, Number(rec.lockoutUntil) || 0),
      updatedAt: Math.max(0, Number(rec.updatedAt) || 0)
    };
    if (
      cand.lockoutUntil > best.lockoutUntil ||
      (cand.lockoutUntil === best.lockoutUntil && cand.failedAttempts > best.failedAttempts) ||
      (cand.lockoutUntil === best.lockoutUntil &&
        cand.failedAttempts === best.failedAttempts &&
        cand.updatedAt > best.updatedAt)
    ) {
      best = cand;
    }
  };
  for (const getStore of getBrowserStorageGetters()) {
    try {
      const store = getStore();
      const raw = store?.getItem(key) || "";
      if (!raw) continue;
      consider(JSON.parse(raw));
    } catch {
      // Ignorar backend dañado o inaccesible
    }
  }
  consider(memoryLockoutFallback.get(scope));
  return best;
}

function writePersistedLockoutRecord(scope, record) {
  const key = `${LOCKOUT_STORAGE_PREFIX}${scope}`;
  const clean = {
    failedAttempts: Math.max(0, Number(record?.failedAttempts) || 0),
    lockoutUntil: Math.max(0, Number(record?.lockoutUntil) || 0),
    updatedAt: Math.max(0, Number(record?.updatedAt) || Date.now())
  };

  if (clean.failedAttempts === 0 && clean.lockoutUntil === 0) {
    memoryLockoutFallback.delete(scope);
    for (const getStore of getBrowserStorageGetters()) {
      try {
        getStore()?.removeItem(key);
      } catch {
        // Ignorar entorno restringido
      }
    }
    return;
  }

  const prevMem = memoryLockoutFallback.get(scope);
  const memEntry = {
    ...clean,
    monoLockoutUntil:
      typeof record?.monoLockoutUntil === "number"
        ? record.monoLockoutUntil
        : (prevMem?.monoLockoutUntil || 0),
    monoUpdatedAt:
      typeof record?.monoUpdatedAt === "number"
        ? record.monoUpdatedAt
        : (prevMem?.monoUpdatedAt || getMonotonicMs())
  };
  memoryLockoutFallback.set(scope, memEntry);
  let serialized = "";
  try {
    serialized = JSON.stringify(clean);
  } catch {
    return;
  }
  for (const getStore of getBrowserStorageGetters()) {
    try {
      getStore()?.setItem(key, serialized);
    } catch {
      // Ignorar cuota o entorno restringido: memoryLockoutFallback mantiene la protección en sesión
    }
  }
}

/**
 * Formatea una duración en milisegundos en texto legible (p. ej. "30s", "1m 45s").
 * @param {number} ms
 * @returns {string}
 */
export function formatRemainingCooldown(ms) {
  const totalSec = Math.max(1, Math.ceil(ms / 1000));
  if (totalSec < 60) {
    return `${totalSec}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

/**
 * Obtiene el estado actual de bloqueo para un alcance ("github" o "ai:<provider>").
 * Limpia automáticamente registros expirados hace más de una hora.
 * @param {string} scope
 * @param {number} [now=Date.now()]
 * @returns {{ locked: boolean, failedAttempts: number, lockoutUntil: number, remainingMs: number }}
 */
export function checkAuthLockout(scope, now) {
  const hasExplicitNow = typeof now === "number" && Number.isFinite(now);
  const effectiveNow = hasExplicitNow ? now : Date.now();
  const monoNow = getMonotonicMs();
  const rec = readPersistedLockoutRecord(scope);
  const memRec = memoryLockoutFallback.get(scope) || null;
  const maxAllowedDuration = LOCKOUT_DURATIONS_MS[LOCKOUT_DURATIONS_MS.length - 1] + 5_000;
  let clampedUntil = rec.lockoutUntil;

  // Si storage fue manipulado con un timestamp futuro excesivo, recortar Y persistir el recorte para evitar DoS pegajoso
  if (rec.lockoutUntil > effectiveNow + maxAllowedDuration) {
    clampedUntil = effectiveNow + maxAllowedDuration;
    writePersistedLockoutRecord(scope, {
      failedAttempts: rec.failedAttempts,
      lockoutUntil: clampedUntil,
      updatedAt: Math.min(rec.updatedAt || effectiveNow, effectiveNow),
      monoLockoutUntil: memRec?.monoLockoutUntil || 0,
      monoUpdatedAt: memRec?.monoUpdatedAt || monoNow
    });
  }

  // Defensa monotónica en sesión ante manipulación del reloj del sistema (Date.now adelantado)
  const monoRemainingMs =
    !hasExplicitNow && memRec && typeof memRec.monoLockoutUntil === "number" && memRec.monoLockoutUntil > monoNow
      ? memRec.monoLockoutUntil - monoNow
      : 0;

  if (clampedUntil > effectiveNow || monoRemainingMs > 0) {
    const remainingMs = Math.max(Math.max(0, clampedUntil - effectiveNow), monoRemainingMs);
    return {
      locked: true,
      failedAttempts: rec.failedAttempts,
      lockoutUntil: Math.max(clampedUntil, effectiveNow + Math.ceil(monoRemainingMs)),
      remainingMs
    };
  }

  // Si expiró hace más de una hora y no hay bloqueo activo, reiniciar solo si también pasó >=1h en reloj monotónico
  if (rec.failedAttempts > 0 && rec.updatedAt > 0 && effectiveNow - rec.updatedAt > LOCKOUT_STALE_RESET_MS) {
    const monoElapsedOk =
      !memRec ||
      typeof memRec.monoUpdatedAt !== "number" ||
      monoNow - memRec.monoUpdatedAt >= LOCKOUT_STALE_RESET_MS;
    if (monoElapsedOk) {
      writePersistedLockoutRecord(scope, { failedAttempts: 0, lockoutUntil: 0, updatedAt: 0 });
      return { locked: false, failedAttempts: 0, lockoutUntil: 0, remainingMs: 0 };
    }
    return {
      locked: false,
      failedAttempts: rec.failedAttempts,
      lockoutUntil: 0,
      remainingMs: 0
    };
  }

  return {
    locked: false,
    failedAttempts: rec.failedAttempts,
    lockoutUntil: 0,
    remainingMs: 0
  };
}

/**
 * Lanza AuthLockoutError si el alcance se encuentra bloqueado temporalmente.
 * @param {string} scope
 * @param {number} [now]
 */
export function assertNotLockedOut(scope, now) {
  const state = checkAuthLockout(scope, now);
  if (state.locked) {
    throw new AuthLockoutError(scope, state.remainingMs, state.failedAttempts);
  }
  return state;
}

/**
 * Registra un intento de autenticación fallido y activa bloqueo exponencial si supera el umbral.
 * @param {string} scope
 * @param {number} [now]
 * @returns {{ locked: boolean, failedAttempts: number, lockoutUntil: number, cooldownMs: number, remainingMs: number }}
 */
export function recordAuthFailure(scope, now) {
  const hasExplicitNow = typeof now === "number" && Number.isFinite(now);
  const effectiveNow = hasExplicitNow ? now : Date.now();
  const monoNow = getMonotonicMs();
  const prev = checkAuthLockout(scope, hasExplicitNow ? effectiveNow : undefined);
  const prevMem = memoryLockoutFallback.get(scope);
  const nextAttempts = prev.failedAttempts + 1;

  let cooldownMs = 0;
  let lockoutUntil = prev.lockoutUntil || 0;
  let monoLockoutUntil = prevMem?.monoLockoutUntil || 0;

  if (nextAttempts >= LOCKOUT_THRESHOLD) {
    const tierIndex = Math.min(nextAttempts - LOCKOUT_THRESHOLD, LOCKOUT_DURATIONS_MS.length - 1);
    cooldownMs = LOCKOUT_DURATIONS_MS[tierIndex];
    lockoutUntil = Math.max(lockoutUntil, effectiveNow + cooldownMs);
    monoLockoutUntil = Math.max(monoLockoutUntil, monoNow + cooldownMs);
  }

  writePersistedLockoutRecord(scope, {
    failedAttempts: nextAttempts,
    lockoutUntil,
    updatedAt: effectiveNow,
    monoLockoutUntil,
    monoUpdatedAt: monoNow
  });

  const remainingMs = Math.max(0, lockoutUntil - effectiveNow);
  return {
    locked: remainingMs > 0,
    failedAttempts: nextAttempts,
    lockoutUntil,
    cooldownMs,
    remainingMs
  };
}

/**
 * Reinicia los contadores de fallos tras una autenticación exitosa (HTTP 200).
 * @param {string} scope
 * @param {string} [verifiedToken=""]
 */
export function recordAuthSuccess(scope, verifiedToken = "") {
  writePersistedLockoutRecord(scope, { failedAttempts: 0, lockoutUntil: 0, updatedAt: 0 });
  if (typeof verifiedToken === "string" && verifiedToken.trim()) {
    let set = verifiedHashesByScope.get(scope);
    if (!set) {
      set = new Set();
      verifiedHashesByScope.set(scope, set);
    }
    if (set.size >= MAX_REJECTED_HASHES_PER_SCOPE) {
      const oldest = set.values().next().value;
      if (oldest !== undefined) set.delete(oldest);
    }
    set.add(computeTokenFingerprint(scope, verifiedToken));
  }
}

/**
 * Serializa intentos de autenticación por alcance para impedir carreras concurrentes
 * que eludan `LOCKOUT_THRESHOLD` mediante ráfagas paralelas.
 * Los tokens ya verificados con éxito en esta sesión ejecutan sin serialización para no penalizar descargas paralelas.
 * @template T
 * @param {string} scope
 * @param {() => Promise<T>} fn
 * @param {{ token?: string, signal?: AbortSignal | null }} [options]
 * @returns {Promise<T>}
 */
export async function withAuthLockoutGuard(scope, fn, { token = "", signal = null } = {}) {
  const cleanToken = typeof token === "string" ? token.trim() : "";
  if (cleanToken) {
    const verifiedSet = verifiedHashesByScope.get(scope);
    if (verifiedSet?.has(computeTokenFingerprint(scope, cleanToken)) && !checkAuthLockout(scope).locked) {
      return await fn();
    }
  }

  const prevTail = authQueueByScope.get(scope) || Promise.resolve();
  let releaseCurrent;
  const currentDone = new Promise((resolve) => {
    releaseCurrent = resolve;
  });
  const nextTail = prevTail.catch(() => {}).then(() => currentDone);
  authQueueByScope.set(scope, nextTail);

  try {
    await prevTail.catch(() => {});
    if (signal?.aborted) {
      const abortErr = new Error("Operación cancelada.");
      abortErr.name = "AbortError";
      throw abortErr;
    }
    assertNotLockedOut(scope);
    return await fn();
  } finally {
    releaseCurrent();
    if (authQueueByScope.get(scope) === nextTail) {
      authQueueByScope.delete(scope);
    }
  }
}

const SESSION_FINGERPRINT_SALT = (() => {
  try {
    if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") {
      const bytes = new Uint8Array(16);
      globalThis.crypto.getRandomValues(bytes);
      return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }
  } catch {
    // fallback determinístico por sesión si crypto no está disponible
  }
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
})();

/**
 * Calcula una huella no reversible con sal criptográfica de sesión (96 bits) para almacenar
 * claves rechazadas en memoria sin conservar ningún substring del secreto original.
 * @param {string} scope
 * @param {string} rawToken
 * @returns {string}
 */
export function computeTokenFingerprint(scope, rawToken) {
  const input = `${SESSION_FINGERPRINT_SALT}\x1f${String(scope || "")}\x1f${String(rawToken || "")}\x1f${String(rawToken || "").length}`;
  let h1 = 0x811c9dc5 >>> 0;
  let h2 = 0x01000193 >>> 0;
  let h3 = 0x9e3779b9 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= ch ^ ((i + 1) * 31);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
    h3 ^= (ch + i * 17) >>> 0;
    h3 = Math.imul(h3 ^ (h3 >>> 15), 0xc2b2ae35) >>> 0;
  }
  return `fp_${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}${h3.toString(16).padStart(8, "0")}`;
}

/**
 * Registra la huella criptográfica de una credencial rechazada (401/403) en la sesión actual
 * para evitar reenvíos repetidos del mismo secreto inválido.
 * @param {string} scope
 * @param {string} rawToken
 */
export function markTokenRejectedInSession(scope, rawToken) {
  const clean = String(rawToken || "").trim();
  if (!clean) return;
  let set = rejectedHashesByScope.get(scope);
  if (!set) {
    set = new Set();
    rejectedHashesByScope.set(scope, set);
  }
  if (set.size >= MAX_REJECTED_HASHES_PER_SCOPE) {
    const oldest = set.values().next().value;
    if (oldest) set.delete(oldest);
  }
  const fp = computeTokenFingerprint(scope, clean);
  set.add(fp);
  verifiedHashesByScope.get(scope)?.delete(fp);
}

/**
 * Comprueba si la huella del token ya fue rechazada en la sesión actual.
 * @param {string} scope
 * @param {string} rawToken
 * @returns {boolean}
 */
export function isTokenRejectedInSession(scope, rawToken) {
  const clean = String(rawToken || "").trim();
  if (!clean) return false;
  const set = rejectedHashesByScope.get(scope);
  if (!set || set.size === 0) return false;
  return set.has(computeTokenFingerprint(scope, clean));
}

/**
 * Elimina la huella de una credencial rechazada en la sesión para un alcance dado
 * cuando el usuario solicita explícitamente re-verificar su clave (manteniendo intacto el lockout).
 * @param {string} scope
 * @param {string} [rawToken]
 */
export function clearRejectedTokenInSession(scope, rawToken = "") {
  const set = rejectedHashesByScope.get(scope);
  if (!set || set.size === 0) return;
  const clean = String(rawToken || "").trim();
  if (!clean) {
    set.clear();
    return;
  }
  set.delete(computeTokenFingerprint(scope, clean));
}

/**
 * Valida localmente formato, longitud mínima, ausencia de caracteres de control/espacios,
 * prefijo y entropía mínima ANTES de disparar cualquier petición HTTP.
 *
 * @param {"github" | "gemini" | "groq" | "openrouter" | "mistral" | string} kindOrProvider
 * @param {string} rawToken
 * @returns {{ valid: true, clean: string } | { valid: false, reason: string, code: string }}
 */
export function validateCredentialFormat(kindOrProvider, rawToken) {
  if (typeof rawToken !== "string") {
    return { valid: false, reason: "Credencial vacía o inválida.", code: "ERR_EMPTY" };
  }

  // Detectar caracteres de control o saltos de línea incluso en los bordes (inyección CRLF en cabeceras HTTP)
  if (CONTROL_CHARS_RE.test(rawToken)) {
    return {
      valid: false,
      reason: "La credencial contiene caracteres de control o saltos de línea no permitidos.",
      code: "ERR_CONTROL_CHARS"
    };
  }

  const clean = rawToken.trim();
  if (!clean) {
    return { valid: false, reason: "Falta la credencial.", code: "ERR_EMPTY" };
  }

  if (/\s/.test(clean)) {
    return {
      valid: false,
      reason: "La credencial no debe contener espacios internos.",
      code: "ERR_WHITESPACE"
    };
  }

  if (clean.length > 512) {
    return {
      valid: false,
      reason: "La credencial excede la longitud máxima permitida (512 caracteres).",
      code: "ERR_TOO_LONG"
    };
  }

  if (!/^[A-Za-z0-9_.-]+$/.test(clean)) {
    return {
      valid: false,
      reason: "La credencial contiene caracteres inválidos.",
      code: "ERR_INVALID_CHARS"
    };
  }

  const kind = String(kindOrProvider || "").toLowerCase();

  if (kind === "github") {
    if (clean.length < 20) {
      return {
        valid: false,
        reason: "El token de GitHub es demasiado corto (mínimo 20 caracteres).",
        code: "ERR_TOO_SHORT"
      };
    }
    const matchesGhPrefix =
      /^(?:gh[pousr]_[A-Za-z0-9_]{16,}|github_pat_[A-Za-z0-9_]{18,}|[a-f0-9]{40})$/i.test(clean);
    if (!matchesGhPrefix) {
      return {
        valid: false,
        reason: "Formato de token de GitHub inválido (se espera prefijo ghp_, github_pat_, gho_, o 40 dígitos hexadecimales).",
        code: "ERR_INVALID_PREFIX"
      };
    }
    const payloadPart = clean.replace(/^(?:github_pat_|gh[pousr]_)/i, "");
    if (new Set(payloadPart).size < 6) {
      return {
        valid: false,
        reason: "El token de GitHub no tiene suficiente entropía (caracteres repetitivos).",
        code: "ERR_LOW_ENTROPY"
      };
    }
    return { valid: true, clean };
  }

  // Validación para proveedores de IA
  if (kind === "gemini") {
    const hasAizaPrefix = clean.startsWith("AIza");
    const hasAqPrefix = clean.startsWith("AQ.");
    if (clean.length < 20 || (!hasAizaPrefix && !hasAqPrefix)) {
      return {
        valid: false,
        reason: "La API Key de Google Gemini es inválida (debe comenzar con 'AIza' o 'AQ.' y tener al menos 20 caracteres).",
        code: "ERR_INVALID_PREFIX"
      };
    }
    const payload = hasAizaPrefix ? clean.slice(4) : clean.slice(3);
    if (new Set(payload).size < 6) {
      return {
        valid: false,
        reason: "La API Key de Gemini carece de entropía válida.",
        code: "ERR_LOW_ENTROPY"
      };
    }
    return { valid: true, clean };
  }

  if (kind === "groq") {
    if (clean.length < 20 || !clean.startsWith("gsk_")) {
      return {
        valid: false,
        reason: "La API Key de Groq es inválida (debe comenzar con 'gsk_' y tener al menos 20 caracteres).",
        code: "ERR_INVALID_PREFIX"
      };
    }
    if (new Set(clean.slice(4)).size < 6) {
      return {
        valid: false,
        reason: "La API Key de Groq carece de entropía válida.",
        code: "ERR_LOW_ENTROPY"
      };
    }
    return { valid: true, clean };
  }

  if (kind === "openrouter") {
    if (clean.length < 20 || !clean.startsWith("sk-or-")) {
      return {
        valid: false,
        reason: "La API Key de OpenRouter es inválida (debe comenzar con 'sk-or-' y tener al menos 20 caracteres).",
        code: "ERR_INVALID_PREFIX"
      };
    }
    if (new Set(clean.slice(6)).size < 6) {
      return {
        valid: false,
        reason: "La API Key de OpenRouter carece de entropía válida.",
        code: "ERR_LOW_ENTROPY"
      };
    }
    return { valid: true, clean };
  }

  // Mistral u otros proveedores genéricos (sin prefijo fijo, mínimo 16 caracteres y entropía mínima)
  if (clean.length < 16) {
    return {
      valid: false,
      reason: "La API Key es demasiado corta (mínimo 16 caracteres).",
      code: "ERR_TOO_SHORT"
    };
  }
  if (new Set(clean).size < 6) {
    return {
      valid: false,
      reason: "La API Key carece de entropía mínima válida.",
      code: "ERR_LOW_ENTROPY"
    };
  }
  return { valid: true, clean };
}

/**
 * Enmascara un token para previsualización segura sin exponer el secreto completo.
 * @param {string} secret
 * @returns {string}
 */
export function maskCredentialPreview(secret) {
  const clean = String(secret || "").trim();
  if (!clean) return "";
  if (clean.length <= 8) return "••••";
  const prefixMatch = clean.match(/^(github_pat_|gh[pousr]_|AIza|AQ\.|sk-or-v1-|sk-or-|gsk_|sk-)/i);
  const prefix = prefixMatch ? prefixMatch[0] : "";
  const tail = clean.slice(-4);
  return `${prefix}••••${tail}`;
}

/**
 * Redacta tokens de GitHub, API Keys de IA, cabeceras Authorization y query strings sensibles
 * de cualquier mensaje de error, pila o registro de consola.
 * @param {unknown} input
 * @param {Array<string>} [extraKnownSecrets=[]]
 * @returns {string}
 */
export function redactSensitiveTokens(input, extraKnownSecrets = []) {
  let out = typeof input === "string" ? input : String(input ?? "");
  if (!out) return "";

  out = out
    .replace(/(^|[^A-Za-z0-9])(?:github_pat|gh[pousr])_[A-Za-z0-9_]{6,}(?![A-Za-z0-9_])/gi, "$1[REDACTED_GH_TOKEN]")
    .replace(/(^|[^A-Za-z0-9])(?:AIza|AQ\.)[A-Za-z0-9_.-]{7,}[A-Za-z0-9_-](?![A-Za-z0-9_-])/g, "$1[REDACTED_AI_KEY]")
    .replace(/(^|[^A-Za-z0-9])(?:sk-or-v1-|sk-or-|sk-ant-|sk-proj-|sk-|gsk_)[A-Za-z0-9_.-]{7,}[A-Za-z0-9_-](?![A-Za-z0-9_-])/gi, "$1[REDACTED_AI_KEY]")
    .replace(/((?:Bearer|token|Basic)\s+)[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/((?:["']?(?:x-goog-api-key|x-api-key|x-auth-token|proxy-authorization)["']?\s*[:=]\s*["']?))([^\s"',<>}]+)/gi, "$1[REDACTED]")
    .replace(/((?:["']?(?:set-cookie|cookie)["']?\s*[:=]\s*["']?))([^\r\n"'<>}]+)/gi, "$1[REDACTED]")
    .replace(/((?:["']?authorization["']?\s*[:=]\s*["']?))(?:(?:Bearer|token|Basic)\s+)?[A-Za-z0-9._~+/=-]{6,}/gi, "$1[REDACTED]")
    .replace(/((?:["']?(?:github_?pat|github_?token|gh_?token|pat|auth_?token|access_?token|api_?key|token)["']?\s*[:=]\s*["']?))(?:[a-f0-9]{40})(?![A-Za-z0-9_])/gi, "$1[REDACTED_GH_TOKEN]")
    .replace(/((?:["']?(?:mistral_?(?:api_?)?key|groq_?(?:api_?)?key|gemini_?(?:api_?)?key|openrouter_?(?:api_?)?key|openai_?(?:api_?)?key|api_?key|api_?secret|secret_?key|client_?secret|private_?key|access_?token|auth_?token|bearer_?token|gh_?token|github_?token)["']?\s*[:=]\s*["']?))([A-Za-z0-9._~+/=-]{16,})/gi, "$1[REDACTED_SECRET]")
    .replace(/(https?:\/\/[^:/\s@]+:)([^@\s/]+)(@)/gi, "$1[REDACTED]$3")
    .replace(/(https?:\/\/)([^:/\s@]+)(@)/gi, "$1[REDACTED]$3")
    .replace(/([?&#](?:key|token|api_key|apikey|access_token|auth_token|github_token|pat|password|passphrase|x-goog-api-key|secret|client_secret|private_token)=)[^&#\s"'<>]+/gi, "$1[REDACTED]");

  if (Array.isArray(extraKnownSecrets) && extraKnownSecrets.length > 0) {
    const candidates = [];
    for (const secret of extraKnownSecrets) {
      const s = typeof secret === "string" ? secret.trim() : "";
      if (s && s.length >= 8) {
        candidates.push(s);
        try {
          const enc = encodeURIComponent(s);
          if (enc !== s && enc.length >= 8) candidates.push(enc);
        } catch {
          // ignorar secuencia Unicode inválida
        }
      }
    }
    candidates.sort((a, b) => b.length - a.length);
    for (const cand of candidates) {
      if (out.includes(cand)) {
        out = out.split(cand).join("[REDACTED_SECRET]");
      }
    }
  }

  return out;
}

const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "proxy-authorization",
  "x-api-key",
  "x-goog-api-key",
  "x-auth-token",
  "cookie",
  "set-cookie"
]);

const SENSITIVE_OBJECT_KEYS = new Set([
  "auth",
  "authorization",
  "password",
  "passphrase",
  "token",
  "apikey",
  "api_key",
  "access_token",
  "accesstoken",
  "refresh_token",
  "refreshtoken",
  "secret",
  "client_secret",
  "clientsecret",
  "private_key",
  "privatekey",
  "githubpat",
  "pat",
  "cookie",
  "set-cookie",
  "credentials"
]);

function scrubHeaderValue(value, extraKnownSecrets, depth = 0, seen = new WeakSet()) {
  if (typeof value === "string") {
    return redactSensitiveTokens(value, extraKnownSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => scrubHeaderValue(item, extraKnownSecrets, depth + 1, seen));
  }
  if (value && typeof value === "object") {
    return sanitizeErrorCause(value, extraKnownSecrets, depth + 1, seen);
  }
  return value;
}

function scrubSensitiveHeaders(headers, extraKnownSecrets = [], depth = 0, seen = new WeakSet()) {
  if (!headers || typeof headers !== "object") return headers;
  if (Array.isArray(headers)) {
    const cleanArr = [];
    for (const entry of headers) {
      if (Array.isArray(entry) && entry.length >= 2) {
        const k = String(entry[0]);
        if (SENSITIVE_HEADER_KEYS.has(k.toLowerCase())) continue;
        cleanArr.push([k, scrubHeaderValue(entry[1], extraKnownSecrets, depth, seen)]);
      }
    }
    return cleanArr;
  }
  if (typeof Headers !== "undefined" && headers instanceof Headers) {
    const clean = Object.create(null);
    headers.forEach((value, key) => {
      const lower = String(key).toLowerCase();
      if (!SENSITIVE_HEADER_KEYS.has(lower) && key !== "__proto__") {
        clean[key] = redactSensitiveTokens(value, extraKnownSecrets);
      }
    });
    return clean;
  }
  const clean = Object.create(null);
  for (const [key, value] of Object.entries(headers)) {
    if (key === "__proto__" || SENSITIVE_HEADER_KEYS.has(String(key).toLowerCase())) {
      continue;
    }
    clean[key] = scrubHeaderValue(value, extraKnownSecrets, depth, seen);
  }
  return clean;
}

function scrubPlainObject(obj, extraKnownSecrets, depth, seen) {
  const copy = Object.create(null);
  for (const [k, v] of Object.entries(obj)) {
    if (k === "__proto__") continue;
    const lowerKey = k.toLowerCase();
    if (lowerKey === "headers") {
      copy[k] = scrubSensitiveHeaders(v, extraKnownSecrets, depth + 1, seen);
    } else if (SENSITIVE_OBJECT_KEYS.has(lowerKey)) {
      copy[k] = "[REDACTED]";
    } else if (typeof v === "string") {
      copy[k] = redactSensitiveTokens(v, extraKnownSecrets);
    } else if (v && typeof v === "object") {
      copy[k] = sanitizeErrorCause(v, extraKnownSecrets, depth + 1, seen);
    } else {
      copy[k] = v;
    }
  }
  return copy;
}

/**
 * Elimina cabeceras sensibles (Authorization, API keys, cookies) y redacta secretos
 * en cadenas/causas anidadas antes de adjuntar `error.cause` en errores propagados.
 * @param {unknown} error
 * @param {Array<string>} [extraKnownSecrets=[]]
 * @param {number} [depth=0]
 * @param {WeakSet<object>} [seen=new WeakSet()]
 * @returns {unknown}
 */
export function sanitizeErrorCause(error, extraKnownSecrets = [], depth = 0, seen = new WeakSet()) {
  if (!error || typeof error !== "object") {
    return typeof error === "string" ? redactSensitiveTokens(error, extraKnownSecrets) : error;
  }
  if (seen.has(error) || depth > 4) {
    return undefined;
  }
  seen.add(error);

  if (Array.isArray(error)) {
    return error.map((item) => sanitizeErrorCause(item, extraKnownSecrets, depth + 1, seen));
  }

  if (error instanceof Error) {
    const safeMsg = redactSensitiveTokens(error.message || "", extraKnownSecrets);
    const safeErr = new Error(safeMsg);
    safeErr.name = error.name || "Error";
    if (error.status !== undefined) safeErr.status = error.status;
    if (error.httpStatus !== undefined) safeErr.httpStatus = error.httpStatus;
    if (error.code !== undefined) safeErr.code = error.code;
    if (error.isNetworkFailure !== undefined) safeErr.isNetworkFailure = error.isNetworkFailure;
    if (error.credentialRejected !== undefined) safeErr.credentialRejected = error.credentialRejected;
    if (error.retryAfterSeconds !== undefined) safeErr.retryAfterSeconds = error.retryAfterSeconds;
    if (typeof error.stack === "string") {
      safeErr.stack = redactSensitiveTokens(error.stack, extraKnownSecrets);
    }
    if (error.headers && typeof error.headers === "object") {
      safeErr.headers = scrubSensitiveHeaders(error.headers, extraKnownSecrets, depth + 1, seen);
    }
    if (error.request && typeof error.request === "object") {
      safeErr.request = scrubPlainObject(error.request, extraKnownSecrets, depth, seen);
    }
    if (error.config && typeof error.config === "object") {
      safeErr.config = scrubPlainObject(error.config, extraKnownSecrets, depth, seen);
    }
    if (error.response && typeof error.response === "object") {
      safeErr.response = sanitizeErrorCause(error.response, extraKnownSecrets, depth + 1, seen);
    }
    if (error.cause !== undefined) {
      safeErr.cause = sanitizeErrorCause(error.cause, extraKnownSecrets, depth + 1, seen);
    }
    return safeErr;
  }

  return scrubPlainObject(error, extraKnownSecrets, depth, seen);
}

/**
 * Formatea un mensaje de error seguro para mostrar en UI/DOM, redactando secretos conocidos.
 * @param {unknown} err
 * @param {Array<string>} [extraKnownSecrets=[]]
 * @param {string} [fallback="Ocurrió un error inesperado."]
 * @returns {string}
 */
export function formatSafeErrorMessage(err, extraKnownSecrets = [], fallback = "Ocurrió un error inesperado.") {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : err && typeof err === "object" && typeof (/** @type {any} */ (err).message) === "string"
          ? /** @type {any} */ (err).message
          : "";
  const safe = redactSensitiveTokens(raw, extraKnownSecrets).trim();
  return safe || fallback;
}

/**
 * Recolecta las credenciales activas en el dispositivo (IA + GitHub) para redacción defensiva
 * en prompts salientes, consola de vista previa y reportes de error.
 * @returns {string[]}
 */
export function collectActiveKnownSecrets() {
  const secrets = [];
  if (typeof window === "undefined") return secrets;
  const keyNames = [
    GITHUB_TOKEN_STORAGE_KEY,
    "ide.ai.key.gemini",
    "ide.ai.key.groq",
    "ide.ai.key.openrouter",
    "ide.ai.key.mistral"
  ];
  const seen = new Set();
  for (const storeName of ["localStorage", "sessionStorage"]) {
    try {
      const store = window[storeName];
      if (!store || typeof store.getItem !== "function") continue;
      for (const k of keyNames) {
        const val = store.getItem(k);
        const trimmed = typeof val === "string" ? val.trim() : "";
        if (trimmed.length >= 8 && !seen.has(trimmed)) {
          seen.add(trimmed);
          secrets.push(trimmed);
        }
      }
    } catch {
      // storage no disponible
    }
  }
  return secrets;
}

/**
 * Reinicia todo el estado de bloqueo y huellas rechazadas en memoria y almacenamiento
 * (útil para aislamiento entre suites de pruebas unitarias o cierre explícito).
 */
export function resetAuthSecurityState() {
  memoryLockoutFallback.clear();
  rejectedHashesByScope.clear();
  verifiedHashesByScope.clear();
  authQueueByScope.clear();
  for (const getStore of getBrowserStorageGetters()) {
    try {
      const store = getStore();
      if (!store) continue;
      const keysToRemove = [];
      if (typeof store.length === "number" && typeof store.key === "function") {
        for (let i = 0; i < store.length; i += 1) {
          const k = store.key(i);
          if (k && k.startsWith(LOCKOUT_STORAGE_PREFIX)) {
            keysToRemove.push(k);
          }
        }
      } else {
        for (const k of Object.keys(store)) {
          if (k && k.startsWith(LOCKOUT_STORAGE_PREFIX)) {
            keysToRemove.push(k);
          }
        }
        if (store.map instanceof Map) {
          for (const k of store.map.keys()) {
            if (k && k.startsWith(LOCKOUT_STORAGE_PREFIX)) {
              keysToRemove.push(k);
            }
          }
        }
      }
      for (const k of keysToRemove) {
        try {
          store.removeItem(k);
        } catch {
          // Ignorar fallo individual de borrado
        }
      }
    } catch {
      // Ignorar entorno restringido por storage independiente
    }
  }
}
