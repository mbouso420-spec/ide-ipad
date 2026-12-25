import {
  CONTROL_CHARS_RE,
  CREDENTIALS_UPDATED_EVENT,
  GITHUB_TOKEN_STORAGE_KEY,
  validateCredentialFormat
} from "../../security/credentialGuard.js";
import { saveCredentialsBackup } from "../../storage/workspaceDb.js";

const STORAGE_MODE_KEY = "ide.ai.storageMode";
const ACTIVE_PROVIDER_KEY = "ide.ai.provider";
const CUSTOM_MODEL_PREFIX = "ide.ai.model.";
const CUSTOM_MODEL_FLAG_PREFIX = "ide.ai.modelCustom.";
const CUSTOM_ENDPOINT_STORAGE_KEY = "ide.ai.custom.endpoint";
const KEY_PREFIX = "ide.ai.key.";
export const RATE_LIMIT_PREFIX = "ide.ai.rateLimit.";
export const LOCAL_USAGE_PREFIX = "ide.ai.localUsage.";
const GH_TOKEN_STORAGE_KEY = GITHUB_TOKEN_STORAGE_KEY;
const GH_REPOS_CACHE_KEY = "ide.github.reposCache";
const GH_USER_CACHE_KEY = "ide.github.userLogin";

const NON_BYTE_STRING_RE = /[^\x00-\xff]/;
const MAX_KEY_BUNDLE_JSON_BYTES = 1024 * 1024;

const AI_TEMP_STORAGE_KEY = "studio_ai_temp";
const AI_BUDGET_STORAGE_KEY = "studio_ai_budget";
const AI_THINKING_SPEED_STORAGE_KEY = "studio_ai_thinking_speed";

const DEFAULT_PROVIDER_MODELS = {
  gemini: "gemini-3-flash-preview",
  groq: "openai/gpt-oss-120b",
  openrouter: "openrouter/free",
  mistral: "codestral-latest",
  custom: "local-model"
};

const DEFAULT_PROVIDER_CADENCES = {
  gemini: "Límite por minuto (RPM/TPM) cada 60 s · cuota diaria (RPD) a medianoche PT",
  groq: "Tokens/min (TPM) cada 60 s · cuota diaria (RPD/TPD) cada 24 h (en vivo)",
  openrouter: "20 req/min · 50 RPD (<$10 créditos) o 1000 RPD (≥$10) · reset 00:00 UTC",
  mistral: "Requiere API key habilitada o créditos en console.mistral.ai (límites según plan)",
  custom: "Según tu servidor OpenAI-compatible (Ollama, LM Studio, vLLM, etc.)"
};

export const liveSyncedByProvider = new Map();
export const liveModelsByProvider = new Map();

const providerRuntime = {
  catalog: null,
  getProviderModels: null,
  isValidSavedModel: null
};

/**
 * Registra el catálogo vivo y reglas de validación de modelos desde `providers.js`
 * sin crear dependencias circulares entre submódulos.
 */
export function registerProviderRuntime({ catalog, getProviderModels, isValidSavedModel }) {
  providerRuntime.catalog = catalog || null;
  providerRuntime.getProviderModels = typeof getProviderModels === "function" ? getProviderModels : null;
  providerRuntime.isValidSavedModel = typeof isValidSavedModel === "function" ? isValidSavedModel : null;
}

export function isKnownProviderId(providerId) {
  if (Object.hasOwn(DEFAULT_PROVIDER_MODELS, providerId)) {
    return true;
  }
  return providerRuntime.catalog ? Object.hasOwn(providerRuntime.catalog, providerId) : false;
}

function getKnownProviderIds() {
  const ids = new Set(Object.keys(DEFAULT_PROVIDER_MODELS));
  if (providerRuntime.catalog) {
    for (const k of Object.keys(providerRuntime.catalog)) ids.add(k);
  }
  return Array.from(ids);
}

export function getProviderQuotaCadence(providerId) {
  if (providerRuntime.catalog && Object.hasOwn(providerRuntime.catalog, providerId)) {
    const provider = providerRuntime.catalog[providerId];
    return provider?.resetCadence || provider?.freeQuota || "";
  }
  return Object.hasOwn(DEFAULT_PROVIDER_CADENCES, providerId) ? DEFAULT_PROVIDER_CADENCES[providerId] : "";
}

function dispatchStudioWindowEvent(type, detail = undefined) {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    const evt =
      typeof CustomEvent === "function"
        ? detail === undefined
          ? new CustomEvent(type)
          : new CustomEvent(type, { detail })
        : detail === undefined
          ? { type }
          : { type, detail };
    window.dispatchEvent(evt);
  } catch {
    // Entorno sin soporte completo de eventos DOM
  }
}

