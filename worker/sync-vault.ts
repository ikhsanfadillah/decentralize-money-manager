import { createClient, type Client } from "@libsql/client/http";

export const MAX_VAULT_BATCH_OPS = 500;
export const MAX_VAULT_PAYLOAD_BYTES = 512 * 1024; // 512 KiB
export const MAX_SINGLE_OP_CIPHERTEXT_CHARS = 64 * 1024;
export const MAX_OPS_PER_VAULT = 250_000;
export const PAIRING_CODE_TTL_MS = 3 * 60 * 1000; // 3 minutes
export const PAIRING_CODE_TTL_SECS = 180;

const HEX_64_REGEX = /^[0-9a-f]{64}$/;

export interface VaultOpInput {
  op_id: string;
  ciphertext: string;
}

export interface VaultOpRecord {
  seq: number;
  op_id: string;
  ciphertext: string;
}

export interface PushOpsResult {
  accepted: number;
  duplicates: number;
  latest_seq: number;
}

export interface PullOpsResult {
  ops: VaultOpRecord[];
  latest_seq: number;
  has_more: boolean;
}

export interface SyncLinkRecord {
  lookup_id: string;
  ciphertext: string;
  expires_at: number;
}

export interface SyncVaultStore {
  readonly mode: "turso" | "memory";
  ensureSchema(): Promise<void>;
  getVaultAuthHash(vaultId: string): Promise<string | null>;
  registerVault(vaultId: string, authHash: string, nowIso: string): Promise<boolean>;
  countVaultOps(vaultId: string): Promise<number>;
  pushOps(
    vaultId: string,
    ops: VaultOpInput[],
    nowIso: string
  ): Promise<PushOpsResult>;
  pullOps(
    vaultId: string,
    afterSeq: number,
    limit: number
  ): Promise<PullOpsResult>;
  purgeVault(vaultId: string): Promise<boolean>;
  createLink(
    lookupId: string,
    ciphertext: string,
    expiresAtMs: number,
    nowMs: number,
    nowIso: string
  ): Promise<"created" | "exists">;
  getLink(lookupId: string, nowMs: number): Promise<SyncLinkRecord | null>;
  deleteLink(lookupId: string): Promise<boolean>;
}

export interface SyncVaultEnv {
  TURSO_DATABASE_URL?: string;
  TURSO_AUTH_TOKEN?: string;
  SYNC_ACCESS_PASSCODE?: string;
}

