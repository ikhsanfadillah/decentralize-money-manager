import {
  TursoSyncVaultStore,
  handleSyncVaultRequest,
  type SyncVaultEnv,
} from "./sync-vault";

interface AssetFetcher {
  fetch(request: Request): Promise<Response>;
}

export interface WorkerEnv extends SyncVaultEnv {
  ASSETS: AssetFetcher;
}

let cachedStore: { key: string; store: TursoSyncVaultStore } | null = null;

function getTursoStore(env: WorkerEnv): TursoSyncVaultStore | null {
  const url = env.TURSO_DATABASE_URL?.trim();
  if (!url) return null;
  const token = env.TURSO_AUTH_TOKEN?.trim() ?? "";
  const cacheKey = `${url}::${token}`;
  if (cachedStore && cachedStore.key === cacheKey) {
    return cachedStore.store;
  }
  const store = new TursoSyncVaultStore(url, token || undefined);
  cachedStore = { key: cacheKey, store };
  return store;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/sync")) {
      let store: TursoSyncVaultStore | null = null;
      try {
        store = getTursoStore(env);
      } catch (err: unknown) {
        console.error(
          "[sync-vault] Invalid TURSO_DATABASE_URL configuration:",
          err instanceof Error ? err.name : "Error"
        );
        return new Response(
          JSON.stringify({
            error: {
              code: "VAULT_MISCONFIGURED",
              message: "Konfigurasi TURSO_DATABASE_URL pada Worker tidak valid",
            },
          }),
          {
            status: 503,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          }
        );
      }
      if (!store) {
        return new Response(
          JSON.stringify({
            error: {
              code: "VAULT_NOT_CONFIGURED",
              message: "TURSO_DATABASE_URL belum dikonfigurasi pada Worker",
            },
          }),
          {
            status: 503,
            headers: {
              "Content-Type": "application/json; charset=utf-8",
              "Cache-Control": "no-store",
            },
          }
        );
      }
      return handleSyncVaultRequest(request, env, store);
    }

    return env.ASSETS.fetch(request);
  },
};