export function getStorageArea(kind) {
  if (typeof window !== "undefined") {
    try {
      if (window[kind]) return window[kind];
    } catch {
      return null;
    }
  }
  try {
    return kind === "sessionStorage"
      ? typeof sessionStorage !== "undefined"
        ? sessionStorage
        : null
      : typeof localStorage !== "undefined"
        ? localStorage
        : null;
  } catch {
    return null;
  }
}

export function removeStorageKeyAcrossAreas(key) {
  try {
    getStorageArea("localStorage")?.removeItem(key);
    getStorageArea("sessionStorage")?.removeItem(key);
  } catch {
    // Entorno restringido
  }
}

export function notifyQuotaUpdated(providerId) {
  dispatchStudioWindowEvent("studio-quota-updated", { providerId });
}

export function getKeyStorageMode() {
  try {
    const local = getStorageArea("localStorage");
    const mode = local?.getItem(STORAGE_MODE_KEY);
    return mode === "session" ? "session" : "local";
  } catch {
    return "session";
  }
}

export function setKeyStorageMode(nextMode) {
  const normalizedMode = nextMode === "session" ? "session" : "local";
  try {
    const local = getStorageArea("localStorage");
    const session = getStorageArea("sessionStorage");
    local?.setItem(STORAGE_MODE_KEY, normalizedMode);
    const toSession = normalizedMode === "session";
    const toStore = toSession ? session : local;
    const fromStore = toSession ? local : session;

    const providerIds = getKnownProviderIds();
    const credentialKeys = [
      ...providerIds.map((id) => `${KEY_PREFIX}${id}`),
      ...providerIds.map((id) => `${RATE_LIMIT_PREFIX}${id}`),
      ...providerIds.map((id) => `${LOCAL_USAGE_PREFIX}${id}`),
      GH_TOKEN_STORAGE_KEY,
      GH_REPOS_CACHE_KEY,
      GH_USER_CACHE_KEY
    ];
    for (const k of credentialKeys) {
      const val = fromStore?.getItem(k);
      if (val) {
        toStore?.setItem(k, val);
      }
      fromStore?.removeItem(k);
      if (toSession) {
        local?.removeItem(k);
      }
    }
    let purgePromise = Promise.resolve();
    if (toSession) {
      liveSyncedByProvider.clear();
      purgePromise = Promise.resolve(saveCredentialsBackup("")).catch(() => {});
    }
    notifyCredentialsUpdated();
    return purgePromise;
  } catch {
    // Entorno restringido
    return Promise.resolve();
  }
}

function getGithubPatFromActiveMode() {
  const mode = getKeyStorageMode();
  if (mode === "session") {
    return getStorageArea("sessionStorage")?.getItem(GH_TOKEN_STORAGE_KEY) || "";
  }
  return (
    getStorageArea("localStorage")?.getItem(GH_TOKEN_STORAGE_KEY) ||
    getStorageArea("sessionStorage")?.getItem(GH_TOKEN_STORAGE_KEY) ||
    ""
  );
}

export function getApiKey(providerId) {
  if (!isKnownProviderId(providerId)) {
    return "";
  }
  const k = `${KEY_PREFIX}${providerId}`;
  try {
    if (getKeyStorageMode() === "session") {
      return getStorageArea("sessionStorage")?.getItem(k) || "";
    }
    return getStorageArea("sessionStorage")?.getItem(k) || getStorageArea("localStorage")?.getItem(k) || "";
  } catch {
    return "";
  }
}

export function notifyCredentialsUpdated() {
  dispatchStudioWindowEvent(CREDENTIALS_UPDATED_EVENT);
}

export function saveApiKey(providerId, apiKey) {
  if (!isKnownProviderId(providerId)) {
    return;
  }
  const k = `${KEY_PREFIX}${providerId}`;
  const raw = String(apiKey || "");
  if (CONTROL_CHARS_RE.test(raw) || NON_BYTE_STRING_RE.test(raw)) {
    return;
  }
  const trimmed = raw.trim();
  liveSyncedByProvider.delete(providerId);
  removeStorageKeyAcrossAreas(`${RATE_LIMIT_PREFIX}${providerId}`);
  removeStorageKeyAcrossAreas(`${LOCAL_USAGE_PREFIX}${providerId}`);
  if (providerId !== "openrouter") {
    liveModelsByProvider.delete(providerId);
  }
  try {
    const local = getStorageArea("localStorage");
    const session = getStorageArea("sessionStorage");
    local?.removeItem(k);
    session?.removeItem(k);
    if (trimmed) {
      const target = getKeyStorageMode() === "session" ? session : local;
      target?.setItem(k, trimmed);
    }
    notifyQuotaUpdated(providerId);
    notifyCredentialsUpdated();
  } catch {
    // Entorno restringido
  }
}