export const TURSO_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS vaults (
    vault_id TEXT PRIMARY KEY,
    auth_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS vault_ops (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    vault_id TEXT NOT NULL,
    op_id TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (vault_id) REFERENCES vaults(vault_id) ON DELETE CASCADE
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_vault_ops_dedupe
    ON vault_ops(vault_id, op_id)`,
  `CREATE INDEX IF NOT EXISTS idx_vault_ops_cursor
    ON vault_ops(vault_id, seq)`,
  `CREATE TABLE IF NOT EXISTS sync_links (
    lookup_id TEXT PRIMARY KEY,
    ciphertext TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_sync_links_expires
    ON sync_links(expires_at)`,
] as const;

export class TursoSyncVaultStore implements SyncVaultStore {
  public readonly mode = "turso" as const;
  private client: Client;
  private schemaReadyPromise: Promise<void> | null = null;

  constructor(url: string, authToken?: string) {
    this.client = createClient({
      url: url.trim(),
      authToken: authToken?.trim() || undefined,
    });
  }

  async ensureSchema(): Promise<void> {
    if (!this.schemaReadyPromise) {
      this.schemaReadyPromise = (async () => {
        await this.client.batch(
          TURSO_SCHEMA_STATEMENTS.map((sql) => ({ sql, args: [] })),
          "write"
        );
      })().catch((err) => {
        this.schemaReadyPromise = null;
        throw err;
      });
    }
    return this.schemaReadyPromise;
  }

  async getVaultAuthHash(vaultId: string): Promise<string | null> {
    await this.ensureSchema();
    const res = await this.client.execute({
      sql: "SELECT auth_hash FROM vaults WHERE vault_id = ?1 LIMIT 1",
      args: [vaultId],
    });
    if (res.rows.length === 0) return null;
    return String(res.rows[0][0]);
  }

  async registerVault(
    vaultId: string,
    authHash: string,
    nowIso: string
  ): Promise<boolean> {
    await this.ensureSchema();
    const res = await this.client.execute({
      sql: `INSERT OR IGNORE INTO vaults (vault_id, auth_hash, created_at, updated_at)
            VALUES (?1, ?2, ?3, ?4)`,
      args: [vaultId, authHash, nowIso, nowIso],
    });
    return res.rowsAffected > 0;
  }

  async countVaultOps(vaultId: string): Promise<number> {
    await this.ensureSchema();
    const res = await this.client.execute({
      sql: "SELECT COUNT(*) FROM vault_ops WHERE vault_id = ?1",
      args: [vaultId],
    });
    return Number(res.rows[0]?.[0] ?? 0);
  }

  async pushOps(
    vaultId: string,
    ops: VaultOpInput[],
    nowIso: string
  ): Promise<PushOpsResult> {
    await this.ensureSchema();

    let accepted = 0;
    let duplicates = 0;

    if (ops.length > 0) {
      const statements = [
        ...ops.map((op) => ({
          sql: `INSERT OR IGNORE INTO vault_ops (vault_id, op_id, ciphertext, created_at)
                VALUES (?1, ?2, ?3, ?4)`,
          args: [vaultId, op.op_id, op.ciphertext, nowIso],
        })),
        {
          sql: "UPDATE vaults SET updated_at = ?1 WHERE vault_id = ?2",
          args: [nowIso, vaultId],
        },
      ];

      const results = await this.client.batch(statements, "write");
      for (let i = 0; i < ops.length; i++) {
        if ((results[i]?.rowsAffected ?? 0) > 0) {
          accepted += 1;
        } else {
          duplicates += 1;
        }
      }
    }

    const latestRes = await this.client.execute({
      sql: "SELECT COALESCE(MAX(seq), 0) FROM vault_ops WHERE vault_id = ?1",
      args: [vaultId],
    });
    const latestSeq = Number(latestRes.rows[0]?.[0] ?? 0);

    return { accepted, duplicates, latest_seq: latestSeq };
  }

  async pullOps(
    vaultId: string,
    afterSeq: number,
    limit: number
  ): Promise<PullOpsResult> {
    await this.ensureSchema();

    const fetchLimit = limit + 1;
    const [opsRes, latestRes] = await this.client.batch(
      [
        {
          sql: `SELECT seq, op_id, ciphertext
                FROM vault_ops
                WHERE vault_id = ?1 AND seq > ?2
                ORDER BY seq ASC
                LIMIT ?3`,
          args: [vaultId, afterSeq, fetchLimit],
        },
        {
          sql: "SELECT COALESCE(MAX(seq), 0) FROM vault_ops WHERE vault_id = ?1",
          args: [vaultId],
        },
      ],
      "read"
    );

    const hasMore = opsRes.rows.length > limit;
    const sliced = hasMore ? opsRes.rows.slice(0, limit) : opsRes.rows;
    const ops: VaultOpRecord[] = sliced.map((r) => ({
      seq: Number(r[0]),
      op_id: String(r[1]),
      ciphertext: String(r[2]),
    }));
    const latestSeq = Number(latestRes.rows[0]?.[0] ?? 0);

    return { ops, latest_seq: latestSeq, has_more: hasMore };
  }

  async purgeVault(vaultId: string): Promise<boolean> {
    await this.ensureSchema();
    const results = await this.client.batch(
      [
        {
          sql: "DELETE FROM vault_ops WHERE vault_id = ?1",
          args: [vaultId],
        },
        {
          sql: "DELETE FROM vaults WHERE vault_id = ?1",
          args: [vaultId],
        },
      ],
      "write"
    );
    return (results[1]?.rowsAffected ?? 0) > 0;
  }

  async createLink(
    lookupId: string,
    ciphertext: string,
    expiresAtMs: number,
    nowMs: number,
    nowIso: string
  ): Promise<"created" | "exists"> {
    await this.ensureSchema();
    const results = await this.client.batch(
      [
        {
          sql: "DELETE FROM sync_links WHERE expires_at <= ?1",
          args: [nowMs],
        },
        {
          sql: `INSERT OR IGNORE INTO sync_links (lookup_id, ciphertext, expires_at, created_at)
                VALUES (?1, ?2, ?3, ?4)`,
          args: [lookupId, ciphertext, expiresAtMs, nowIso],
        },
      ],
      "write"
    );
    return (results[1]?.rowsAffected ?? 0) > 0 ? "created" : "exists";
  }

  async getLink(lookupId: string, nowMs: number): Promise<SyncLinkRecord | null> {
    await this.ensureSchema();
    const [, selectRes] = await this.client.batch(
      [
        {
          sql: "DELETE FROM sync_links WHERE expires_at <= ?1",
          args: [nowMs],
        },
        {
          sql: `SELECT lookup_id, ciphertext, expires_at
                FROM sync_links
                WHERE lookup_id = ?1 AND expires_at > ?2
                LIMIT 1`,
          args: [lookupId, nowMs],
        },
      ],
      "write"
    );
    if (selectRes.rows.length === 0) return null;
    const row = selectRes.rows[0];
    return {
      lookup_id: String(row[0]),
      ciphertext: String(row[1]),
      expires_at: Number(row[2]),
    };
  }

  async deleteLink(lookupId: string): Promise<boolean> {
    await this.ensureSchema();
    const res = await this.client.execute({
      sql: "DELETE FROM sync_links WHERE lookup_id = ?1",
      args: [lookupId],
    });
    return res.rowsAffected > 0;
  }
}

export class InMemorySyncVaultStore implements SyncVaultStore {
  public readonly mode = "memory" as const;
  private vaults = new Map<string, { authHash: string; createdAt: string; updatedAt: string }>();
  private opsByVault = new Map<string, VaultOpRecord[]>();
  private opIdsByVault = new Map<string, Set<string>>();
  private links = new Map<string, SyncLinkRecord>();
  private globalSeq = 0;

  async ensureSchema(): Promise<void> {
    // No-op in memory
  }

  async getVaultAuthHash(vaultId: string): Promise<string | null> {
    return this.vaults.get(vaultId)?.authHash ?? null;
  }

  async registerVault(
    vaultId: string,
    authHash: string,
    nowIso: string
  ): Promise<boolean> {
    if (this.vaults.has(vaultId)) return false;
    this.vaults.set(vaultId, { authHash, createdAt: nowIso, updatedAt: nowIso });
    this.opsByVault.set(vaultId, []);
    this.opIdsByVault.set(vaultId, new Set());
    return true;
  }

  async countVaultOps(vaultId: string): Promise<number> {
    return this.opsByVault.get(vaultId)?.length ?? 0;
  }

  async pushOps(
    vaultId: string,
    ops: VaultOpInput[],
    nowIso: string
  ): Promise<PushOpsResult> {
    const list = this.opsByVault.get(vaultId) ?? [];
    const seen = this.opIdsByVault.get(vaultId) ?? new Set<string>();
    this.opsByVault.set(vaultId, list);
    this.opIdsByVault.set(vaultId, seen);

    let accepted = 0;
    let duplicates = 0;
    for (const op of ops) {
      if (seen.has(op.op_id)) {
        duplicates += 1;
        continue;
      }
      this.globalSeq += 1;
      seen.add(op.op_id);
      list.push({
        seq: this.globalSeq,
        op_id: op.op_id,
        ciphertext: op.ciphertext,
      });
      accepted += 1;
    }

    const vault = this.vaults.get(vaultId);
    if (vault) {
      vault.updatedAt = nowIso;
    }

    const latestSeq = list.length > 0 ? list[list.length - 1].seq : 0;
    return { accepted, duplicates, latest_seq: latestSeq };
  }

  async pullOps(
    vaultId: string,
    afterSeq: number,
    limit: number
  ): Promise<PullOpsResult> {
    const list = this.opsByVault.get(vaultId) ?? [];
    const filtered = list.filter((o) => o.seq > afterSeq);
    const hasMore = filtered.length > limit;
    const ops = hasMore ? filtered.slice(0, limit) : filtered;
    const latestSeq = list.length > 0 ? list[list.length - 1].seq : 0;
    return { ops, latest_seq: latestSeq, has_more: hasMore };
  }

  async purgeVault(vaultId: string): Promise<boolean> {
    const existed = this.vaults.delete(vaultId);
    this.opsByVault.delete(vaultId);
    this.opIdsByVault.delete(vaultId);
    return existed;
  }

  private pruneExpiredLinks(nowMs: number): void {
    for (const [id, rec] of this.links.entries()) {
      if (rec.expires_at <= nowMs) {
        this.links.delete(id);
      }
    }
  }

  async createLink(
    lookupId: string,
    ciphertext: string,
    expiresAtMs: number,
    nowMs: number,
    _nowIso: string
  ): Promise<"created" | "exists"> {
    this.pruneExpiredLinks(nowMs);
    if (this.links.has(lookupId)) {
      return "exists";
    }
    this.links.set(lookupId, {
      lookup_id: lookupId,
      ciphertext,
      expires_at: expiresAtMs,
    });
    return "created";
  }

  async getLink(lookupId: string, nowMs: number): Promise<SyncLinkRecord | null> {
    this.pruneExpiredLinks(nowMs);
    const rec = this.links.get(lookupId);
    if (!rec || rec.expires_at <= nowMs) return null;
    return rec;
  }

  async deleteLink(lookupId: string): Promise<boolean> {
    return this.links.delete(lookupId);
  }
}

async function sha256Hex(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const arr = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < arr.length; i++) {
    out += arr[i].toString(16).padStart(2, "0");
  }
  return out;
}

function constantTimeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  const maxLen = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function errorResponse(
  status: number,
  code: string,
  message: string
): Response {
  return jsonResponse({ error: { code, message } }, status);
}

function parseBearerToken(request: Request): string | null {
  const authHeader = request.headers.get("Authorization") ?? "";
  const match = authHeader.match(/^Bearer\s+([0-9a-f]{64})$/i);
  return match ? match[1].toLowerCase() : null;
}

export async function handleSyncVaultRequest(
  request: Request,
  env: SyncVaultEnv,
  store: SyncVaultStore
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, "");

  // Health check is always public so the client knows if a passcode is required
  if (pathname === "/api/sync/health") {
    if (request.method !== "GET") {
      return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed");
    }
    return jsonResponse({
      ok: true,
      passcode_required: Boolean(env.SYNC_ACCESS_PASSCODE?.trim()),
      mode: store.mode,
    });
  }

  // Optional deployment-wide passcode gate (Hybrid mode)
  const expectedPasscode = env.SYNC_ACCESS_PASSCODE?.trim();
  if (expectedPasscode) {
    const providedPasscode = request.headers.get("X-Vault-Passcode")?.trim() ?? "";
    if (!providedPasscode) {
      return errorResponse(
        401,
        "PASSCODE_REQUIRED",
        "Kode akses Sync Vault diperlukan oleh server ini"
      );
    }
    if (!constantTimeEqual(providedPasscode, expectedPasscode)) {
      return errorResponse(
        403,
        "PASSCODE_INVALID",
        "Kode akses Sync Vault tidak valid"
      );
    }
  }

  // Match ephemeral 6-char pairing link endpoints:
  //   POST   /api/sync/links
  //   GET    /api/sync/links/:lookupId
  //   DELETE /api/sync/links/:lookupId
  const linkItemMatch = pathname.match(/^\/api\/sync\/links\/([^/]+)$/);
  if (pathname === "/api/sync/links" || linkItemMatch) {
    try {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      if (pathname === "/api/sync/links") {
        if (request.method !== "POST") {
          return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed");
        }
        const rawText = await request.text();
        if (new TextEncoder().encode(rawText).byteLength > MAX_SINGLE_OP_CIPHERTEXT_CHARS + 1024) {
          return errorResponse(413, "PAYLOAD_TOO_LARGE", "Payload pairing terlalu besar");
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          return errorResponse(400, "INVALID_JSON", "Invalid JSON body");
        }
        const lookupId = String(
          (parsed as Record<string, unknown>)?.lookup_id ?? ""
        ).toLowerCase();
        const ciphertext = (parsed as Record<string, unknown>)?.ciphertext;

        if (!HEX_64_REGEX.test(lookupId)) {
          return errorResponse(
            400,
            "INVALID_LOOKUP_ID",
            "lookup_id must be 64-char hex"
          );
        }
        if (
          typeof ciphertext !== "string" ||
          ciphertext.length === 0 ||
          ciphertext.length > MAX_SINGLE_OP_CIPHERTEXT_CHARS
        ) {
          return errorResponse(
            400,
            "INVALID_CIPHERTEXT",
            "ciphertext must be a non-empty string within size limit"
          );
        }

        const expiresAtMs = nowMs + PAIRING_CODE_TTL_MS;
        const status = await store.createLink(
          lookupId,
          ciphertext,
          expiresAtMs,
          nowMs,
          nowIso
        );
        if (status === "exists") {
          return errorResponse(
            409,
            "LINK_EXISTS",
            "Kode pairing sedang digunakan, silakan coba kode lain"
          );
        }

        return jsonResponse(
          {
            lookup_id: lookupId,
            expires_at: new Date(expiresAtMs).toISOString(),
            ttl_secs: PAIRING_CODE_TTL_SECS,
          },
          201
        );
      }

      const lookupId = decodeURIComponent(linkItemMatch![1]).toLowerCase();
      if (!HEX_64_REGEX.test(lookupId)) {
        return errorResponse(
          400,
          "INVALID_LOOKUP_ID",
          "lookup_id must be 64-char hex"
        );
      }

      if (request.method === "GET") {
        const rec = await store.getLink(lookupId, nowMs);
        if (!rec) {
          return errorResponse(
            404,
            "LINK_NOT_FOUND",
            "Kode pairing tidak ditemukan atau sudah kedaluwarsa"
          );
        }
        return jsonResponse({
          ciphertext: rec.ciphertext,
          expires_at: new Date(rec.expires_at).toISOString(),
        });
      }

      if (request.method === "DELETE") {
        const deleted = await store.deleteLink(lookupId);
        return jsonResponse({ deleted });
      }

      return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[sync-vault] Link error:", msg);
      return errorResponse(500, "VAULT_INTERNAL_ERROR", "Sync Vault internal error");
    }
  }

  // Match /api/sync/vaults/:vaultId or /api/sync/vaults/:vaultId/ops
  const opsMatch = pathname.match(/^\/api\/sync\/vaults\/([^/]+)\/ops$/);
  const vaultMatch = pathname.match(/^\/api\/sync\/vaults\/([^/]+)$/);

  if (!opsMatch && !vaultMatch) {
    return errorResponse(404, "NOT_FOUND", "Sync Vault endpoint not found");
  }

  const vaultId = decodeURIComponent((opsMatch ?? vaultMatch)![1]).toLowerCase();
  if (!HEX_64_REGEX.test(vaultId)) {
    return errorResponse(400, "INVALID_VAULT_ID", "vault_id must be 64-char hex");
  }

  const authToken = parseBearerToken(request);
  if (!authToken) {
    return errorResponse(
      401,
      "UNAUTHORIZED",
      "Missing or invalid Bearer auth token"
    );
  }
  const authHash = await sha256Hex(authToken);

  try {
    // DELETE /api/sync/vaults/:vaultId (Purge Vault)
    if (vaultMatch) {
      if (request.method !== "DELETE") {
        return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed");
      }
      const storedHash = await store.getVaultAuthHash(vaultId);
      if (!storedHash) {
        return jsonResponse({ purged: false });
      }
      if (!constantTimeEqual(storedHash, authHash)) {
        return errorResponse(401, "UNAUTHORIZED", "Invalid vault credentials");
      }
      const purged = await store.purgeVault(vaultId);
      return jsonResponse({ purged });
    }

    // GET /api/sync/vaults/:vaultId/ops (Pull Ops)
    if (request.method === "GET") {
      const afterSeqRaw = url.searchParams.get("after_seq") ?? "0";
      const limitRaw = url.searchParams.get("limit") ?? "500";
      const afterSeq = Number(afterSeqRaw);
      const limitParsed = Number(limitRaw);

      if (!Number.isInteger(afterSeq) || afterSeq < 0) {
        return errorResponse(
          400,
          "INVALID_CURSOR",
          "after_seq must be a non-negative integer"
        );
      }
      const limit = Math.min(
        MAX_VAULT_BATCH_OPS,
        Math.max(1, Number.isInteger(limitParsed) ? limitParsed : 500)
      );

      const storedHash = await store.getVaultAuthHash(vaultId);
      if (!storedHash) {
        return jsonResponse({ ops: [], latest_seq: 0, has_more: false });
      }
      if (!constantTimeEqual(storedHash, authHash)) {
        return errorResponse(401, "UNAUTHORIZED", "Invalid vault credentials");
      }

      const result = await store.pullOps(vaultId, afterSeq, limit);
      return jsonResponse(result);
    }

    // POST /api/sync/vaults/:vaultId/ops (Push Ops)
    if (request.method === "POST") {
      const contentLengthHeader = request.headers.get("Content-Length");
      if (contentLengthHeader) {
        const len = Number(contentLengthHeader);
        if (Number.isFinite(len) && len > MAX_VAULT_PAYLOAD_BYTES) {
          return errorResponse(
            413,
            "PAYLOAD_TOO_LARGE",
            `Payload exceeds maximum ${MAX_VAULT_PAYLOAD_BYTES} bytes`
          );
        }
      }

      const rawText = await request.text();
      if (new TextEncoder().encode(rawText).byteLength > MAX_VAULT_PAYLOAD_BYTES) {
        return errorResponse(
          413,
          "PAYLOAD_TOO_LARGE",
          `Payload exceeds maximum ${MAX_VAULT_PAYLOAD_BYTES} bytes`
        );
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        return errorResponse(400, "INVALID_JSON", "Invalid JSON body");
      }

      const opsRaw = (parsed as { ops?: unknown })?.ops;
      if (!Array.isArray(opsRaw)) {
        return errorResponse(400, "INVALID_PAYLOAD", "Body must contain an 'ops' array");
      }
      if (opsRaw.length > MAX_VAULT_BATCH_OPS) {
        return errorResponse(
          400,
          "BATCH_TOO_LARGE",
          `Batch size ${opsRaw.length} exceeds maximum ${MAX_VAULT_BATCH_OPS}`
        );
      }

      const validatedOps: VaultOpInput[] = [];
      for (const item of opsRaw) {
        if (!item || typeof item !== "object") {
          return errorResponse(400, "INVALID_OP", "Each op must be an object");
        }
        const opId = String((item as Record<string, unknown>).op_id ?? "").toLowerCase();
        const ciphertext = (item as Record<string, unknown>).ciphertext;
        if (!HEX_64_REGEX.test(opId)) {
          return errorResponse(400, "INVALID_OP_ID", "op_id must be 64-char hex");
        }
        if (
          typeof ciphertext !== "string" ||
          ciphertext.length === 0 ||
          ciphertext.length > MAX_SINGLE_OP_CIPHERTEXT_CHARS
        ) {
          return errorResponse(
            400,
            "INVALID_CIPHERTEXT",
            "ciphertext must be a non-empty string within size limit"
          );
        }
        validatedOps.push({ op_id: opId, ciphertext });
      }

      const nowIso = new Date().toISOString();
      let storedHash = await store.getVaultAuthHash(vaultId);
      if (!storedHash) {
        const registered = await store.registerVault(vaultId, authHash, nowIso);
        if (registered) {
          storedHash = authHash;
        } else {
          storedHash = await store.getVaultAuthHash(vaultId);
        }
      }

      if (!storedHash || !constantTimeEqual(storedHash, authHash)) {
        return errorResponse(401, "UNAUTHORIZED", "Invalid vault credentials");
      }

      if (validatedOps.length > 0) {
        const currentCount = await store.countVaultOps(vaultId);
        if (currentCount + validatedOps.length > MAX_OPS_PER_VAULT) {
          return errorResponse(
            429,
            "VAULT_QUOTA_EXCEEDED",
            "Vault has reached maximum allowed ops"
          );
        }
      }

      const result = await store.pushOps(vaultId, validatedOps, nowIso);
      return jsonResponse(result);
    }

    return errorResponse(405, "METHOD_NOT_ALLOWED", "Method not allowed");
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[sync-vault] Internal error:", msg);
    return errorResponse(500, "VAULT_INTERNAL_ERROR", "Sync Vault internal error");
  }
}
