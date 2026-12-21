import type { CrdtOp } from "../web-worker/crdt-merge";
import { TauriCommandError } from "./tauri-api";
import {
  bytesToHex,
  getAppBaseUrl,
  hexToBytes,
  type SyncLinkTokenPayload,
} from "./web-core";

export const PAIRING_CODE_ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz23456789";
export const PAIRING_CODE_LENGTH = 6;
export const PAIRING_CODE_REGEX = /^[A-Za-z2-9]{6}$/;

const PAIRING_HKDF_SALT = new TextEncoder().encode("dmm-pairing-link-hkdf-salt-v1");
const PAIRING_INFO_LOOKUP = new TextEncoder().encode("dmm-pairing-v1-lookup-id");
const PAIRING_INFO_ENC = new TextEncoder().encode("dmm-pairing-v1-enc-key");

const HKDF_SALT = new TextEncoder().encode("dmm-sync-vault-hkdf-salt-v1");
const INFO_VAULT_ID = new TextEncoder().encode("dmm-sync-vault-v1-vault-id");
const INFO_AUTH_TOKEN = new TextEncoder().encode("dmm-sync-vault-v1-auth-token");
const INFO_ENC_KEY = new TextEncoder().encode("dmm-sync-vault-v1-enc-key");
const INFO_OP_ID_KEY = new TextEncoder().encode("dmm-sync-vault-v1-op-id-key");

const ENVELOPE_VERSION = 1;
const IV_BYTES = 12;
const BOOK_KEY_HEX_REGEX = /^[0-9a-f]{64}$/i;

export interface VaultCredentials {
  vaultId: string;
  authToken: string;
  encKey: CryptoKey;
  opIdKey: CryptoKey;
}

export interface EncryptedVaultOpPayload {
  op_id: string;
  ciphertext: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Derives separated Sync Vault keys from a 32-byte Book Key using HKDF-SHA256:
 * - `vaultId` + `authToken` are sent to the Sync Vault server
 * - `encKey` and `opIdKey` never leave the Device
 */
export async function deriveVaultCredentials(
  bookKeyHex: string
): Promise<VaultCredentials> {
  const cleanHex = bookKeyHex.trim().toLowerCase();
  if (!BOOK_KEY_HEX_REGEX.test(cleanHex)) {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Book Key tidak valid (harus 64 karakter hex / 32 byte)"
    );
  }

  const rawBookKey = hexToBytes(cleanHex);
  const baseKey = await crypto.subtle.importKey(
    "raw",
    rawBookKey as unknown as BufferSource,
    "HKDF",
    false,
    ["deriveBits", "deriveKey"]
  );

  const [vaultIdBits, authTokenBits, encKey, opIdKey] = await Promise.all([
    crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_VAULT_ID },
      baseKey,
      256
    ),
    crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_AUTH_TOKEN },
      baseKey,
      256
    ),
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_ENC_KEY },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    ),
    crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: INFO_OP_ID_KEY },
      baseKey,
      { name: "HMAC", hash: "SHA-256", length: 256 },
      false,
      ["sign"]
    ),
  ]);

  return {
    vaultId: bytesToHex(new Uint8Array(vaultIdBits)),
    authToken: bytesToHex(new Uint8Array(authTokenBits)),
    encKey,
    opIdKey,
  };
}

/**
 * Computes an opaque, deterministic op_id = HMAC-SHA256(opIdKey, hlc_timestamp)
 * so the Sync Vault can deduplicate Ops without ever seeing the HLC timestamp.
 */