export function clearApiKey(providerId) {
  saveApiKey(providerId, "");
}

export function exportKeysBundle() {
  const bundle = {};
  for (const id of getKnownProviderIds()) {
    const val = getApiKey(id);
    if (val) {
      bundle[id] = val;
    }
  }
  try {
    const ghToken = getGithubPatFromActiveMode();
    if (ghToken) {
      bundle.githubPat = ghToken;
    }
    const currentProvider = getSavedProviderId();
    if (currentProvider) {
      bundle.activeProvider = currentProvider;
    }
  } catch {
    // Ignorar
  }
  return JSON.stringify(bundle);
}

export function getSyncCredentialsBackupPayload() {
  return getKeyStorageMode() === "session" || !hasStoredCredentials()
    ? ""
    : exportKeysBundle();
}

/**
 * Sincroniza de forma segura el respaldo persistente de credenciales en IndexedDB
 * (o lo borra si el modo activo es "session" o no quedan credenciales).
 */
export function syncCredentialsBackup() {
  try {
    return Promise.resolve(saveCredentialsBackup(getSyncCredentialsBackupPayload())).catch(() => {});
  } catch {
    // Entorno restringido o sin soporte de IndexedDB
    return Promise.resolve();
  }
}

function isValidImportedSecretString(raw) {
  if (typeof raw !== "string" || CONTROL_CHARS_RE.test(raw) || NON_BYTE_STRING_RE.test(raw)) {
    return false;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 && trimmed.length <= 512 && !/\s/.test(trimmed);
}

export function importKeysBundle(rawJson, options = null) {
  if (typeof rawJson !== "string" || rawJson.length > MAX_KEY_BUNDLE_JSON_BYTES) {
    throw new Error("Formato de claves inválido.");
  }
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error("Formato de claves inválido.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Formato de claves inválido.");
  }
  if (Array.isArray(parsed)) {
    return 0;
  }

  const recordRejected = (provider, reason, code = "ERR_INVALID_FORMAT") => {
    const entry = { provider, reason, code };
    if (Array.isArray(options?.rejected)) {
      options.rejected.push(entry);
    }
    if (typeof options?.onRejected === "function") {
      options.onRejected(entry);
    }
  };

  let count = 0;
  for (const id of getKnownProviderIds()) {
    if (!Object.hasOwn(parsed, id)) continue;
    const rawVal = parsed[id];
    if (typeof rawVal !== "string" || !rawVal.trim()) continue;
    if (!isValidImportedSecretString(rawVal)) {
      recordRejected(id, "La credencial contiene caracteres de control, espacios o excede la longitud permitida.");
      continue;
    }
    const fmt = validateCredentialFormat(id, rawVal);
    if (!fmt.valid) {
      recordRejected(id, fmt.reason || "Formato de API Key inválido.", fmt.code || "ERR_INVALID_FORMAT");
      continue;
    }
    saveApiKey(id, fmt.clean || rawVal.trim());
    count += 1;
  }

  const ghVal =
    (Object.hasOwn(parsed, "githubPat") && parsed.githubPat) ||
    (Object.hasOwn(parsed, "github") && parsed.github) ||
    (Object.hasOwn(parsed, "ghToken") && parsed.ghToken) ||
    (Object.hasOwn(parsed, "token") && parsed.token) ||
    null;
  if (typeof ghVal === "string" && ghVal.trim()) {
    if (!isValidImportedSecretString(ghVal)) {
      recordRejected("github", "El token de GitHub contiene caracteres de control, espacios o excede la longitud permitida.");
    } else {
      const fmt = validateCredentialFormat("github", ghVal);
      if (!fmt.valid) {
        recordRejected("github", fmt.reason || "Formato de token de GitHub inválido.", fmt.code || "ERR_INVALID_FORMAT");
      } else {
        try {
          const cleanPat = fmt.clean || ghVal.trim();
          const local = getStorageArea("localStorage");
          const session = getStorageArea("sessionStorage");
          local?.removeItem(GH_TOKEN_STORAGE_KEY);
          session?.removeItem(GH_TOKEN_STORAGE_KEY);
          local?.removeItem(GH_REPOS_CACHE_KEY);
          session?.removeItem(GH_REPOS_CACHE_KEY);
          local?.removeItem(GH_USER_CACHE_KEY);
          session?.removeItem(GH_USER_CACHE_KEY);
          const target = getKeyStorageMode() === "session" ? session : local;
          target?.setItem(GH_TOKEN_STORAGE_KEY, cleanPat);
          count += 1;
        } catch {
          // Ignorar
        }
      }
    }
  }
  if (typeof parsed.activeProvider === "string" && isKnownProviderId(parsed.activeProvider)) {
    saveProviderId(parsed.activeProvider);
  }
  if (count > 0) {
    notifyCredentialsUpdated();
  }
  return count;
}

