---
status: accepted
---

# Replace WebRTC P2P with an Encrypted Sync Vault for WebApp Sync

WebRTC P2P sync required both devices to be online simultaneously and depended on fragile signaling and TURN relay infrastructure, while browser storage eviction risked permanent data loss. We will keep the local SQLite WASM database and CRDT merge model intact, replace WebRTC P2P in the WebApp with an HTTP-based encrypted Sync Vault hosted on the same Cloudflare Worker backed by Turso DB Cloud, and design the HTTP protocol to remain client-agnostic so the Tauri desktop app can adopt it later.

## Considered Options

- **Pure Cloud API (Workers + Turso)**: Simpler long-term SaaS architecture, but sacrifices offline-first instant UX, breaks zero-knowledge privacy, and requires rewriting ~2,800 lines of synchronous SQLite repositories plus full auth.
- **Turso Sync WASM (`@tursodatabase/sync-wasm`)**: Keeps local OPFS speed, but replaces our HLC CRDT merge with Last-Push-Wins by default and drops end-to-end encryption.
- **Coexist WebRTC P2P + Sync Vault**: Preserves real-time LAN sync, but doubles transport complexity and keeps STUN/TURN maintenance overhead.

## Consequences

- Devices can sync asynchronously even when other peers are offline, and clearing one browser's storage no longer destroys a synced Book.
- WebRTC transport, signaling server, and STUN/TURN configuration can be retired for the WebApp once the Sync Vault is live.
- Cross-sync between WebApp and Tauri desktop is paused until the Tauri client implements the same Sync Vault HTTP protocol.
