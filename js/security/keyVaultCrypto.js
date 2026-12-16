/**
 * Cifrado autenticado en el cliente (AES-GCM 256 + PBKDF2-HMAC-SHA256)
 * mediante Web Crypto API para exportar e importar bóvedas portables de credenciales.
 */

import { base64ToBytes, bytesToBase64 } from "../utils/encoding.js";
import { CONTROL_CHARS_RE } from "./credentialGuard.js";

export const VAULT_FORMAT = "studio-ide-key-vault";
export const VAULT_VERSION = 1;
const VAULT_KDF = "PBKDF2-SHA256";
const VAULT_CIPHER = "AES-GCM-256";
const VAULT_AAD_VERSION = "metadata-v1";
export const DEFAULT_PBKDF2_ITERATIONS = 600_000;
export const MIN_ENCRYPT_PBKDF2_ITERATIONS = 150_000;
const MIN_DECRYPT_PBKDF2_ITERATIONS = 10_000;
const MAX_PBKDF2_ITERATIONS = 2_000_000;
export const MIN_PASSPHRASE_LENGTH = 10;
export const LEGACY_MIN_PASSPHRASE_LENGTH = 6;
const MIN_PASSPHRASE_UNIQUE_CHARS = 5;
export const MAX_PASSPHRASE_LENGTH = 512;
export const MAX_VAULT_JSON_BYTES = 1024 * 1024; // 1 MB límite seguro antes de JSON.parse
export const MAX_VAULT_PLAINTEXT_BYTES = Math.floor(((MAX_VAULT_JSON_BYTES - 2048) * 3) / 4); // Reserva expansión Base64 + envoltura JSON para garantizar ida y vuelta <= 1 MB
const SALT_BYTES = 16;
const IV_BYTES = 12;

function getWebCrypto() {
  const api =
    typeof window !== "undefined" && window.crypto
      ? window.crypto
      : typeof crypto !== "undefined"
        ? crypto
        : null;
  if (!api?.subtle || typeof api.getRandomValues !== "function") {
    throw new Error("Web Crypto API (AES-GCM / PBKDF2) no está disponible en este entorno.");
  }
  return api;
}

function decodeVaultFieldBase64(b64) {
  if (typeof b64 !== "string" || !b64.trim()) {
    throw new Error("Datos binarios Base64 faltantes o inválidos.");
  }
  return base64ToBytes(b64, { strict: true });
}

function validatePassphrase(passphrase, { isDecrypt = false } = {}) {
  const minLen = isDecrypt ? LEGACY_MIN_PASSPHRASE_LENGTH : MIN_PASSPHRASE_LENGTH;
  if (typeof passphrase !== "string" || passphrase.length < minLen) {
    throw new Error(
      `La contraseña maestra debe tener al menos ${minLen} caracteres.`
    );
  }
  if (!passphrase.trim()) {
    throw new Error("La contraseña maestra no puede consistir solo en espacios.");
  }
  if (passphrase.length > MAX_PASSPHRASE_LENGTH) {
    throw new Error(
      `La contraseña maestra no puede superar los ${MAX_PASSPHRASE_LENGTH} caracteres.`
    );
  }
  if (CONTROL_CHARS_RE.test(passphrase)) {
    throw new Error("La contraseña contiene caracteres de control no válidos.");
  }
  if (!isDecrypt && new Set(passphrase).size < MIN_PASSPHRASE_UNIQUE_CHARS) {
    throw new Error(
      `La contraseña maestra es demasiado repetitiva (usá al menos ${MIN_PASSPHRASE_UNIQUE_CHARS} caracteres distintos).`
    );
  }
}

