import { describe, expect, it } from "vitest";
import {
  InMemorySyncVaultStore,
  MAX_VAULT_BATCH_OPS,
  handleSyncVaultRequest,
} from "../../../worker/sync-vault";
import { randomHex } from "../web-core";

describe("Cloudflare Worker Sync Vault HTTP API", () => {
  const vaultId = randomHex(32);
  const authToken = randomHex(32);
  const wrongToken = randomHex(32);

  const makeReq = (
    path: string,
    init?: RequestInit & { token?: string; passcode?: string }
  ) => {
    const headers = new Headers(init?.headers);
    if (init?.token !== undefined) {
      headers.set("Authorization", `Bearer ${init.token}`);
    }
    if (init?.passcode !== undefined) {
      headers.set("X-Vault-Passcode", init.passcode);
    }
    return new Request(`https://app.example.com${path}`, {
      ...init,
      headers,
    });
  };

  it("reports health and passcode requirement status", async () => {
    const store = new InMemorySyncVaultStore();
    const resPublic = await handleSyncVaultRequest(
      makeReq("/api/sync/health"),
      {},
      store
    );
    expect(resPublic.status).toBe(200);
    expect(await resPublic.json()).toEqual({
      ok: true,
      passcode_required: false,
      mode: "memory",
    });

    const resPrivate = await handleSyncVaultRequest(
      makeReq("/api/sync/health"),
      { SYNC_ACCESS_PASSCODE: "secret-123" },
      store
    );
    expect(resPrivate.status).toBe(200);
    expect(await resPrivate.json()).toEqual({
      ok: true,
      passcode_required: true,
      mode: "memory",
    });
  });

  it("enforces optional SYNC_ACCESS_PASSCODE when configured", async () => {
    const store = new InMemorySyncVaultStore();
    const env = { SYNC_ACCESS_PASSCODE: "keluarga-2026" };

    const missing = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops`, { token: authToken }),
      env,
      store
    );
    expect(missing.status).toBe(401);
    expect((await missing.json()).error.code).toBe("PASSCODE_REQUIRED");

    const invalid = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops`, {
        token: authToken,
        passcode: "wrong",
      }),
      env,
      store
    );
    expect(invalid.status).toBe(403);
    expect((await invalid.json()).error.code).toBe("PASSCODE_INVALID");

    const ok = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops`, {
        token: authToken,
        passcode: "keluarga-2026",
      }),
      env,
      store
    );
    expect(ok.status).toBe(200);
  });

  it("supports TOFU vault binding, idempotent push, cursor pagination, auth check, and Purge Vault", async () => {
    const store = new InMemorySyncVaultStore();
    const op1 = { op_id: randomHex(32), ciphertext: "Y2lwaGVyMQ==" };
    const op2 = { op_id: randomHex(32), ciphertext: "Y2lwaGVyMg==" };
    const op3 = { op_id: randomHex(32), ciphertext: "Y2lwaGVyMw==" };

    // 1. Push first batch
    const push1 = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops`, {
        method: "POST",
        token: authToken,
        body: JSON.stringify({ ops: [op1, op2] }),
      }),
      {},
      store
    );
    expect(push1.status).toBe(200);
    expect(await push1.json()).toEqual({
      accepted: 2,
      duplicates: 0,
      latest_seq: 2,
    });

    // 2. Duplicate + new op push
    const push2 = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops`, {
        method: "POST",
        token: authToken,
        body: JSON.stringify({ ops: [op2, op3] }),
      }),
      {},
      store
    );
    expect(push2.status).toBe(200);
    expect(await push2.json()).toEqual({
      accepted: 1,
      duplicates: 1,
      latest_seq: 3,
    });

    // 3. Wrong auth token rejected on pull, push, and delete
    for (const method of ["GET", "POST", "DELETE"] as const) {
      const target =
        method === "DELETE"
          ? `/api/sync/vaults/${vaultId}`
          : `/api/sync/vaults/${vaultId}/ops`;
      const bad = await handleSyncVaultRequest(
        makeReq(target, {
          method,
          token: wrongToken,
          body: method === "POST" ? JSON.stringify({ ops: [op1] }) : undefined,
        }),
        {},
        store
      );
      expect(bad.status).toBe(401);
    }

    // 4. Cursor pagination pull (limit=2 then after_seq=2)
    const pullPage1 = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops?after_seq=0&limit=2`, {
        token: authToken,
      }),
      {},
      store
    );
    expect(pullPage1.status).toBe(200);
    const p1 = await pullPage1.json();
    expect(p1.ops).toHaveLength(2);
    expect(p1.has_more).toBe(true);
    expect(p1.latest_seq).toBe(3);

    const pullPage2 = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops?after_seq=2&limit=2`, {
        token: authToken,
      }),
      {},
      store
    );
    const p2 = await pullPage2.json();
    expect(p2.ops).toHaveLength(1);
    expect(p2.ops[0].op_id).toBe(op3.op_id);
    expect(p2.has_more).toBe(false);

    // 5. Purge Vault
    const delRes = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}`, {
        method: "DELETE",
        token: authToken,
      }),
      {},
      store
    );
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ purged: true });

    const afterPurge = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops?after_seq=0`, {
        token: authToken,
      }),
      {},
      store
    );
    expect(await afterPurge.json()).toEqual({
      ops: [],
      latest_seq: 0,
      has_more: false,
    });
  });

  it("rejects oversized batches exceeding MAX_VAULT_BATCH_OPS", async () => {
    const store = new InMemorySyncVaultStore();
    const hugeOps = Array.from({ length: MAX_VAULT_BATCH_OPS + 1 }, () => ({
      op_id: randomHex(32),
      ciphertext: "YWJj",
    }));

    const res = await handleSyncVaultRequest(
      makeReq(`/api/sync/vaults/${vaultId}/ops`, {
        method: "POST",
        token: authToken,
        body: JSON.stringify({ ops: hugeOps }),
      }),
      {},
      store
    );
    expect(res.status).toBe(400);
    expect((await res.json()).error.code).toBe("BATCH_TOO_LARGE");
  });

  it("supports ephemeral 3-minute pairing links: create, collision 409, peek, delete, and lazy expiry", async () => {
    const store = new InMemorySyncVaultStore();
    const lookupId = randomHex(32);

    const create1 = await handleSyncVaultRequest(
      makeReq("/api/sync/links", {
        method: "POST",
        body: JSON.stringify({ lookup_id: lookupId, ciphertext: "ZW5jLXBheWxvYWQ=" }),
      }),
      {},
      store
    );
    expect(create1.status).toBe(201);
    const c1 = await create1.json();
    expect(c1.ttl_secs).toBe(180);
    expect(c1.lookup_id).toBe(lookupId);

    // Collision returns 409
    const dup = await handleSyncVaultRequest(
      makeReq("/api/sync/links", {
        method: "POST",
        body: JSON.stringify({ lookup_id: lookupId, ciphertext: "ZW5jLXBheWxvYWQ=" }),
      }),
      {},
      store
    );
    expect(dup.status).toBe(409);

    // Peek does NOT delete
    const peek1 = await handleSyncVaultRequest(
      makeReq(`/api/sync/links/${lookupId}`),
      {},
      store
    );
    expect(peek1.status).toBe(200);
    expect((await peek1.json()).ciphertext).toBe("ZW5jLXBheWxvYWQ=");

    const peek2 = await handleSyncVaultRequest(
      makeReq(`/api/sync/links/${lookupId}`),
      {},
      store
    );
    expect(peek2.status).toBe(200);

    // Delete consumes the link
    const del = await handleSyncVaultRequest(
      makeReq(`/api/sync/links/${lookupId}`, { method: "DELETE" }),
      {},
      store
    );
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ deleted: true });

    const afterDel = await handleSyncVaultRequest(
      makeReq(`/api/sync/links/${lookupId}`),
      {},
      store
    );
    expect(afterDel.status).toBe(404);

    // Already-expired row is pruned on lookup
    const expiredId = randomHex(32);
    await store.createLink(expiredId, "b2xk", Date.now() - 1000, Date.now() - 2000, new Date().toISOString());
    const expiredRes = await handleSyncVaultRequest(
      makeReq(`/api/sync/links/${expiredId}`),
      {},
      store
    );
    expect(expiredRes.status).toBe(404);
  });
});