export function hasStoredCredentials() {
  try {
    for (const id of getKnownProviderIds()) {
      if (getApiKey(id)) return true;
    }
    const ghToken = getGithubPatFromActiveMode();
    return Boolean(ghToken && ghToken.trim());
  } catch {
    return false;
  }
}

export function getSavedProviderId() {
  try {
    const local = getStorageArea("localStorage");
    const saved = local?.getItem(ACTIVE_PROVIDER_KEY);
    if (saved && isKnownProviderId(saved)) {
      return saved;
    }
    if (saved) {
      local?.setItem(ACTIVE_PROVIDER_KEY, "gemini");
    }
    return "gemini";
  } catch {
    return "gemini";
  }
}

export function saveProviderId(providerId) {
  if (!isKnownProviderId(providerId)) return;
  try {
    getStorageArea("localStorage")?.setItem(ACTIVE_PROVIDER_KEY, providerId);
  } catch {
    // Ignorar
  }
}

export function getSavedModel(providerId) {
  const targetId = isKnownProviderId(providerId) ? providerId : "gemini";
  const runtimeModels = providerRuntime.getProviderModels?.(targetId);
  const catalogDefault = providerRuntime.catalog?.[targetId]?.models?.[0]?.id;
  const fallbackModel = runtimeModels?.[0]?.id || catalogDefault || DEFAULT_PROVIDER_MODELS[targetId];
  try {
    const local = getStorageArea("localStorage");
    const saved = local?.getItem(`${CUSTOM_MODEL_PREFIX}${targetId}`);
    if (saved) {
      if (providerRuntime.isValidSavedModel && !providerRuntime.isValidSavedModel(targetId, saved)) {
        local?.setItem(`${CUSTOM_MODEL_PREFIX}${targetId}`, fallbackModel);
        return fallbackModel;
      }
      return saved;
    }
    return fallbackModel;
  } catch {
    return fallbackModel;
  }
}

export function saveModel(providerId, modelId, options = null) {
  if (!isKnownProviderId(providerId)) return;
  try {
    const clean = String(modelId || "").trim();
    const local = getStorageArea("localStorage");
    local?.setItem(`${CUSTOM_MODEL_PREFIX}${providerId}`, clean);
    if (options && typeof options.custom === "boolean") {
      if (options.custom && clean) {
        local?.setItem(`${CUSTOM_MODEL_FLAG_PREFIX}${providerId}`, "1");
      } else {
        local?.removeItem(`${CUSTOM_MODEL_FLAG_PREFIX}${providerId}`);
      }
    }
  } catch {
    // Ignorar
  }
}

export function isCustomModel(providerId, modelId = "") {
  if (!isKnownProviderId(providerId)) return false;
  try {
    const local = getStorageArea("localStorage");
    if (local?.getItem(`${CUSTOM_MODEL_FLAG_PREFIX}${providerId}`) !== "1") {
      return false;
    }
    if (!modelId) return true;
    return (local?.getItem(`${CUSTOM_MODEL_PREFIX}${providerId}`) || "").trim() === String(modelId).trim();
  } catch {
    return false;
  }
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

function isBlockedMetadataHost(hostname) {
  const lower = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (lower === "169.254.169.254" || lower.startsWith("169.254.")) return true;
  if (lower === "metadata.google.internal" || lower === "0.0.0.0") return true;
  return false;
}

export function isLoopbackEndpointUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || "").trim());
    return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Valida y normaliza una URL base OpenAI-compatible (Ollama, LM Studio, vLLM o endpoint HTTPS propio).
 * Permite HTTP únicamente hacia loopback local (localhost, 127.0.0.1, ::1) y exige HTTPS para hosts remotos.
 * @param {string} rawUrl
 * @returns {{ valid: boolean, normalized: string, isLoopback: boolean, reason?: string }}
 */