export async function computeVaultOpId(
  opIdKey: CryptoKey,
  hlcTimestamp: string
): Promise<string> {
  const msg = new TextEncoder().encode(hlcTimestamp);
  const sig = await crypto.subtle.sign("HMAC", opIdKey, msg);
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Encrypts a complete CrdtOp envelope using AES-256-GCM bound to vaultId (AAD).
 */
export async function encryptVaultOp(
  creds: VaultCredentials,
  op: CrdtOp
): Promise<EncryptedVaultOpPayload> {
  const enc = new TextEncoder();
  const plaintext = enc.encode(
    JSON.stringify({
      v: ENVELOPE_VERSION,
      hlc_timestamp: op.hlc_timestamp,
      table_name: op.table_name,
      row_id: op.row_id,
      payload_json: op.payload_json,
      device_id: op.device_id,
    })
  );

  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const aad = enc.encode(creds.vaultId);

  const [opId, cipherBuf] = await Promise.all([
    computeVaultOpId(creds.opIdKey, op.hlc_timestamp),
    crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad },
      creds.encKey,
      plaintext
    ),
  ]);

  const cipherBytes = new Uint8Array(cipherBuf);
  const out = new Uint8Array(1 + IV_BYTES + cipherBytes.length);
  out[0] = ENVELOPE_VERSION;
  out.set(iv, 1);
  out.set(cipherBytes, 1 + IV_BYTES);

  return {
    op_id: opId,
    ciphertext: bytesToBase64(out),
  };
}

/**
 * Decrypts a Base64 Sync Vault ciphertext back into a CrdtOp.
 */
export async function decryptVaultOp(
  creds: VaultCredentials,
  ciphertextBase64: string
): Promise<CrdtOp> {
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(ciphertextBase64);
  } catch {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Format ciphertext Sync Vault tidak valid"
    );
  }

  if (bytes.length < 1 + IV_BYTES + 16) {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Ciphertext Sync Vault terlalu pendek atau rusak"
    );
  }

  const version = bytes[0];
  if (version !== ENVELOPE_VERSION) {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      `Versi amplop Sync Vault '${version}' tidak didukung`
    );
  }

  const iv = bytes.subarray(1, 1 + IV_BYTES);
  const encrypted = bytes.subarray(1 + IV_BYTES);
  const aad = new TextEncoder().encode(creds.vaultId);

  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: iv as unknown as BufferSource,
        additionalData: aad,
      },
      creds.encKey,
      encrypted as unknown as BufferSource
    );
  } catch {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Gagal mendekripsi Op dari Sync Vault (Book Key tidak cocok atau data rusak)"
    );
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as Record<
      string,
      unknown
    >;
  } catch {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Payload hasil dekripsi Sync Vault bukan JSON yang valid"
    );
  }

  if (
    typeof parsed.hlc_timestamp !== "string" ||
    typeof parsed.table_name !== "string" ||
    typeof parsed.row_id !== "string" ||
    typeof parsed.payload_json !== "string" ||
    typeof parsed.device_id !== "string"
  ) {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Struktur Op hasil dekripsi Sync Vault tidak lengkap"
    );
  }

  return {
    hlc_timestamp: parsed.hlc_timestamp,
    table_name: parsed.table_name,
    row_id: parsed.row_id,
    payload_json: parsed.payload_json,
    device_id: parsed.device_id,
  };
}

// ============================================================================
// Ephemeral 6-Character Pairing Code Crypto (A-Za-z2-9, 3-minute TTL)
// ============================================================================

export interface PairingLinkKeys {
  lookupId: string;
  encKey: CryptoKey;
}

/**
 * Generates a cryptographically uniform 6-character case-sensitive pairing code
 * from `A-Za-z2-9` (60 chars -> 60^6 ≈ 46.6B combinations) using rejection sampling.
 */
export function generatePairingCode(): string {
  const alphabetLen = PAIRING_CODE_ALPHABET.length; // 60
  const maxUnbiased = 256 - (256 % alphabetLen); // 240
  const buf = new Uint8Array(16);
  let out = "";

  while (out.length < PAIRING_CODE_LENGTH) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < PAIRING_CODE_LENGTH; i++) {
      const byte = buf[i];
      if (byte >= maxUnbiased) continue;
      out += PAIRING_CODE_ALPHABET[byte % alphabetLen];
    }
  }
  return out;
}

/**
 * Extracts a 6-character pairing code (case-sensitive) from raw input or a short URL
 * such as `https://domain.com/#/i/Ab3kZ9` or `Ab3kZ9`. Returns null if not a pairing code.
 */
