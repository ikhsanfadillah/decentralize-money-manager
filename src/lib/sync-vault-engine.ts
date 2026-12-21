import type { CrdtMergeReport, CrdtOp } from "../web-worker/crdt-merge";
import type { VaultSyncState } from "../web-worker/sqlite/sync-repo";
import { emitAppEvent, EVENT_CRDT_SYNCED, EVENT_SYNC_STATUS } from "./event-bus";
import {
  buildPairingShareUrl,
  decryptPairingPayload,
  decryptVaultOp,
  derivePairingLinkKeys,
  deriveVaultCredentials,
  encryptPairingPayload,
  encryptVaultOp,
  extractPairingCode,
  generatePairingCode,
  type VaultCredentials,
} from "./sync-vault-crypto";
import {
  TauriCommandError,
  type BookKind,
  type BookMetadata,
  type InviteResponse,
  type PeerInfo,
  type SyncStatusPayload,
} from "./tauri-api";
import { callWebWorkerCommand } from "./web-api-adapter";
import {
  buildInviteShareUrl,
  decodeInviteToken,
  encodeInviteToken,
  toSyncLinkPayload,
  validateBookId,
  type InviteTokenPayload,
} from "./web-core";

const PASSCODE_STORAGE_KEY = "dmm.sync_vault.passcode";
const PUSH_DEBOUNCE_MS = 800;
const POLL_INTERVAL_MS = 20_000;
const INITIAL_RETRY_MS = 2_500;
const MAX_RETRY_MS = 60_000;
const PUSH_BATCH_SIZE = 200;
const PULL_BATCH_SIZE = 500;

export type WorkerCommandCaller = <T>(
  cmd: string,
  args?: Record<string, unknown>
) => Promise<T>;

export interface SyncVaultHealthInfo {
  ok: boolean;
  passcode_required: boolean;
  mode?: "turso" | "memory";
}

interface PushApiResponse {
  accepted: number;
  duplicates: number;
  latest_seq: number;
}

interface PullApiResponse {
  ops: Array<{
    seq: number;
    op_id: string;
    ciphertext: string;
  }>;
  latest_seq: number;
  has_more: boolean;
}

export function getStoredVaultPasscode(): string {
  try {
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(PASSCODE_STORAGE_KEY) ?? "";
    }
  } catch {
    // Ignore storage restriction
  }
  return "";
}

