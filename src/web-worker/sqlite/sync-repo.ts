import type { Database } from "@sqlite.org/sqlite-wasm";
import { TauriCommandError } from "../../lib/tauri-api";
import { nowIso8601, randomHex, systemNowMs } from "../../lib/web-core";
import type { CrdtOp } from "../crdt-merge";
import {
  loadClockFromDb,
  saveClockToDb,
  writeLocalBookMetaOp,
  writeLocalDeviceProfileOp,
  type LocalOpBroadcastFn,
} from "./crdt-ops";

export interface VaultSyncState {
  enabled: boolean;
  last_pulled_seq: number;
  last_synced_at: string | null;
  pending_ops_count: number;
  needs_migration_prompt: boolean;
}

export function getOrCreateBookKeyInDb(db: Database): string {
  let key = db.selectValue(
    "SELECT value FROM meta WHERE key = 'book_key'"
  ) as string | undefined;

  if (!key || key.trim().length !== 64) {
    key = randomHex(32);
    db.exec({
      sql: `INSERT INTO meta (key, value) VALUES ('book_key', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      bind: [key],
    });
  }
  return key;
}

export function setPreferredHubInDb(
  db: Database,
  hubNodeId: string | null
): void {
  const cleanHub =
    hubNodeId && hubNodeId.trim() !== "" ? hubNodeId.trim() : null;
  if (cleanHub) {
    db.exec({
      sql: `INSERT INTO meta (key, value) VALUES ('preferred_hub_node_id', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      bind: [cleanHub],
    });
  } else {
    db.exec("DELETE FROM meta WHERE key = 'preferred_hub_node_id'");
  }
}

export function recordPeerSeenInDb(
  writeDb: Database,
  args: {
    nodeId: string;
    deviceId?: string | null;
    deviceName?: string | null;
  }
): void {
  writeDb.exec({
    sql: `INSERT INTO sync_peers (node_id, device_id, last_seen_at, device_name)
          VALUES (?1, ?2, ?3, ?4)
          ON CONFLICT(node_id) DO UPDATE SET
             device_id = COALESCE(excluded.device_id, sync_peers.device_id),
             last_seen_at = excluded.last_seen_at,
             device_name = COALESCE(excluded.device_name, sync_peers.device_name)`,
    bind: [
      args.nodeId,
      args.deviceId ?? null,
      nowIso8601(),
      args.deviceName ?? null,
    ],
  });
}

export function getSyncPeersInDb(db: Database): Array<{
  node_id: string;
  device_id: string | null;
  last_seen_at: string | null;
  device_name: string | null;
  custom_alias: string | null;
}> {
  const localDevId =
    (db.selectValue("SELECT value FROM meta WHERE key = 'device_id'") as
      | string
      | undefined) ?? "";

  const rows = db.selectArrays(
    `SELECT node_id, device_id, last_seen_at, device_name, custom_alias
     FROM sync_peers
     WHERE COALESCE(device_id, node_id) != ?1
     ORDER BY last_seen_at DESC`,
    [localDevId]
  );
  return rows.map((r) => ({
    node_id: String(r[0]),
    device_id: r[1] !== null ? String(r[1]) : null,
    last_seen_at: r[2] !== null ? String(r[2]) : null,
    device_name: r[3] !== null ? String(r[3]) : null,
    custom_alias: r[4] !== null ? String(r[4]) : null,
  }));
}

export function getDeviceIdentityInDb(db: Database): {
  device_id: string;
  device_name: string;
} {
  const deviceId =
    (db.selectValue("SELECT value FROM meta WHERE key = 'device_id'") as string) ||
    "00000000";
  const deviceName =
    (db.selectValue(
      "SELECT value FROM meta WHERE key = 'device_name'"
    ) as string) || "Perangkat Ini";
  return { device_id: deviceId, device_name: deviceName };
}

export function setDeviceNameInDb(
  writeDb: Database,
  deviceName: string,
  bookId?: string,
  onOp?: LocalOpBroadcastFn
): void {
  const trimmed = deviceName.trim();
  if (!trimmed) {
    throw new TauriCommandError(
      "VALIDATION_ERROR",
      "Nama perangkat tidak boleh kosong"
    );
  }
  if (trimmed.length > 64) {
    throw new TauriCommandError(
      "VALIDATION_ERROR",
      "Nama perangkat maksimal 64 karakter"
    );
  }

  writeDb.transaction("IMMEDIATE", (tx) => {
    const clock = loadClockFromDb(tx);
    const hlc = clock.tick(systemNowMs()).toString();
    const deviceId = clock.deviceId();
    writeLocalDeviceProfileOp(
      tx,
      {
        id: deviceId,
        device_id: deviceId,
        device_name: trimmed,
        updated_hlc: hlc,
      },
      deviceId,
      bookId,
      onOp
    );
    saveClockToDb(tx, clock);
  });
}

export function setPeerCustomAliasInDb(
  writeDb: Database,
  nodeId: string,
  customAlias: string | null
): void {
  const trimmedNode = nodeId.trim();
  const sanitizedAlias = customAlias?.trim() ? customAlias.trim() : null;
  if (sanitizedAlias && sanitizedAlias.length > 64) {
    throw new TauriCommandError(
      "VALIDATION_ERROR",
      "Nama alias maksimal 64 karakter"
    );
  }
  writeDb.exec({
    sql: "UPDATE sync_peers SET custom_alias = ?1 WHERE node_id = ?2",
    bind: [sanitizedAlias, trimmedNode],
  });
}

export function getVaultSyncStateInDb(db: Database): VaultSyncState {
  const enabledRaw = db.selectValue(
    "SELECT value FROM meta WHERE key = 'vault_sync_enabled'"
  ) as string | undefined;
  const lastPulledRaw = db.selectValue(
    "SELECT value FROM meta WHERE key = 'last_pulled_seq'"
  ) as string | undefined;
  const lastSyncedAt =
    (db.selectValue("SELECT value FROM meta WHERE key = 'last_synced_at'") as
      | string
      | undefined) ?? null;
  const promptedRaw = db.selectValue(
    "SELECT value FROM meta WHERE key = 'vault_migration_prompted'"
  ) as string | undefined;

  const pendingOpsCount = Number(
    db.selectValue("SELECT COUNT(*) FROM crdt_oplog WHERE synced_to_vault = 0") ??
      0
  );

  const enabled = enabledRaw === "1";
  const lastPulledSeq = Number(lastPulledRaw ?? 0);

  return {
    enabled,
    last_pulled_seq: Number.isFinite(lastPulledSeq) ? lastPulledSeq : 0,
    last_synced_at: lastSyncedAt,
    pending_ops_count: pendingOpsCount,
    needs_migration_prompt: !enabled && promptedRaw === "0",
  };
}

export function setVaultSyncEnabledInDb(
  writeDb: Database,
  enabled: boolean,
  bookId?: string,
  onOp?: LocalOpBroadcastFn
): VaultSyncState {
  writeDb.transaction("IMMEDIATE", (tx) => {
    tx.exec({
      sql: `INSERT INTO meta (key, value) VALUES ('vault_sync_enabled', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      bind: [enabled ? "1" : "0"],
    });
    tx.exec({
      sql: `INSERT INTO meta (key, value) VALUES ('vault_migration_prompted', '1')
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    });

    if (enabled) {
      getOrCreateBookKeyInDb(tx);

      // Ensure legacy Books emit initial book_meta & device_profile Ops on first Sync Vault enable
      const clock = loadClockFromDb(tx);
      const deviceId = clock.deviceId();
      let clockDirty = false;

      const hasBookMeta = Number(
        tx.selectValue(
          "SELECT COUNT(*) FROM crdt_oplog WHERE table_name = 'book_meta'"
        ) ?? 0
      );
      if (hasBookMeta === 0) {
        const bookName =
          (tx.selectValue("SELECT value FROM meta WHERE key = 'book_name'") as
            | string
            | undefined) || "Buku Keuangan";
        const bookKind =
          (tx.selectValue("SELECT value FROM meta WHERE key = 'book_kind'") as
            | string
            | undefined) || "PERSONAL";
        writeLocalBookMetaOp(
          tx,
          {
            id: "book_meta",
            name: bookName,
            kind: bookKind,
            updated_hlc: clock.tick(systemNowMs()).toString(),
          },
          deviceId,
          bookId,
          onOp
        );
        clockDirty = true;
      }

      const hasDevProfile = Number(
        tx.selectValue(
          "SELECT COUNT(*) FROM crdt_oplog WHERE table_name = 'device_profile' AND row_id = ?1",
          [deviceId]
        ) ?? 0
      );
      if (hasDevProfile === 0) {
        const deviceName =
          (tx.selectValue("SELECT value FROM meta WHERE key = 'device_name'") as
            | string
            | undefined) || "Perangkat Ini";
        writeLocalDeviceProfileOp(
          tx,
          {
            id: deviceId,
            device_id: deviceId,
            device_name: deviceName,
            updated_hlc: clock.tick(systemNowMs()).toString(),
          },
          deviceId,
          bookId,
          onOp
        );
        clockDirty = true;
      }

      if (clockDirty) {
        saveClockToDb(tx, clock);
      }
    }
  });

  return getVaultSyncStateInDb(writeDb);
}

export function dismissVaultMigrationPromptInDb(writeDb: Database): void {
  writeDb.exec({
    sql: `INSERT INTO meta (key, value) VALUES ('vault_migration_prompted', '1')
          ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  });
}

export function getUnsyncedOpsInDb(db: Database, limit = 200): CrdtOp[] {
  const clamped = Math.min(500, Math.max(1, limit));
  const rows = db.selectArrays(
    `SELECT hlc_timestamp, table_name, row_id, payload_json, device_id
     FROM crdt_oplog
     WHERE synced_to_vault = 0
     ORDER BY hlc_timestamp ASC
     LIMIT ?1`,
    [clamped]
  );
  return rows.map((r) => ({
    hlc_timestamp: String(r[0]),
    table_name: String(r[1]),
    row_id: String(r[2]),
    payload_json: String(r[3]),
    device_id: String(r[4]),
  }));
}

export function markOpsSyncedInDb(
  writeDb: Database,
  hlcTimestamps: string[],
  latestSeq?: number
): void {
  writeDb.transaction("IMMEDIATE", (tx) => {
    for (const hlc of hlcTimestamps) {
      tx.exec({
        sql: "UPDATE crdt_oplog SET synced_to_vault = 1 WHERE hlc_timestamp = ?1",
        bind: [hlc],
      });
    }
    tx.exec({
      sql: `INSERT INTO meta (key, value) VALUES ('last_synced_at', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      bind: [nowIso8601()],
    });
    if (typeof latestSeq === "number" && Number.isFinite(latestSeq) && latestSeq >= 0) {
      const currentRaw = Number(
        tx.selectValue("SELECT value FROM meta WHERE key = 'last_pulled_seq'") ?? 0
      );
      if (latestSeq > currentRaw && hlcTimestamps.length === 0) {
        tx.exec({
          sql: `INSERT INTO meta (key, value) VALUES ('last_pulled_seq', ?1)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          bind: [String(latestSeq)],
        });
      }
    }
  });
}

export function updateLastPulledSeqInDb(
  writeDb: Database,
  latestSeq: number
): void {
  writeDb.transaction("IMMEDIATE", (tx) => {
    const current = Number(
      tx.selectValue("SELECT value FROM meta WHERE key = 'last_pulled_seq'") ?? 0
    );
    const next = Math.max(current, latestSeq);
    tx.exec({
      sql: `INSERT INTO meta (key, value) VALUES ('last_pulled_seq', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      bind: [String(next)],
    });
    tx.exec({
      sql: `INSERT INTO meta (key, value) VALUES ('last_synced_at', ?1)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      bind: [nowIso8601()],
    });
  });
}