async function deriveAesGcmKey(cryptoApi, passphrase, saltBytes, iterations, usages) {
  const passBytes = new TextEncoder().encode(passphrase);
  try {
    const baseKey = await cryptoApi.subtle.importKey(
      "raw",
      passBytes,
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return await cryptoApi.subtle.deriveKey(
      {
        name: "PBKDF2",
        salt: saltBytes,
        iterations,
        hash: "SHA-256"
      },
      baseKey,
      {
        name: "AES-GCM",
        length: 256
      },
      false,
      usages
    );
  } finally {
    passBytes.fill(0);
  }
}

/**
 * Comprueba si un texto JSON corresponde a una bóveda cifrada de Studio IDE.
 * @param {string} rawText
 * @returns {boolean}
 */
export function isEncryptedKeyVault(rawText) {
  if (typeof rawText !== "string" || !rawText.trim() || rawText.length > MAX_VAULT_JSON_BYTES) {
    return false;
  }
  try {
    const parsed = JSON.parse(rawText);
    return Boolean(
      parsed &&
        typeof parsed === "object" &&
        !Array.isArray(parsed) &&
        parsed.format === VAULT_FORMAT &&
        parsed.version === VAULT_VERSION &&
        typeof parsed.salt === "string" &&
        typeof parsed.iv === "string" &&
        typeof parsed.ciphertext === "string"
    );
  } catch {
    return false;
  }
}

function buildVaultAad(iterations, kdf = VAULT_KDF, cipher = VAULT_CIPHER) {
  return new TextEncoder().encode(
    `${VAULT_FORMAT}|${VAULT_VERSION}|${kdf}|${Math.floor(iterations)}|${cipher}`
  );
}

/**
 * Cifra una carga JSON de credenciales usando PBKDF2-SHA256 + AES-GCM-256.
 * @param {string} plainJson
 * @param {string} passphrase
 * @param {{ iterations?: number }} [options]
 * @returns {Promise<string>}
 */
export async function encryptKeysPayload(plainJson, passphrase, options = {}) {
  if (typeof plainJson !== "string" || !plainJson.trim()) {
    throw new Error("No hay credenciales para cifrar.");
  }
  const plainBytes = new TextEncoder().encode(plainJson);
  if (plainBytes.byteLength > MAX_VAULT_PLAINTEXT_BYTES) {
    plainBytes.fill(0);
    throw new Error("Las credenciales exceden el tamaño máximo permitido para cifrar.");
  }
  try {
    validatePassphrase(passphrase, { isDecrypt: false });
  } catch (err) {
    plainBytes.fill(0);
    throw err;
  }

  const safeOpts = options && typeof options === "object" ? options : {};
  const requestedIterations = Number(safeOpts.iterations ?? DEFAULT_PBKDF2_ITERATIONS);
  if (!Number.isFinite(requestedIterations)) {
    plainBytes.fill(0);
    throw new Error("Parámetros criptográficos inválidos: iteraciones PBKDF2 inválidas.");
  }
  const iterations = Math.min(
    MAX_PBKDF2_ITERATIONS,
    Math.max(MIN_ENCRYPT_PBKDF2_ITERATIONS, Math.floor(requestedIterations))
  );

  const cryptoApi = getWebCrypto();
  const salt = cryptoApi.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = cryptoApi.getRandomValues(new Uint8Array(IV_BYTES));

  const additionalData = buildVaultAad(iterations, VAULT_KDF, VAULT_CIPHER);
  let aesKey;
  let cipherBuffer;
  try {
    aesKey = await deriveAesGcmKey(cryptoApi, passphrase, salt, iterations, ["encrypt"]);
    cipherBuffer = await cryptoApi.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        tagLength: 128,
        additionalData
      },
      aesKey,
      plainBytes
    );
  } finally {
    plainBytes.fill(0);
  }

  const serialized = JSON.stringify(
    {
      format: VAULT_FORMAT,
      version: VAULT_VERSION,
      kdf: VAULT_KDF,
      iterations,
      cipher: VAULT_CIPHER,
      aad: VAULT_AAD_VERSION,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(cipherBuffer)),
      createdAt: new Date().toISOString()
    },
    null,
    2
  );
  if (serialized.length > MAX_VAULT_JSON_BYTES) {
    throw new Error("Las credenciales exceden el tamaño máximo permitido para cifrar.");
  }
  return serialized;
}

/**
 * Descifra y verifica autenticidad de una bóveda cifrada de Studio IDE.
 * Con `{ withMetadata: true }` devuelve `{ plainJson, legacyNoAad, iterations }`.
 * @param {string} encryptedJson
 * @param {string} passphrase
 * @param {{ withMetadata?: boolean }} [options]
 * @returns {Promise<string | { plainJson: string, legacyNoAad: boolean, iterations: number }>}
 */
export async function decryptKeysPayload(encryptedJson, passphrase, options = {}) {
  if (typeof encryptedJson !== "string" || !encryptedJson.trim()) {
    throw new Error("El archivo de respaldo está vacío.");
  }
  if (encryptedJson.length > MAX_VAULT_JSON_BYTES) {
    throw new Error("El archivo de respaldo excede el tamaño máximo permitido.");
  }
  validatePassphrase(passphrase, { isDecrypt: true });

  let parsed;
  try {
    parsed = JSON.parse(encryptedJson);
  } catch {
    throw new Error("El archivo seleccionado no contiene JSON válido.");
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    parsed.format !== VAULT_FORMAT ||
    parsed.version !== VAULT_VERSION
  ) {
    throw new Error("El archivo no tiene el formato de bóveda cifrada de Studio IDE.");
  }

  const iterations = typeof parsed.iterations === "number" ? parsed.iterations : NaN;
  if (
    !Number.isInteger(iterations) ||
    iterations < MIN_DECRYPT_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new Error("Parámetros criptográficos fuera de rango seguro.");
  }

  if (
    (parsed.kdf !== undefined && parsed.kdf !== VAULT_KDF) ||
    (parsed.cipher !== undefined && parsed.cipher !== VAULT_CIPHER) ||
    (parsed.aad !== undefined && parsed.aad !== VAULT_AAD_VERSION)
  ) {
    throw new Error("Parámetros criptográficos de bóveda no compatibles o alterados.");
  }

  let salt;
  let iv;
  let ciphertext;
  try {
    salt = decodeVaultFieldBase64(parsed.salt);
    iv = decodeVaultFieldBase64(parsed.iv);
    ciphertext = decodeVaultFieldBase64(parsed.ciphertext);
  } catch {
    throw new Error("La estructura binaria de la bóveda está dañada.");
  }

  if (salt.length < 8 || salt.length > 64 || iv.length !== IV_BYTES || ciphertext.length < 16) {
    throw new Error("La bóveda cifrada está incompleta o alterada.");
  }

  const cryptoApi = getWebCrypto();
  const aesKey = await deriveAesGcmKey(cryptoApi, passphrase, salt, iterations, ["decrypt"]);
  const legacyNoAad = parsed.aad !== VAULT_AAD_VERSION;
  const decryptParams = { name: "AES-GCM", iv, tagLength: 128 };
  if (!legacyNoAad) {
    decryptParams.additionalData = buildVaultAad(iterations, VAULT_KDF, VAULT_CIPHER);
  }

  let plainBuffer = null;
  try {
    plainBuffer = await cryptoApi.subtle.decrypt(
      decryptParams,
      aesKey,
      ciphertext
    );
    const plainJson = new TextDecoder("utf-8", { fatal: true }).decode(plainBuffer);
    if (options?.withMetadata) {
      return { plainJson, legacyNoAad, iterations };
    }
    return plainJson;
  } catch {
    throw new Error("Contraseña incorrecta o archivo de respaldo dañado.");
  } finally {
    if (plainBuffer) {
      new Uint8Array(plainBuffer).fill(0);
    }
  }
}
