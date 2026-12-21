import { describe, expect, it } from "vitest";
import {
  InMemorySyncVaultStore,
  handleSyncVaultRequest,
} from "../../../worker/sync-vault";
import { WebSqliteEngine } from "../../web-worker/sqlite-engine";
import { SyncVaultEngine } from "../sync-vault-engine";
import { DEFAULT_CASH_ACCOUNT_ID } from "../web-core";

function createTestFetch(store: InMemorySyncVaultStore): typeof fetch {
  return async (input, init) => {
    const urlStr =
      typeof input === "string"
        ? input.startsWith("http")
          ? input
          : `https://local.test${input}`
        : input instanceof URL
          ? input.toString()
          : input.url;
    const req = new Request(urlStr, init);
    return handleSyncVaultRequest(req, {}, store);
  };
}

describe("End-to-End Two-Device Encrypted Sync Vault", () => {
  it("synchronizes transactions, renameBook (book_meta), and device names (device_profile) asynchronously while zero-knowledge", async () => {
    const vaultStore = new InMemorySyncVaultStore();
    const fetchImpl = createTestFetch(vaultStore);

    const dbA = new WebSqliteEngine();
    const dbB = new WebSqliteEngine();
    await Promise.all([dbA.init(), dbB.init()]);

    const syncA = new SyncVaultEngine({
      callWorker: (cmd, args) => dbA.dispatch(cmd, args) as Promise<never>,
      fetchImpl,
    });
    const syncB = new SyncVaultEngine({
      callWorker: (cmd, args) => dbB.dispatch(cmd, args) as Promise<never>,
      fetchImpl,
    });

    // 1. Device A creates a Book (auto-sync enabled by default), renames it, sets device name, and adds data
    const bookA = await dbA.createBook("Kas Awal", "PERSONAL");
    await dbA.setDeviceName(bookA.id, "Laptop Kerja A");
    await dbA.renameBook(bookA.id, "Kas Keluarga Synced");
    const cat = await dbA.upsertCategory(bookA.id, {
      name: "Makan Siang",
      kind: "EXPENSE",
    });
    await dbA.addTransaction(bookA.id, {
      account_id: DEFAULT_CASH_ACCOUNT_ID,
      category_id: cat.id,
      amount: -45000,
      tx_type: "EXPENSE",
      note: "Nasi Padang Rahasia",
      tx_date: "2026-12-20",
    });

    // 2. Device A pushes to Sync Vault and generates a permanent Sync Link
    const link = await syncA.createSyncLink(bookA.id);
    await syncA.syncBook(bookA.id);

    const stateAfterPushA = await dbA.getVaultSyncState(bookA.id);
    expect(stateAfterPushA.pending_ops_count).toBe(0);

    // 3. Verify Strict Zero-Knowledge on the server store
    const metaA = await dbA.getSyncMeta(bookA.id);
    const { deriveVaultCredentials } = await import("../sync-vault-crypto");
    const creds = await deriveVaultCredentials(metaA.bookKey);
    const rawVaultDump = await vaultStore.pullOps(creds.vaultId, 0, 500);
    expect(rawVaultDump.ops.length).toBeGreaterThanOrEqual(5);
    const serializedStore = JSON.stringify(rawVaultDump.ops);
    expect(serializedStore).not.toContain("Nasi Padang Rahasia");
    expect(serializedStore).not.toContain("Kas Keluarga Synced");
    expect(serializedStore).not.toContain("Laptop Kerja A");
    expect(serializedStore).not.toContain("45000");

    // 4. Device A is now offline; Device B joins asynchronously via Sync Link
    const joinedBookB = await syncB.joinBookFromSyncLink(
      link.invite_url || link.qr_json
    );
    expect(joinedBookB.id).toBe(bookA.id);
    expect(joinedBookB.name).toBe("Kas Keluarga Synced");

    const balancesB = await dbB.getAccountBalances(bookA.id);
    expect(balancesB[0].current_balance).toBe(-45000);

    // Device B sees Device A's human-readable name in listPeers and monthly report
    const peersOnB = await dbB.listPeers(bookA.id);
    expect(peersOnB.some((p) => p.device_name === "Laptop Kerja A")).toBe(true);

    const reportOnB = await dbB.getMonthlyReport(bookA.id, "2026-12");
    expect(
      reportOnB.device_contributions.some(
        (d) => d.device_name === "Laptop Kerja A" && d.total_expense === 45000
      )
    ).toBe(true);

    // 5. Device B sets its own name & adds an INCOME transaction, then pushes
    await dbB.setDeviceName(bookA.id, "HP Pasangan B");
    const incomeCat = await dbB.upsertCategory(bookA.id, {
      name: "Gaji",
      kind: "INCOME",
    });
    await dbB.addTransaction(bookA.id, {
      account_id: DEFAULT_CASH_ACCOUNT_ID,
      category_id: incomeCat.id,
      amount: 500000,
      tx_type: "INCOME",
      note: "Bonus Proyek",
      tx_date: "2026-12-21",
    });
    await syncB.syncBook(bookA.id);

    // 6. Device A comes back online and pulls Device B's changes
    await syncA.syncBook(bookA.id);

    const balancesA = await dbA.getAccountBalances(bookA.id);
    expect(balancesA[0].current_balance).toBe(455000);

    const peersOnA = await dbA.listPeers(bookA.id);
    expect(peersOnA.some((p) => p.device_name === "HP Pasangan B")).toBe(true);

    // 7. Purge Vault wipes cloud data
    const purged = await syncA.purgeBookVault(bookA.id);
    expect(purged).toBe(true);
    const afterPurge = await vaultStore.pullOps(creds.vaultId, 0, 500);
    expect(afterPurge.ops).toHaveLength(0);

    syncA.dispose();
    syncB.dispose();
  });

  it("respects Local-Only Book mode and supports restoring .fmm.enc as an independent copy", async () => {
    const vaultStore = new InMemorySyncVaultStore();
    const fetchImpl = createTestFetch(vaultStore);

    const db = new WebSqliteEngine();
    await db.init();
    const sync = new SyncVaultEngine({
      callWorker: (cmd, args) => db.dispatch(cmd, args) as Promise<never>,
      fetchImpl,
    });

    // Local-Only Book never pushes to Sync Vault
    const localBook = await db.createBook("Rahasia Lokal", "PERSONAL", true);
    const state = await db.getVaultSyncState(localBook.id);
    expect(state.enabled).toBe(false);
    await sync.syncBook(localBook.id);
    expect(
      (await db.getVaultSyncState(localBook.id)).pending_ops_count
    ).toBeGreaterThan(0);

    // Export & restore as copy -> new book_id, new book_key, local-only
    const encryptedBytes = await db.exportBookEncryptedBytes(
      localBook.id,
      "passphrase123"
    );
    const copyBook = await db.importBookEncryptedBytes(
      encryptedBytes,
      "passphrase123",
      undefined,
      true
    );
    expect(copyBook.id).not.toBe(localBook.id);
    expect(copyBook.name).toContain("(Salinan)");
    expect((await db.getVaultSyncState(copyBook.id)).enabled).toBe(false);

    sync.dispose();
  });

  it("pairs two devices via 6-char ephemeral code, hides secrets in Turso, and deletes the code on join", async () => {
    const vaultStore = new InMemorySyncVaultStore();
    const fetchImpl = createTestFetch(vaultStore);

    const dbA = new WebSqliteEngine();
    const dbB = new WebSqliteEngine();
    await Promise.all([dbA.init(), dbB.init()]);

    const syncA = new SyncVaultEngine({
      callWorker: (cmd, args) => dbA.dispatch(cmd, args) as Promise<never>,
      fetchImpl,
    });
    const syncB = new SyncVaultEngine({
      callWorker: (cmd, args) => dbB.dispatch(cmd, args) as Promise<never>,
      fetchImpl,
    });

    const bookA = await dbA.createBook("Kas Pendek 6 Char", "PERSONAL");
    const link = await syncA.createSyncLink(bookA.id);
    expect(link.pairing_code).toMatch(/^[A-Za-z2-9]{6}$/);
    expect(link.invite_url).toMatch(/\/#\/i\/[A-Za-z2-9]{6}$/);
    expect(link.is_permanent).toBe(false);
    await syncA.syncBook(bookA.id);

    // Device B previews via 6-char code alone
    const preview = await syncB.resolvePairingCode(link.pairing_code!);
    expect(preview.payload.book_name).toBe("Kas Pendek 6 Char");

    // Device B joins via 6-char code -> consumes & deletes the link
    const joined = await syncB.joinBookFromSyncLink(link.pairing_code!);
    expect(joined.id).toBe(bookA.id);

    // Reusing the same 6-char code now fails (one-time use)
    await expect(
      syncB.resolvePairingCode(link.pairing_code!)
    ).rejects.toThrow();

    syncA.dispose();
    syncB.dispose();
  });
});