export function extractPairingCode(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  if (PAIRING_CODE_REGEX.test(trimmed)) {
    return trimmed;
  }

  const routeMatch = trimmed.match(/(?:^|#|\/)i\/([A-Za-z2-9]{6})(?:[/?#]|$)/);
  if (routeMatch) {
    return routeMatch[1];
  }

  return null;
}

/**
 * Builds the short shareable pairing URL (`https://<domain>/#/i/<6-char-code>`).
 */
export function buildPairingShareUrl(
  code: string,
  customBaseUrl?: string
): string {
  const baseUrl = (customBaseUrl ?? getAppBaseUrl()).replace(/\/+$/, "");
  return `${baseUrl}/#/i/${code}`;
}

/**
 * Derives separate lookupId (sent to server) and encKey (client-only) from a 6-char code.
 */
export async function derivePairingLinkKeys(
  code: string
): Promise<PairingLinkKeys> {
  const clean = code.trim();
  if (!PAIRING_CODE_REGEX.test(clean)) {
    throw new TauriCommandError(
      "INVITE_INVALID",
      "Kode pairing harus terdiri dari 6 karakter (A-Z, a-z, 2-9)"
    );
  }

  const rawBytes = new TextEncoder().encode(clean);
  const baseKey = await crypto.subtle.importKey(
    "raw",
    rawBytes as unknown as BufferSource,
    "HKDF",
    false,
    ["deriveBits", "deriveKey"]
  );

  const [lookupBits, encKey] = await Promise.all([
    crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: PAIRING_HKDF_SALT,
        info: PAIRING_INFO_LOOKUP,
      },
      baseKey,
      256
    ),
    crypto.subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: PAIRING_HKDF_SALT,
        info: PAIRING_INFO_ENC,
      },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    ),
  ]);

  return {
    lookupId: bytesToHex(new Uint8Array(lookupBits)),
    encKey,
  };
}

export async function encryptPairingPayload(
  code: string,
  payload: SyncLinkTokenPayload
): Promise<{ lookup_id: string; ciphertext: string }> {
  const keys = await derivePairingLinkKeys(code);
  const enc = new TextEncoder();
  const plaintext = enc.encode(JSON.stringify(payload));
  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const aad = enc.encode(keys.lookupId);

  const cipherBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    keys.encKey,
    plaintext
  );
  const cipherBytes = new Uint8Array(cipherBuf);
  const out = new Uint8Array(1 + IV_BYTES + cipherBytes.length);
  out[0] = ENVELOPE_VERSION;
  out.set(iv, 1);
  out.set(cipherBytes, 1 + IV_BYTES);

  return {
    lookup_id: keys.lookupId,
    ciphertext: bytesToBase64(out),
  };
}

export async function decryptPairingPayload(
  code: string,
  ciphertextBase64: string
): Promise<{ lookupId: string; payload: SyncLinkTokenPayload }> {
  const keys = await derivePairingLinkKeys(code);
  let bytes: Uint8Array;
  try {
    bytes = base64ToBytes(ciphertextBase64);
  } catch {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Format data pairing tidak valid"
    );
  }
  if (bytes.length < 1 + IV_BYTES + 16 || bytes[0] !== ENVELOPE_VERSION) {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Data pairing rusak atau versi tidak didukung"
    );
  }

  const iv = bytes.subarray(1, 1 + IV_BYTES);
  const encrypted = bytes.subarray(1 + IV_BYTES);
  const aad = new TextEncoder().encode(keys.lookupId);

  let plainBuf: ArrayBuffer;
  try {
    plainBuf = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: iv as unknown as BufferSource,
        additionalData: aad,
      },
      keys.encKey,
      encrypted as unknown as BufferSource
    );
  } catch {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Gagal mendekripsi kode pairing (periksa huruf besar/kecil)"
    );
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plainBuf)) as Record<
      string,
      unknown
    >;
  } catch {
    throw new TauriCommandError(
      "CRYPTO_ERROR",
      "Isi kode pairing bukan JSON yang valid"
    );
  }

  if (
    parsed.v !== 3 ||
    typeof parsed.b !== "string" ||
    typeof parsed.n !== "string" ||
    typeof parsed.k !== "string"
  ) {
    throw new TauriCommandError(
      "INVITE_INVALID",
      "Data Book di dalam kode pairing tidak lengkap"
    );
  }

  return {
    lookupId: keys.lookupId,
    payload: {
      v: 3,
      b: parsed.b,
      n: parsed.n,
      k: parsed.k,
      t: typeof parsed.t === "string" ? parsed.t : "PERSONAL",
    },
  };
}
