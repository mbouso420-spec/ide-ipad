/**
 * Núcleo de IndexedDB, validación de rutas, metadatos de archivos, canal BroadcastChannel y respaldo de credenciales.
 */

import {
  FLAT_BASE64_RE,
  FORBIDDEN_PATH_SEGMENTS,
  PROTOTYPE_POLLUTION_SEGMENTS,
  base64ToBytes,
  bytesToBase64
} from "../../utils/encoding.js";
import { readStoredValue, saveStoredValue } from "../../utils/storage.js";

const DB_NAME = "studio_ide_db";
const DB_VERSION = 2;
export const STORE_PROJECTS = "projects";
export const STORE_FILES = "files";
export const STORE_CRYPTO_KEYS = "crypto_keys";
export const STORE_SECURE_BACKUPS = "secure_backups";
const ACTIVE_PROJECT_KEY = "ide.workspace.activeProjectId";

export const SEED_PROJECT_ID = "espacio-local";
export const MAX_STORED_CHAT_TURNS = 40;
export const MAX_GIST_RESTORE_ENTRY_BYTES = 5 * 1024 * 1024;

const MAX_USER_PATH_LENGTH = 1024;
export const UNSAFE_UNICODE_CONTROL_CHARS_RE = /[\u0080-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/;
const INVALID_PATH_CHARS = /[:*?"<>|\u0000-\u001f\u007f]/;
const INVALID_REMOTE_CONTROL_CHARS = UNSAFE_UNICODE_CONTROL_CHARS_RE;

/**
 * Solicita almacenamiento persistente al navegador (evita el borrado automático tras 7 días en Safari iPadOS).
 */
export async function requestPersistentStorage() {
  try {
    if (navigator.storage && typeof navigator.storage.persist === "function") {
      await navigator.storage.persist();
    }
  } catch {
    // Entornos sin permiso explícito continúan operando con IndexedDB estándar
  }
}

/**
 * Infiere lenguaje de CodeMirror, etiqueta corta e icono Lucide a partir del nombre o ruta del archivo.
 * @param {string} path
 */
export function inferFileMeta(path) {
  const baseName = String(path || "").split("/").pop().toLowerCase();
  const ext = baseName.includes(".") ? baseName.split(".").pop() : "";

  switch (ext) {
    case "cpp":
    case "cc":
    case "cxx":
    case "hpp":
    case "hh":
      return { lang: "cpp", badge: "C++", icon: "fileCode" };
    case "c":
    case "h":
      return { lang: "c", badge: "C", icon: "fileCode" };
    case "rs":
      return { lang: "rust", badge: "RS", icon: "fileCode" };
    case "go":
      return { lang: "go", badge: "GO", icon: "fileCode" };
    case "html":
    case "htm":
      return { lang: "html", badge: "HTML", icon: "fileText" };
    case "css":
      return { lang: "css", badge: "CSS", icon: "fileCode" };
    case "sql":
      return { lang: "sql", badge: "SQL", icon: "database" };
    case "py":
    case "pyw":
      return { lang: "python", badge: "PY", icon: "fileCode" };
    case "md":
    case "markdown":
      return { lang: "markdown", badge: "MD", icon: "fileText" };
    case "java":
      return { lang: "java", badge: "JAVA", icon: "fileCode" };
    case "cs":
      return { lang: "csharp", badge: "C#", icon: "fileCode" };
    case "ts":
      return { lang: "ts", badge: "TS", icon: "fileCode" };
    case "js":
    case "mjs":
    case "cjs":
    case "jsx":
    case "tsx":
      return { lang: "js", badge: ext.toUpperCase(), icon: "fileCode" };
    case "json":
      return { lang: "json", badge: "JSON", icon: "fileCode" };
    case "png":
    case "jpg":
    case "jpeg":
    case "gif":
    case "webp":
    case "avif":
    case "ico":
    case "bmp":
      return { lang: "image", badge: ext.slice(0, 4).toUpperCase(), icon: "image" };
    default:
      return { lang: "text", badge: ext ? ext.slice(0, 4).toUpperCase() : "TXT", icon: "fileText" };
  }
}

/**
 * Normaliza una ruta del proyecto: barras unificadas, sin barras al inicio/fin
 * y con los segmentos "." y ".." resueltos (nunca sale de la raíz del proyecto).
 */
export function normalizePath(rawPath) {
  const unified = String(rawPath || "")
    .trim()
    .replace(/\\/g, "/");
  const stack = [];
  for (const segment of unified.split("/")) {
    const part = segment.trim();
    if (!part || part === ".") continue;
    if (part === "..") {
      stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack.join("/");
}

/**
 * Valida una ruta escrita por el usuario (crear, renombrar, importar).
 * Devuelve la ruta normalizada o lanza un Error con un mensaje claro en español.
 */
export function validateUserPath(rawPath) {
  const rawStr = String(rawPath || "");
  const rawBadChar = rawStr.match(INVALID_PATH_CHARS);
  if (rawBadChar) {
    const code = rawBadChar[0].charCodeAt(0);
    const shown = code < 32 || code === 127 ? "caracteres de control" : `"${rawBadChar[0]}"`;
    throw new Error(`El nombre no puede contener ${shown}. Evitá : * ? " < > |`);
  }
  if (UNSAFE_UNICODE_CONTROL_CHARS_RE.test(rawStr)) {
    throw new Error("El nombre no puede contener caracteres de control Unicode ni direccionales ocultos.");
  }

  const raw = rawStr.trim();
  if (!raw) {
    throw new Error("Escribí un nombre válido.");
  }
  if (raw.length > MAX_USER_PATH_LENGTH) {
    throw new Error(`La ruta completa no puede superar los ${MAX_USER_PATH_LENGTH} caracteres.`);
  }
  if (raw.includes("::") || /[/\\]{2,}/.test(raw)) {
    throw new Error('El nombre no puede contener barras consecutivas "//" ni "::".');
  }
  const rawSegments = raw.split(/[/\\]/);
  for (const seg of rawSegments) {
    const trimmedSeg = seg.trim();
    if (seg !== "" && !trimmedSeg) {
      throw new Error("El nombre no puede contener carpetas o segmentos vacíos.");
    }
    if (trimmedSeg === "." || trimmedSeg === "..") {
      throw new Error('El nombre no puede contener referencias relativas "." o "..".');
    }
    if (PROTOTYPE_POLLUTION_SEGMENTS.has(trimmedSeg)) {
      throw new Error(`El nombre reservado "${trimmedSeg}" no está permitido.`);
    }
    if (seg.length > 255) {
      throw new Error("El nombre de archivo o carpeta no puede superar los 255 caracteres.");
    }
  }

  const clean = normalizePath(raw);
  if (!clean) {
    throw new Error("Escribí un nombre válido.");
  }
  if (clean.length > MAX_USER_PATH_LENGTH) {
    throw new Error(`La ruta completa no puede superar los ${MAX_USER_PATH_LENGTH} caracteres.`);
  }
  return clean;
}

/**
 * Sanea una ruta entrante proveniente de APIs remotas (GitHub Trees/Compare/Gists),
 * rechazando traversal `..`, nombres reservados de prototipo y caracteres de control o inválidos.
 * @param {string} rawPath
 * @returns {string}
 */
export function sanitizeRemoteRepoPath(rawPath) {
  if (typeof rawPath !== "string") return "";
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.length > MAX_USER_PATH_LENGTH || /[/\\]{2,}/.test(trimmed)) return "";
  const raw = trimmed.replace(/\\/g, "/").replace(/^\//, "");
  if (
    !raw ||
    raw.length > MAX_USER_PATH_LENGTH ||
    raw.includes("::") ||
    /^[A-Za-z]:\//.test(raw) ||
    INVALID_PATH_CHARS.test(raw) ||
    INVALID_REMOTE_CONTROL_CHARS.test(raw)
  ) {
    return "";
  }
  const segs = raw.split("/");
  if (segs.some((s) => !s || s.trim() !== s || FORBIDDEN_PATH_SEGMENTS.has(s) || s.length > 255)) {
    return "";
  }
  return segs.join("/");
}

export function makeFileKey(projectId, path) {
  return `${projectId}::${path}`;
}

export function createFolderRecord(projectId, path, now = Date.now()) {
  return {
    key: makeFileKey(projectId, path),
    projectId,
    path,
    isFolder: true,
    content: "",
    baseContent: "",
    contentLoaded: true,
    deleted: false,
    updatedAt: now
  };
}

let dbPromise = null;

function openDb() {
  if (dbPromise) {
    return dbPromise;
  }

  dbPromise = new Promise((resolve, reject) => {
    const idb = typeof indexedDB !== "undefined" ? indexedDB : (typeof window !== "undefined" ? window.indexedDB : null);
    if (!idb) {
      dbPromise = null;
      return reject(new Error("IndexedDB no está disponible en este entorno."));
    }
    let req;
    try {
      req = idb.open(DB_NAME, DB_VERSION);
    } catch (err) {
      dbPromise = null;
      return reject(err);
    }

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
        db.createObjectStore(STORE_PROJECTS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        const fileStore = db.createObjectStore(STORE_FILES, { keyPath: "key" });
        fileStore.createIndex("byProject", "projectId", { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_CRYPTO_KEYS)) {
        db.createObjectStore(STORE_CRYPTO_KEYS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_SECURE_BACKUPS)) {
        db.createObjectStore(STORE_SECURE_BACKUPS, { keyPath: "id" });
      }
    };

    let blockTimer = null;
    let timedOut = false;
    const clearBlockTimer = () => {
      if (blockTimer !== null) {
        clearTimeout(blockTimer);
        blockTimer = null;
      }
    };

    req.onblocked = () => {
      if (blockTimer !== null || timedOut) return;
      blockTimer = setTimeout(() => {
        timedOut = true;
        blockTimer = null;
        dbPromise = null;
        reject(new Error("IndexedDB bloqueada por otra pestaña abierta. Cerrá las demás pestañas o recargá la página."));
      }, 5000);
    };

    req.onsuccess = () => {
      clearBlockTimer();
      const db = req.result;
      if (timedOut) {
        try { db.close(); } catch (_) {}
        return;
      }
      db.onclose = () => {
        dbPromise = null;
      };
      db.onversionchange = () => {
        try { db.close(); } catch (_) {}
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      clearBlockTimer();
      if (timedOut) return;
      dbPromise = null;
      reject(req.error || new Error("No se pudo abrir IndexedDB."));
    };
  });

  return dbPromise;
}

export function getSavedActiveProjectId() {
  return readStoredValue(ACTIVE_PROJECT_KEY, SEED_PROJECT_ID) || SEED_PROJECT_ID;
}

export function setSavedActiveProjectId(projectId) {
  saveStoredValue(ACTIVE_PROJECT_KEY, projectId);
}

let syncChannel = null;
function getSyncChannel() {
  if (!syncChannel && typeof BroadcastChannel !== "undefined") {
    try {
      syncChannel = new BroadcastChannel("studio_ide_workspace_sync");
      syncChannel.unref?.();
    } catch (_) {}
  }
  return syncChannel;
}

export function closeWorkspaceBroadcast() {
  if (syncChannel) {
    try {
      syncChannel.close();
    } catch (_) {}
    syncChannel = null;
  }
}

export function broadcastWorkspaceChange(event) {
  const channel = getSyncChannel();
  if (channel && event) {
    try {
      channel.postMessage(event);
    } catch (_) {}
  }
}

export function onWorkspaceBroadcast(listener) {
  const channel = getSyncChannel();
  if (!channel || typeof listener !== "function") return () => {};
  const handler = (ev) => {
    if (ev && ev.data) {
      listener(ev.data);
    }
  };
  channel.addEventListener("message", handler);
  return () => {
    try {
      channel.removeEventListener("message", handler);
    } catch (_) {}
  };
}

export function resolveEntryBaselineBase64(entry) {
  if (!entry) return null;
  if (Object.prototype.hasOwnProperty.call(entry, "baseBase64")) {
    return entry.baseBase64 ?? null;
  }
  return entry.trackedInGithub && entry.isBinary ? (entry.base64 ?? null) : null;
}

export function resolveTxError(ev, tx, fallbackMsg = "Error en transacción de IndexedDB.") {
  return tx?.error || ev?.target?.error || new Error(fallbackMsg);
}

function isRecoverableIdbConnectionError(err) {
  if (!err) return false;
  const name = String(err.name || "");
  const message = String(err.message || "");
  if (name === "InvalidStateError" || name === "UnknownError") return true;
  return /connection.*(?:lost|closed|closing)|database.*(?:closed|closing|deleted)|backing store/i.test(
    message
  );
}

/**
 * Abre una transacción de IndexedDB y ejecuta `setupFn(tx)` sincrónicamente en el mismo turno
 * (evitando auto-commit en Safari/WebKit). Si la conexión en caché se cerró o Safari/iPadOS
 * recicló el daemon de IndexedDB en segundo plano, reabre la base y reintenta una vez automáticamente.
 * @template T
 * @param {string|string[]} stores
 * @param {"readonly"|"readwrite"} mode
 * @param {(tx: IDBTransaction) => Promise<T>|T} setupFn
 * @returns {Promise<T>}
 */
export async function openDbTransaction(stores, mode, setupFn) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const db = await openDb();
    try {
      const tx = db.transaction(stores, mode);
      return await setupFn(tx);
    } catch (err) {
      if (attempt === 0 && isRecoverableIdbConnectionError(err)) {
        dbPromise = null;
        continue;
      }
      throw err;
    }
  }
  throw new Error("No se pudo abrir la transacción de IndexedDB.");
}

export function getRecord(storeName, key) {
  return openDbTransaction(
    storeName,
    "readonly",
    (tx) =>
      new Promise((resolve, reject) => {
        const req = tx.objectStore(storeName).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = (ev) => reject(resolveTxError(ev, tx, "Error leyendo registro en IndexedDB."));
        tx.onerror = (ev) => reject(resolveTxError(ev, tx, "La transacción getRecord falló."));
        tx.onabort = (ev) => reject(resolveTxError(ev, tx, "La transacción getRecord se canceló."));
      })
  );
}

export function putRecord(storeName, value) {
  return openDbTransaction(
    storeName,
    "readwrite",
    (tx) =>
      new Promise((resolve, reject) => {
        tx.objectStore(storeName).put(value);
        tx.oncomplete = () => resolve();
        tx.onerror = (ev) => reject(resolveTxError(ev, tx, "La transacción putRecord falló."));
        tx.onabort = (ev) => reject(resolveTxError(ev, tx, "La transacción putRecord se canceló."));
      })
  );
}

function deleteRecord(storeName, key) {
  return openDbTransaction(
    storeName,
    "readwrite",
    (tx) =>
      new Promise((resolve, reject) => {
        tx.objectStore(storeName).delete(key);
        tx.oncomplete = () => resolve();
        tx.onerror = (ev) => reject(resolveTxError(ev, tx, "La transacción deleteRecord falló."));
        tx.onabort = (ev) => reject(resolveTxError(ev, tx, "La transacción deleteRecord se canceló."));
      })
  );
}

export function isValidBase64String(raw) {
  if (typeof raw !== "string") return false;
  const compact = raw.replace(/\s+/g, "");
  if (compact.length % 4 !== 0) return false;
  if (compact.length === 0) return true;
  return FLAT_BASE64_RE.test(compact);
}

const CREDENTIALS_BACKUP_ID = "credentials";
const CREDENTIALS_CRYPTO_KEY_ID = "credentials-backup-key";
const CREDENTIALS_ENC_VERSION = "aes-gcm-v1";
const CREDENTIALS_IV_BYTES = 12;

let credentialsBackupChain = Promise.resolve();

function getCredentialsCrypto() {
  const api = typeof globalThis !== "undefined" ? globalThis.crypto : null;
  if (api?.subtle && typeof api.getRandomValues === "function") {
    return api;
  }
  return null;
}

async function generateCredentialsKey(cryptoApi) {
  return cryptoApi.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

async function getCredentialsCryptoKeyCandidate(cryptoApi) {
  const existing = await getRecord(STORE_CRYPTO_KEYS, CREDENTIALS_CRYPTO_KEY_ID);
  if (existing && existing.key) {
    return { key: existing.key, isNew: false };
  }
  const key = await generateCredentialsKey(cryptoApi);
  return { key, isNew: true };
}

function commitCredentialsBackupRecord(record, cryptoKeyToStore = null) {
  const legacyKey = makeFileKey("__system__", "credentials");
  const stores = cryptoKeyToStore
    ? [STORE_CRYPTO_KEYS, STORE_SECURE_BACKUPS, STORE_FILES]
    : [STORE_SECURE_BACKUPS, STORE_FILES];
  return openDbTransaction(
    stores,
    "readwrite",
    (tx) =>
      new Promise((resolve, reject) => {
        if (cryptoKeyToStore) {
          tx.objectStore(STORE_CRYPTO_KEYS).put({
            id: CREDENTIALS_CRYPTO_KEY_ID,
            key: cryptoKeyToStore,
            updatedAt: Date.now()
          });
        }
        tx.objectStore(STORE_SECURE_BACKUPS).put(record);
        tx.objectStore(STORE_FILES).delete(legacyKey);
        tx.oncomplete = () => resolve();
        tx.onerror = (ev) => reject(resolveTxError(ev, tx, "La transacción commitCredentialsBackup falló."));
        tx.onabort = (ev) => reject(resolveTxError(ev, tx, "La transacción commitCredentialsBackup se canceló."));
      })
  );
}

function deleteAllCredentialsBackups() {
  const legacyKey = makeFileKey("__system__", "credentials");
  return openDbTransaction(
    [STORE_SECURE_BACKUPS, STORE_FILES],
    "readwrite",
    (tx) =>
      new Promise((resolve, reject) => {
        tx.objectStore(STORE_SECURE_BACKUPS).delete(CREDENTIALS_BACKUP_ID);
        tx.objectStore(STORE_FILES).delete(legacyKey);
        tx.oncomplete = () => resolve();
        tx.onerror = (ev) => reject(resolveTxError(ev, tx, "La transacción deleteCredentialsBackup falló."));
        tx.onabort = (ev) => reject(resolveTxError(ev, tx, "La transacción deleteCredentialsBackup se canceló."));
      })
  );
}

async function writeEncryptedBackup(rawJson) {
  const valueStr = String(rawJson);
  const cryptoApi = getCredentialsCrypto();
  if (!cryptoApi) {
    throw new Error("WebCrypto no disponible: no se respaldaron credenciales en texto plano.");
  }
  const plainBytes = new TextEncoder().encode(valueStr);
  try {
    let { key, isNew } = await getCredentialsCryptoKeyCandidate(cryptoApi);
    let iv = cryptoApi.getRandomValues(new Uint8Array(CREDENTIALS_IV_BYTES));
    let cipherBuffer;
    try {
      cipherBuffer = await cryptoApi.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        plainBytes
      );
    } catch {
      // Generar clave candidata en memoria sin sobrescribir CREDENTIALS_CRYPTO_KEY_ID antes del commit atómico.
      key = await generateCredentialsKey(cryptoApi);
      isNew = true;
      iv = cryptoApi.getRandomValues(new Uint8Array(CREDENTIALS_IV_BYTES));
      cipherBuffer = await cryptoApi.subtle.encrypt(
        { name: "AES-GCM", iv },
        key,
        plainBytes
      );
    }
    await commitCredentialsBackupRecord(
      {
        id: CREDENTIALS_BACKUP_ID,
        enc: CREDENTIALS_ENC_VERSION,
        iv: bytesToBase64(iv),
        ct: bytesToBase64(new Uint8Array(cipherBuffer)),
        updatedAt: Date.now()
      },
      isNew ? key : null
    );
  } finally {
    plainBytes.fill(0);
  }
}

async function decryptSecureBackupRecord(record) {
  const cryptoApi = getCredentialsCrypto();
  if (!cryptoApi) return "";
  const keyRecord = await getRecord(STORE_CRYPTO_KEYS, CREDENTIALS_CRYPTO_KEY_ID);
  if (!keyRecord?.key) return "";
  const iv = base64ToBytes(record.iv, { strict: true });
  const ct = base64ToBytes(record.ct, { strict: true });
  if (iv.length !== CREDENTIALS_IV_BYTES || ct.length < 16) return "";
  const plainBuffer = await cryptoApi.subtle.decrypt(
    { name: "AES-GCM", iv },
    keyRecord.key,
    ct
  );
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(plainBuffer);
  } finally {
    new Uint8Array(plainBuffer).fill(0);
  }
}

/**
 * Guarda un respaldo persistente de las credenciales (claves IA y token GitHub) en IndexedDB
 * cifrado con AES-GCM 256 mediante una CryptoKey no exportable.
 * Nunca degrada silenciosamente a texto plano en `STORE_SECURE_BACKUPS` y rota la clave de forma
 * atómica junto con el registro cifrado para evitar dejar backups previos ilegibles.
 * @param {string} rawJson
 */
export function saveCredentialsBackup(rawJson) {
  const run = async () => {
    try {
      if (!rawJson) {
        await deleteAllCredentialsBackups();
        return;
      }
      await writeEncryptedBackup(rawJson);
    } catch (err) {
      if (typeof console !== "undefined" && typeof console.warn === "function") {
        console.warn("[dbCore] No se pudo guardar el respaldo cifrado de credenciales:", err?.message || "error");
      }
    }
  };
  const op = credentialsBackupChain.then(run, run);
  credentialsBackupChain = op.catch(() => {});
  return op;
}

/**
 * Lee el respaldo persistente de credenciales desde IndexedDB (esperando cualquier escritura/purgado pendiente).
 * Mantiene compatibilidad de lectura con respaldos heredados en texto plano y los migra a cifrado cuando WebCrypto está disponible.
 * @returns {Promise<string>}
 */
export async function readCredentialsBackup() {
  try {
    await credentialsBackupChain.catch(() => {});
    const secureRecord = await getRecord(STORE_SECURE_BACKUPS, CREDENTIALS_BACKUP_ID);
    if (secureRecord) {
      if (
        secureRecord.enc === CREDENTIALS_ENC_VERSION &&
        typeof secureRecord.iv === "string" &&
        typeof secureRecord.ct === "string"
      ) {
        return await decryptSecureBackupRecord(secureRecord);
      }
      if (typeof secureRecord.content === "string") {
        const legacyPlaintext = secureRecord.content;
        if (legacyPlaintext && getCredentialsCrypto()) {
          const migrateSecureOp = credentialsBackupChain.then(async () => {
            try {
              const latest = await getRecord(STORE_SECURE_BACKUPS, CREDENTIALS_BACKUP_ID);
              if (latest && latest.enc !== CREDENTIALS_ENC_VERSION && typeof latest.content === "string") {
                await writeEncryptedBackup(latest.content);
              }
            } catch {
              // Conservar lectura retrocompatible si falla la migración cifrada
            }
          });
          credentialsBackupChain = migrateSecureOp.catch(() => {});
          await migrateSecureOp;
        }
        return legacyPlaintext;
      }
      return "";
    }

    const legacyKey = makeFileKey("__system__", "credentials");
    const legacyRecord = await getRecord(STORE_FILES, legacyKey);
    if (legacyRecord && typeof legacyRecord.content === "string") {
      const plaintext = legacyRecord.content;
      if (plaintext) {
        const migrateOp = credentialsBackupChain.then(async () => {
          try {
            const currentSecure = await getRecord(STORE_SECURE_BACKUPS, CREDENTIALS_BACKUP_ID);
            if (!currentSecure) {
              await writeEncryptedBackup(plaintext);
            } else {
              await deleteRecord(STORE_FILES, legacyKey).catch(() => {});
            }
          } catch {
            // Si la migración falla en un entorno restringido, la lectura sigue devolviendo el contenido
          }
        });
        credentialsBackupChain = migrateOp.catch(() => {});
        await migrateOp;
      }
      return plaintext;
    }

    return "";
  } catch {
    return "";
  }
}