export function validateCustomOpenAiBaseUrl(rawUrl) {
  const raw = String(rawUrl || "").trim();
  if (!raw) {
    return { valid: false, normalized: "", isLoopback: false, reason: "Ingresá la URL base del servidor (ej. http://localhost:11434/v1)." };
  }
  if (CONTROL_CHARS_RE.test(raw) || /\s/.test(raw)) {
    return { valid: false, normalized: "", isLoopback: false, reason: "La URL contiene espacios o caracteres de control inválidos." };
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return { valid: false, normalized: "", isLoopback: false, reason: "La URL base del servidor no es válida." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, normalized: "", isLoopback: false, reason: "No incluyas usuario ni contraseña en la URL." };
  }
  if (parsed.search || parsed.hash) {
    return { valid: false, normalized: "", isLoopback: false, reason: "La URL base no debe incluir parámetros de consulta ni fragmentos." };
  }
  if (isBlockedMetadataHost(parsed.hostname)) {
    return { valid: false, normalized: "", isLoopback: false, reason: "Host de red restringido por seguridad." };
  }
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  if (parsed.protocol === "http:" && !isLoopback) {
    return { valid: false, normalized: "", isLoopback: false, reason: "Solo se permite HTTP en localhost/127.0.0.1. Para servidores remotos usá HTTPS." };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { valid: false, normalized: "", isLoopback: false, reason: "Protocolo inválido: usá HTTPS (o HTTP para localhost)." };
  }
  let cleanPath = parsed.pathname.replace(/\/+$/, "");
  cleanPath = cleanPath.replace(/\/chat\/completions$/i, "");
  const normalized = `${parsed.origin}${cleanPath}`;
  return { valid: true, normalized, isLoopback };
}

export function getCustomOpenAiEndpoint() {
  try {
    const raw = getStorageArea("localStorage")?.getItem(CUSTOM_ENDPOINT_STORAGE_KEY) || "";
    if (!raw) return "";
    const check = validateCustomOpenAiBaseUrl(raw);
    return check.valid ? check.normalized : "";
  } catch {
    return "";
  }
}

export function setCustomOpenAiEndpoint(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  const local = getStorageArea("localStorage");
  if (!trimmed) {
    try {
      local?.removeItem(CUSTOM_ENDPOINT_STORAGE_KEY);
    } catch {
      // entorno restringido
    }
    return { valid: true, normalized: "", isLoopback: false };
  }
  const check = validateCustomOpenAiBaseUrl(trimmed);
  if (check.valid) {
    try {
      local?.setItem(CUSTOM_ENDPOINT_STORAGE_KEY, check.normalized);
    } catch {
      // entorno restringido
    }
  }
  return check;
}

export function getAiThinkingSpeed() {
  try {
    const val = getStorageArea("localStorage")?.getItem(AI_THINKING_SPEED_STORAGE_KEY);
    if (val === "baja" || val === "media" || val === "alta") return val;
  } catch (_) { /* entorno restringido */ }
  return "media";
}

export function setAiThinkingSpeed(speed) {
  try {
    getStorageArea("localStorage")?.setItem(AI_THINKING_SPEED_STORAGE_KEY, String(speed));
  } catch (_) { /* entorno restringido */ }
}

export function getThinkingBudget(speed = getAiThinkingSpeed()) {
  switch (speed) {
    case "baja":
      return 1024;
    case "alta":
      return 16384;
    case "media":
    default:
      return 4096;
  }
}

export function getAiTemperature() {
  try {
    const val = parseFloat(getStorageArea("localStorage")?.getItem(AI_TEMP_STORAGE_KEY));
    if (!isNaN(val) && val >= 0 && val <= 2) return val;
  } catch (_) { /* entorno restringido */ }
  return 0.25;
}

export function setAiTemperature(temp) {
  try {
    getStorageArea("localStorage")?.setItem(AI_TEMP_STORAGE_KEY, String(temp));
  } catch (_) { /* entorno restringido */ }
}

export function getAiContextBudget() {
  try {
    const val = getStorageArea("localStorage")?.getItem(AI_BUDGET_STORAGE_KEY);
    if (val === "compact") return 8000;
    if (val === "large") return 40000;
  } catch (_) { /* entorno restringido */ }
  return 16000;
}

export function setAiContextBudget(mode) {
  try {
    getStorageArea("localStorage")?.setItem(AI_BUDGET_STORAGE_KEY, String(mode));
  } catch (_) { /* entorno restringido */ }
}
