import { describe, expect, it } from "vitest";
import {
  PAIRING_CODE_REGEX,
  buildPairingShareUrl,
  computeVaultOpId,
  decryptPairingPayload,
  decryptVaultOp,
  deriveVaultCredentials,
  encryptPairingPayload,
  encryptVaultOp,
  extractPairingCode,
  generatePairingCode,
} from "../sync-vault-crypto";
import {
  buildInviteShareUrl,
  decodeInviteToken,
  encodeInviteToken,
  randomHex,
  toSyncLinkPayload,
} from "../web-core";
import type { CrdtOp } from "../../web-worker/crdt-merge";

describe("Sync Vault HKDF Cryptography & Sync Link Codec", () => {
  const sampleOp: CrdtOp = {
    hlc_timestamp: "1734750000000-00001-a1b2c3d4",
    table_name: "transactions",
    row_id: "0195a100-0000-7000-8000-000000000001",
    payload_json: JSON.stringify({
      op: "upsert",
      row: {
        id: "0195a100-0000-7000-8000-000000000001",
        amount: -75000,
        note: "Beli Kopi Susu Rahasia",
      },
    }),
    device_id: "a1b2c3d4",
  };

  it("derives deterministic, separated keys via HKDF-SHA256 from Book Key", async () => {
    const bookKey = randomHex(32);
    const creds1 = await deriveVaultCredentials(bookKey);
    const creds2 = await deriveVaultCredentials(bookKey);

    expect(creds1.vaultId).toMatch(/^[0-9a-f]{64}$/);
    expect(creds1.authToken).toMatch(/^[0-9a-f]{64}$/);
    expect(creds1.vaultId).toBe(creds2.vaultId);
    expect(creds1.authToken).toBe(creds2.authToken);
    expect(creds1.vaultId).not.toBe(creds1.authToken);
    expect(creds1.vaultId).not.toBe(bookKey);
    expect(creds1.authToken).not.toBe(bookKey);
  });

  it("encrypts and decrypts a full Op envelope without leaking plaintext", async () => {
    const bookKey = randomHex(32);
    const creds = await deriveVaultCredentials(bookKey);

    const encrypted = await encryptVaultOp(creds, sampleOp);
    expect(encrypted.op_id).toMatch(/^[0-9a-f]{64}$/);
    expect(encrypted.op_id).not.toContain("1734750000000");
    expect(encrypted.ciphertext).not.toContain("Beli Kopi");
    expect(encrypted.ciphertext).not.toContain("transactions");
    expect(encrypted.ciphertext).not.toContain("a1b2c3d4");

    // Deterministic op_id for idempotent deduplication
    const opIdAgain = await computeVaultOpId(
      creds.opIdKey,
      sampleOp.hlc_timestamp
    );
    expect(encrypted.op_id).toBe(opIdAgain);

    const decrypted = await decryptVaultOp(creds, encrypted.ciphertext);
    expect(decrypted).toEqual(sampleOp);
  });

  it("rejects decryption with wrong Book Key or tampered ciphertext", async () => {
    const credsA = await deriveVaultCredentials(randomHex(32));
    const credsB = await deriveVaultCredentials(randomHex(32));

    const encrypted = await encryptVaultOp(credsA, sampleOp);

    await expect(
      decryptVaultOp(credsB, encrypted.ciphertext)
    ).rejects.toThrow(/Gagal mendekripsi/);

    const tampered =
      encrypted.ciphertext.slice(0, -4) +
      (encrypted.ciphertext.endsWith("AAAA") ? "BBBB" : "AAAA");
    await expect(decryptVaultOp(credsA, tampered)).rejects.toThrow();
  });

  it("encodes and decodes permanent v3 Sync Link strictly inside URL fragment", () => {
    const bookKey = randomHex(32);
    const bookId = "0195a100-0000-7000-8000-000000000099";
    const payload = toSyncLinkPayload({
      bookId,
      bookName: "Kas Usaha Utama",
      bookKey,
      bookKind: "BUSINESS",
    });

    const url = buildInviteShareUrl(payload, "https://money.example.com");
    expect(url).toContain("https://money.example.com/#/invite?d=");
    // Book Key is inside the fragment (#) and never in query string before #
    expect(url.split("#")[0]).not.toContain("d=");

    const decodedFromUrl = decodeInviteToken(url);
    expect(decodedFromUrl.v).toBe(3);
    expect(decodedFromUrl.book_id).toBe(bookId);
    expect(decodedFromUrl.book_name).toBe("Kas Usaha Utama");
    expect(decodedFromUrl.book_key).toBe(bookKey);
    expect(decodedFromUrl.book_kind).toBe("BUSINESS");
    expect(decodedFromUrl.is_permanent).toBe(true);

    const rawToken = encodeInviteToken(payload);
    const decodedFromToken = decodeInviteToken(rawToken);
    expect(decodedFromToken.book_id).toBe(bookId);
    expect(decodedFromToken.book_key).toBe(bookKey);
  });

  it("generates case-sensitive 6-char pairing codes (A-Za-z2-9) and encrypts/decrypts payload", async () => {
    const code = generatePairingCode();
    expect(code).toMatch(PAIRING_CODE_REGEX);
    expect(code).not.toMatch(/[01]/);

    const shortUrl = buildPairingShareUrl(code, "https://money.example.com");
    expect(shortUrl).toBe(`https://money.example.com/#/i/${code}`);
    expect(extractPairingCode(shortUrl)).toBe(code);
    expect(extractPairingCode(code)).toBe(code);
    expect(extractPairingCode("https://money.example.com/#/invite?d=abc")).toBeNull();
    expect(extractPairingCode("Ab01Z9")).toBeNull(); // rejects 0 and 1

    const bookKey = randomHex(32);
    const bookId = "0195a100-0000-7000-8000-000000000099";
    const payload = toSyncLinkPayload({
      bookId,
      bookName: "Kas Pairing",
      bookKey,
      bookKind: "PERSONAL",
    });

    const encrypted = await encryptPairingPayload(code, payload);
    expect(encrypted.lookup_id).toMatch(/^[0-9a-f]{64}$/);
    expect(encrypted.lookup_id).not.toContain(code);
    expect(encrypted.ciphertext).not.toContain(bookKey);
    expect(encrypted.ciphertext).not.toContain("Kas Pairing");

    const decrypted = await decryptPairingPayload(code, encrypted.ciphertext);
    expect(decrypted.lookupId).toBe(encrypted.lookup_id);
    expect(decrypted.payload).toEqual(payload);

    // Case-sensitive mismatch fails decryption
    const swappedCase =
      code[0] === code[0].toUpperCase() && /[A-Z]/.test(code[0])
        ? code[0].toLowerCase() + code.slice(1)
        : code[0] === code[0].toLowerCase() && /[a-z]/.test(code[0])
          ? code[0].toUpperCase() + code.slice(1)
          : "z" + code.slice(1);
    await expect(
      decryptPairingPayload(swappedCase, encrypted.ciphertext)
    ).rejects.toThrow();
  });
});
