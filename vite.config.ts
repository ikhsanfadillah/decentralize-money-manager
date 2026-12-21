import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import type http from "node:http";
import {
  InMemorySyncVaultStore,
  TursoSyncVaultStore,
  handleSyncVaultRequest,
  type SyncVaultEnv,
  type SyncVaultStore,
} from "./worker/sync-vault.ts";

const host = process.env.TAURI_DEV_HOST;

function readDevVarsFile(): Record<string, string> {
  const vars: Record<string, string> = {};
  const candidates = [".dev.vars", ".env"];
  for (const file of candidates) {
    const fullPath = path.resolve(process.cwd(), file);
    if (!fs.existsSync(fullPath)) continue;
    try {
      const content = fs.readFileSync(fullPath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        let val = line.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (!(key in vars)) {
          vars[key] = val;
        }
      }
    } catch {
      // Ignore unreadable env file
    }
  }
  return vars;
}

function createDevSyncVaultMiddleware() {
  const devVars = readDevVarsFile();
  const env: SyncVaultEnv = {
    TURSO_DATABASE_URL:
      process.env.TURSO_DATABASE_URL ?? devVars.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN:
      process.env.TURSO_AUTH_TOKEN ?? devVars.TURSO_AUTH_TOKEN,
    SYNC_ACCESS_PASSCODE:
      process.env.SYNC_ACCESS_PASSCODE ?? devVars.SYNC_ACCESS_PASSCODE,
  };

  const store: SyncVaultStore = env.TURSO_DATABASE_URL?.trim()
    ? new TursoSyncVaultStore(env.TURSO_DATABASE_URL, env.TURSO_AUTH_TOKEN)
    : new InMemorySyncVaultStore();

  return async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    next: () => void
  ) => {
    const reqUrl = req.url ?? "";
    if (!reqUrl.startsWith("/api/sync")) {
      next();
      return;
    }

    try {
      const method = req.method ?? "GET";
      const origin = `http://${req.headers.host || "localhost:1420"}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") {
          headers.set(k, v);
        } else if (Array.isArray(v)) {
          headers.set(k, v.join(", "));
        }
      }

      let body: Buffer | undefined;
      if (method !== "GET" && method !== "HEAD") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        }
        body = Buffer.concat(chunks);
      }

      const webReq = new Request(`${origin}${reqUrl}`, {
        method,
        headers,
        body: body ? new Uint8Array(body) : undefined,
      });

      const webRes = await handleSyncVaultRequest(webReq, env, store);
      res.statusCode = webRes.status;
      webRes.headers.forEach((value, key) => {
        res.setHeader(key, value);
      });
      const resBuf = Buffer.from(await webRes.arrayBuffer());
      res.end(resBuf);
    } catch (err) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(
        JSON.stringify({
          error: {
            code: "DEV_VAULT_ERROR",
            message: err instanceof Error ? err.message : String(err),
          },
        })
      );
    }
  };
}

function dmmSyncVaultDevPlugin(): Plugin {
  return {
    name: "dmm-sync-vault-dev",
    configureServer(server) {
      server.middlewares.use(createDevSyncVaultMiddleware());
    },
    configurePreviewServer(server) {
      server.middlewares.use(createDevSyncVaultMiddleware());
    },
  };
}

export default defineConfig(() => ({
  plugins: [
    dmmSyncVaultDevPlugin(),
    tanstackRouter({
      target: "react",
      autoCodeSplitting: true,
      routesDirectory: "./src/routes",
      generatedRouteTree: "./src/routeTree.gen.ts",
    }),
    react(),
    tailwindcss(),
  ],
  clearScreen: false,
  optimizeDeps: {
    exclude: ["@sqlite.org/sqlite-wasm"],
  },
  worker: {
    format: "es",
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  preview: {
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
    },
  },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["./src/test/setup.ts"],
  },
}));