export function setStoredVaultPasscode(passcode: string | null): void {
  try {
    if (typeof localStorage !== "undefined") {
      const clean = passcode?.trim() ?? "";
      if (clean) {
        localStorage.setItem(PASSCODE_STORAGE_KEY, clean);
      } else {
        localStorage.removeItem(PASSCODE_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage restriction
  }
}

export class SyncVaultEngine {
  private readonly callWorker: WorkerCommandCaller;
  private readonly fetchImpl: typeof fetch;
  private readonly apiBasePath: string;

  private activeBooks = new Set<string>();
  private syncingBooks = new Set<string>();
  private syncPromises = new Map<string, Promise<void>>();
  private rerunRequested = new Set<string>();
  private statusByBook = new Map<string, SyncStatusPayload>();
  private credsCache = new Map<string, VaultCredentials>();
  private pushDebounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private retryDelayMs = new Map<string, number>();
  private pollIntervalId: ReturnType<typeof setInterval> | null = null;
  private listenersAttached = false;
  private isForeground = true;

  constructor(options?: {
    callWorker?: WorkerCommandCaller;
    fetchImpl?: typeof fetch;
    apiBasePath?: string;
  }) {
    this.callWorker = options?.callWorker ?? callWebWorkerCommand;
    this.fetchImpl = options?.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.apiBasePath = (options?.apiBasePath ?? "/api/sync").replace(/\/+$/, "");
  }

  private async getCredentials(bookKey: string): Promise<VaultCredentials> {
    const clean = bookKey.trim().toLowerCase();
    const cached = this.credsCache.get(clean);
    if (cached) return cached;
    const derived = await deriveVaultCredentials(clean);
    this.credsCache.set(clean, derived);
    return derived;
  }

  private buildHeaders(authToken?: string): Record<string, string> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (authToken) {
      headers.Authorization = `Bearer ${authToken}`;
    }
    const passcode = getStoredVaultPasscode().trim();
    if (passcode) {
      headers["X-Vault-Passcode"] = passcode;
    }
    return headers;
  }

  private async parseErrorFromResponse(res: Response): Promise<TauriCommandError> {
    try {
      const body = (await res.json()) as {
        error?: { code?: string; message?: string };
      };
      if (body?.error?.code) {
        return new TauriCommandError(
          body.error.code,
          body.error.message || `HTTP ${res.status}`
        );
      }
    } catch {
      // Non-JSON response
    }
    if (res.status === 401) {
      return new TauriCommandError("UNAUTHORIZED", "Akses Sync Vault ditolak");
    }
    if (res.status === 403) {
      return new TauriCommandError(
        "PASSCODE_INVALID",
        "Kode akses Sync Vault tidak valid"
      );
    }
    return new TauriCommandError(
      "VAULT_HTTP_ERROR",
      `Sync Vault gagal (HTTP ${res.status})`
    );
  }

  private attachBrowserListeners(): void {
    if (this.listenersAttached || typeof window === "undefined") {
      return;
    }
    this.listenersAttached = true;

    const onVisibility = () => {
      const visible =
        typeof document === "undefined" ||
        document.visibilityState === "visible";
      this.isForeground = visible;
      if (visible) {
        for (const bookId of this.activeBooks) {
          void this.syncBook(bookId);
        }
      }
    };

    const onOnline = () => {
      for (const bookId of this.activeBooks) {
        this.retryDelayMs.delete(bookId);
        void this.syncBook(bookId);
      }
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    window.addEventListener("online", onOnline);

    this.pollIntervalId = setInterval(() => {
      if (!this.isForeground) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      for (const bookId of this.activeBooks) {
        void this.syncBook(bookId);
      }
    }, POLL_INTERVAL_MS);
  }

  private emitStatus(
    bookId: string,
    patch: Partial<SyncStatusPayload>
  ): SyncStatusPayload {
    const validId = validateBookId(bookId);
    const prev = this.statusByBook.get(validId) ?? {
      book_id: validId,
      state: "idle" as const,
      peers: 0,
      last_synced_at: null,
      pending_ops: 0,
      vault_enabled: true,
      needs_migration_prompt: false,
      error_code: null,
      error_message: null,
    };
    const next: SyncStatusPayload = {
      ...prev,
      ...patch,
      book_id: validId,
    };
    this.statusByBook.set(validId, next);
    emitAppEvent(EVENT_SYNC_STATUS, next);
    return next;
  }

  async getSyncStatus(bookId: string): Promise<SyncStatusPayload> {
    const validId = validateBookId(bookId);
    const cached = this.statusByBook.get(validId);
    try {
      const [vaultState, peers] = await Promise.all([
        this.callWorker<VaultSyncState>("get_vault_sync_state", {
          bookId: validId,
        }),
        this.callWorker<PeerInfo[]>("list_peers", { bookId: validId }),
      ]);
      const next: SyncStatusPayload = {
        book_id: validId,
        state: cached?.state ?? "idle",
        peers: peers.length,
        last_synced_at: vaultState.last_synced_at ?? cached?.last_synced_at ?? null,
        pending_ops: vaultState.pending_ops_count,
        vault_enabled: vaultState.enabled,
        needs_migration_prompt: vaultState.needs_migration_prompt,
        error_code: cached?.error_code ?? null,
        error_message: cached?.error_message ?? null,
      };
      this.statusByBook.set(validId, next);
      return next;
    } catch {
      return (
        cached ?? {
          book_id: validId,
          state: "idle",
          peers: 0,
          last_synced_at: null,
          pending_ops: 0,
          vault_enabled: false,
          needs_migration_prompt: false,
          error_code: null,
          error_message: null,
        }
      );
    }
  }

  async checkHealth(): Promise<SyncVaultHealthInfo> {
    try {
      const res = await this.fetchImpl(`${this.apiBasePath}/health`, {
        method: "GET",
      });
      if (!res.ok) {
        return { ok: false, passcode_required: false };
      }
      const data = (await res.json()) as SyncVaultHealthInfo;
      return {
        ok: Boolean(data.ok),
        passcode_required: Boolean(data.passcode_required),
        mode: data.mode,
      };
    } catch {
      return { ok: false, passcode_required: false };
    }
  }

  async startSyncForBook(bookId: string): Promise<void> {
    const validId = validateBookId(bookId);
    this.activeBooks.add(validId);
    this.attachBrowserListeners();
    await this.getSyncStatus(validId);
    void this.syncBook(validId);
  }

  stopSyncForBook(bookId: string): void {
    let validId: string;
    try {
      validId = validateBookId(bookId);
    } catch {
      return;
    }
    this.activeBooks.delete(validId);
    const pushTimer = this.pushDebounceTimers.get(validId);
    if (pushTimer) {
      clearTimeout(pushTimer);
      this.pushDebounceTimers.delete(validId);
    }
    const retryTimer = this.retryTimers.get(validId);
    if (retryTimer) {
      clearTimeout(retryTimer);
      this.retryTimers.delete(validId);
    }
    this.retryDelayMs.delete(validId);
  }

  notifyLocalOpCreated(bookId: string): void {
    let validId: string;
    try {
      validId = validateBookId(bookId);
    } catch {
      return;
    }

    const prev = this.statusByBook.get(validId);
    if (prev && prev.vault_enabled === false) {
      return;
    }

    if (prev) {
      this.emitStatus(validId, {
        pending_ops: (prev.pending_ops ?? 0) + 1,
      });
    }

    const existingTimer = this.pushDebounceTimers.get(validId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      this.pushDebounceTimers.delete(validId);
      void this.syncBook(validId);
    }, PUSH_DEBOUNCE_MS);
    this.pushDebounceTimers.set(validId, timer);
  }

  private scheduleRetry(bookId: string): void {
    if (!this.activeBooks.has(bookId)) return;
    const existing = this.retryTimers.get(bookId);
    if (existing) clearTimeout(existing);

    const prevDelay = this.retryDelayMs.get(bookId) ?? INITIAL_RETRY_MS;
    const nextDelay = Math.min(MAX_RETRY_MS, prevDelay * 2);
    this.retryDelayMs.set(bookId, nextDelay);

    const timer = setTimeout(() => {
      this.retryTimers.delete(bookId);
      if (this.activeBooks.has(bookId)) {
        void this.syncBook(bookId);
      }
    }, prevDelay);
    this.retryTimers.set(bookId, timer);
  }

  async syncBook(bookId: string): Promise<void> {
    const validId = validateBookId(bookId);

    const inFlight = this.syncPromises.get(validId);
    if (inFlight) {
      this.rerunRequested.add(validId);
      await inFlight;
      return;
    }

    const promise = this.runSyncBook(validId);
    this.syncPromises.set(validId, promise);
    try {
      await promise;
    } finally {
      this.syncPromises.delete(validId);
    }
  }

  private async runSyncBook(validId: string): Promise<void> {
    const vaultState = await this.callWorker<VaultSyncState>(
      "get_vault_sync_state",
      { bookId: validId }
    );

    if (!vaultState.enabled) {
      const peers = await this.callWorker<PeerInfo[]>("list_peers", {
        bookId: validId,
      });
      this.emitStatus(validId, {
        state: "idle",
        peers: peers.length,
        pending_ops: vaultState.pending_ops_count,
        last_synced_at: vaultState.last_synced_at,
        vault_enabled: false,
        needs_migration_prompt: vaultState.needs_migration_prompt,
        error_code: null,
        error_message: null,
      });
      return;
    }

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.emitStatus(validId, {
        state: "idle",
        pending_ops: vaultState.pending_ops_count,
        vault_enabled: true,
        needs_migration_prompt: false,
        error_code: "OFFLINE",
        error_message: "Perangkat sedang offline — perubahan disimpan lokal",
      });
      return;
    }

    this.syncingBooks.add(validId);
    this.emitStatus(validId, {
      state: "syncing",
      vault_enabled: true,
      needs_migration_prompt: false,
      pending_ops: vaultState.pending_ops_count,
      error_code: null,
      error_message: null,
    });

    try {
      const meta = await this.callWorker<{
        bookId: string;
        bookName: string;
        bookKind: string;
        bookKey: string;
      }>("get_sync_meta", { bookId: validId });

      const creds = await this.getCredentials(meta.bookKey);
      const vaultOpsUrl = `${this.apiBasePath}/vaults/${creds.vaultId}/ops`;

      // 1. PUSH phase (chunked batches of PUSH_BATCH_SIZE)
      while (true) {
        const unsynced = await this.callWorker<CrdtOp[]>("get_unsynced_ops", {
          bookId: validId,
          limit: PUSH_BATCH_SIZE,
        });
        if (unsynced.length === 0) {
          break;
        }

        const encryptedBatch = await Promise.all(
          unsynced.map((op) => encryptVaultOp(creds, op))
        );

        const pushRes = await this.fetchImpl(vaultOpsUrl, {
          method: "POST",
          headers: this.buildHeaders(creds.authToken),
          body: JSON.stringify({ ops: encryptedBatch }),
        });

        if (!pushRes.ok) {
          throw await this.parseErrorFromResponse(pushRes);
        }

        const pushData = (await pushRes.json()) as PushApiResponse;
        await this.callWorker<void>("mark_ops_synced", {
          bookId: validId,
          hlcTimestamps: unsynced.map((o) => o.hlc_timestamp),
          latestSeq: pushData.latest_seq,
        });

        const midState = await this.callWorker<VaultSyncState>(
          "get_vault_sync_state",
          { bookId: validId }
        );
        this.emitStatus(validId, {
          state: "syncing",
          pending_ops: midState.pending_ops_count,
        });

        if (unsynced.length < PUSH_BATCH_SIZE) {
          break;
        }
      }

      // 2. PULL phase (cursor pagination via monotonic seq)
      let cursor = vaultState.last_pulled_seq;
      const allChangedTables = new Set<string>();

      while (true) {
        const pullUrl = `${vaultOpsUrl}?after_seq=${cursor}&limit=${PULL_BATCH_SIZE}`;
        const pullRes = await this.fetchImpl(pullUrl, {
          method: "GET",
          headers: this.buildHeaders(creds.authToken),
        });

        if (!pullRes.ok) {
          throw await this.parseErrorFromResponse(pullRes);
        }

        const pullData = (await pullRes.json()) as PullApiResponse;
        const records = pullData.ops ?? [];

        if (records.length === 0) {
          if (pullData.latest_seq > cursor) {
            await this.callWorker<CrdtMergeReport>("apply_vault_pulled_ops", {
              bookId: validId,
              ops: [],
              latestSeq: pullData.latest_seq,
            });
            cursor = pullData.latest_seq;
          }
          break;
        }

        const decryptedOps: CrdtOp[] = [];
        for (const rec of records) {
          const decrypted = await decryptVaultOp(creds, rec.ciphertext);
          decryptedOps.push(decrypted);
        }

        const maxBatchSeq = records[records.length - 1].seq;
        const report = await this.callWorker<CrdtMergeReport>(
          "apply_vault_pulled_ops",
          {
            bookId: validId,
            ops: decryptedOps,
            latestSeq: maxBatchSeq,
          }
        );

        for (const t of report.tables) {
          allChangedTables.add(t);
        }

        cursor = maxBatchSeq;
        if (!pullData.has_more) {
          break;
        }
      }

      if (allChangedTables.size > 0) {
        emitAppEvent(EVENT_CRDT_SYNCED, {
          book_id: validId,
          tables: Array.from(allChangedTables),
        });
      }

      this.retryDelayMs.delete(validId);
      const [finalState, peers] = await Promise.all([
        this.callWorker<VaultSyncState>("get_vault_sync_state", {
          bookId: validId,
        }),
        this.callWorker<PeerInfo[]>("list_peers", { bookId: validId }),
      ]);

      this.emitStatus(validId, {
        state: "idle",
        peers: peers.length,
        last_synced_at: finalState.last_synced_at ?? new Date().toISOString(),
        pending_ops: finalState.pending_ops_count,
        vault_enabled: finalState.enabled,
        needs_migration_prompt: finalState.needs_migration_prompt,
        error_code: null,
        error_message: null,
      });
    } catch (err: unknown) {
      const code =
        err instanceof TauriCommandError ? err.code : "NETWORK_ERROR";
      const message =
        err instanceof Error ? err.message : "Gagal terhubung ke Sync Vault";

      const latestState = await this.callWorker<VaultSyncState>(
        "get_vault_sync_state",
        { bookId: validId }
      ).catch(() => vaultState);

      this.emitStatus(validId, {
        state: "error",
        pending_ops: latestState.pending_ops_count,
        vault_enabled: latestState.enabled,
        needs_migration_prompt: latestState.needs_migration_prompt,
        error_code: code,
        error_message: message,
      });

      // Do not aggressively retry auth/passcode errors until user corrects them
      if (
        code !== "PASSCODE_REQUIRED" &&
        code !== "PASSCODE_INVALID" &&
        code !== "UNAUTHORIZED" &&
        code !== "VAULT_NOT_CONFIGURED"
      ) {
        this.scheduleRetry(validId);
      }
    } finally {
      this.syncingBooks.delete(validId);
      if (this.rerunRequested.has(validId)) {
        this.rerunRequested.delete(validId);
        await this.runSyncBook(validId);
      }
    }
  }

  async triggerManualSync(bookId: string): Promise<void> {
    const validId = validateBookId(bookId);
    this.retryDelayMs.delete(validId);
    await this.syncBook(validId);
  }

  async setVaultSyncEnabled(
    bookId: string,
    enabled: boolean
  ): Promise<VaultSyncState> {
    const validId = validateBookId(bookId);
    const updated = await this.callWorker<VaultSyncState>(
      "set_vault_sync_enabled",
      { bookId: validId, enabled }
    );
    this.emitStatus(validId, {
      state: "idle",
      vault_enabled: updated.enabled,
      pending_ops: updated.pending_ops_count,
      last_synced_at: updated.last_synced_at,
      needs_migration_prompt: updated.needs_migration_prompt,
      error_code: null,
      error_message: null,
    });
    if (enabled) {
      void this.syncBook(validId);
    }
    return updated;
  }

  async dismissMigrationPrompt(bookId: string): Promise<void> {
    const validId = validateBookId(bookId);
    await this.callWorker<void>("dismiss_vault_migration_prompt", {
      bookId: validId,
    });
    this.emitStatus(validId, {
      needs_migration_prompt: false,
    });
  }

  async resolvePairingCode(codeOrUrl: string): Promise<{
    code: string;
    lookupId: string;
    payload: InviteTokenPayload;
    expires_at: string;
  }> {
    const code = extractPairingCode(codeOrUrl);
    if (!code) {
      throw new TauriCommandError(
        "INVITE_INVALID",
        "Kode pairing harus 6 karakter (A-Z, a-z, 2-9)"
      );
    }

    const { lookupId } = await derivePairingLinkKeys(code);
    const res = await this.fetchImpl(`${this.apiBasePath}/links/${lookupId}`, {
      method: "GET",
      headers: this.buildHeaders(),
    });

    if (!res.ok) {
      throw await this.parseErrorFromResponse(res);
    }

    const data = (await res.json()) as {
      ciphertext: string;
      expires_at: string;
    };
    const { payload } = await decryptPairingPayload(code, data.ciphertext);

    return {
      code,
      lookupId,
      expires_at: data.expires_at,
      payload: {
        v: 3,
        book_id: validateBookId(payload.b),
        book_name: payload.n,
        book_key: payload.k.trim().toLowerCase(),
        book_kind: payload.t || "PERSONAL",
        is_permanent: false,
        inviter_node_addr: {
          node_id: "",
          relay_url: null,
          direct_addrs: ["sync-vault:v1"],
        },
        expires_at: data.expires_at,
      },
    };
  }

  async consumePairingCode(lookupId: string): Promise<void> {
    try {
      await this.fetchImpl(`${this.apiBasePath}/links/${lookupId}`, {
        method: "DELETE",
        headers: this.buildHeaders(),
      });
    } catch {
      // Best-effort cleanup; server also auto-expires after 3 minutes
    }
  }

  async createSyncLink(bookId: string): Promise<InviteResponse> {
    const validId = validateBookId(bookId);

    // Ensure Sync Vault is enabled for this Book so the recipient can pull its Ops
    const state = await this.callWorker<VaultSyncState>(
      "get_vault_sync_state",
      { bookId: validId }
    );
    if (!state.enabled) {
      await this.setVaultSyncEnabled(validId, true);
    }

    const meta = await this.callWorker<{
      bookId: string;
      bookName: string;
      bookKind: string;
      bookKey: string;
      localNodeId: string;
    }>("get_sync_meta", { bookId: validId });

    const payload = toSyncLinkPayload({
      bookId: validId,
      bookName: meta.bookName,
      bookKey: meta.bookKey,
      bookKind: meta.bookKind,
    });

    const recoveryToken = encodeInviteToken(payload);
    const recoveryUrl = buildInviteShareUrl(payload);

    // Push pending local Ops so the joining Device immediately gets fresh data
    void this.syncBook(validId);

    // Store encrypted payload behind a 6-char ephemeral pairing code (3-min TTL)
    let createdCode: string | null = null;
    let expiresAt = "";
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      const candidate = generatePairingCode();
      const encrypted = await encryptPairingPayload(candidate, payload);
      const res = await this.fetchImpl(`${this.apiBasePath}/links`, {
        method: "POST",
        headers: this.buildHeaders(),
        body: JSON.stringify(encrypted),
      });

      if (res.status === 409) {
        continue;
      }
      if (!res.ok) {
        lastError = await this.parseErrorFromResponse(res);
        break;
      }

      const data = (await res.json()) as { expires_at: string };
      createdCode = candidate;
      expiresAt = data.expires_at;
      break;
    }

    if (!createdCode) {
      throw (
        lastError ??
        new TauriCommandError(
          "VAULT_HTTP_ERROR",
          "Gagal membuat kode pairing 6 karakter"
        )
      );
    }

    const shortUrl = buildPairingShareUrl(createdCode);

    return {
      qr_json: shortUrl,
      invite_url: shortUrl,
      pairing_code: createdCode,
      token: recoveryToken,
      recovery_url: recoveryUrl,
      expires_at: expiresAt,
      node_id: meta.localNodeId,
      is_permanent: false,
    };
  }

  async joinBookFromSyncLink(
    rawLinkOrToken: string,
    overrideKind?: BookKind
  ): Promise<BookMetadata> {
    let parsed: InviteTokenPayload;
    let pairingLookupIdToConsume: string | null = null;

    const pairingCode = extractPairingCode(rawLinkOrToken);
    if (pairingCode) {
      const resolved = await this.resolvePairingCode(pairingCode);
      parsed = resolved.payload;
      pairingLookupIdToConsume = resolved.lookupId;
    } else {
      parsed = decodeInviteToken(rawLinkOrToken);
    }

    if (!parsed.book_key || parsed.book_key.trim().length !== 64) {
      throw new TauriCommandError(
        "INVITE_INVALID",
        "Sync Link tidak memiliki Book Key yang valid"
      );
    }

    const joined = await this.callWorker<BookMetadata>("sync_join_book", {
      bookId: parsed.book_id,
      bookName: parsed.book_name,
      bookKey: parsed.book_key,
      kind: (overrideKind ?? parsed.book_kind ?? "PERSONAL") as BookKind,
    });

    // Delete ephemeral pairing mapping right after Book Key is persisted locally
    if (pairingLookupIdToConsume) {
      await this.consumePairingCode(pairingLookupIdToConsume);
    }

    this.activeBooks.add(joined.id);
    this.attachBrowserListeners();

    // Immediately pull full history & push this Device's profile Op
    await this.syncBook(joined.id);

    // Re-read Book metadata in case a synced book_meta Op updated its name/kind
    const books = await this.callWorker<BookMetadata[]>("list_books");
    return books.find((b) => b.id === joined.id) ?? joined;
  }

  async purgeBookVault(bookId: string): Promise<boolean> {
    const validId = validateBookId(bookId);
    const meta = await this.callWorker<{
      bookKey: string;
    }>("get_sync_meta", { bookId: validId });

    const creds = await this.getCredentials(meta.bookKey);
    const res = await this.fetchImpl(
      `${this.apiBasePath}/vaults/${creds.vaultId}`,
      {
        method: "DELETE",
        headers: this.buildHeaders(creds.authToken),
      }
    );

    if (!res.ok) {
      throw await this.parseErrorFromResponse(res);
    }

    const data = (await res.json()) as { purged?: boolean };
    return Boolean(data.purged);
  }

  setAppForeground(isForeground: boolean): void {
    this.isForeground = isForeground;
    if (isForeground) {
      for (const bookId of this.activeBooks) {
        void this.syncBook(bookId);
      }
    }
  }

  dispose(): void {
    if (this.pollIntervalId) {
      clearInterval(this.pollIntervalId);
      this.pollIntervalId = null;
    }
    for (const timer of this.pushDebounceTimers.values()) {
      clearTimeout(timer);
    }
    for (const timer of this.retryTimers.values()) {
      clearTimeout(timer);
    }
    this.pushDebounceTimers.clear();
    this.retryTimers.clear();
    this.activeBooks.clear();
  }
}

let singletonSyncVaultEngine: SyncVaultEngine | null = null;

export function getSyncVaultEngine(): SyncVaultEngine {
  if (!singletonSyncVaultEngine) {
    singletonSyncVaultEngine = new SyncVaultEngine();
  }
  return singletonSyncVaultEngine;
}
