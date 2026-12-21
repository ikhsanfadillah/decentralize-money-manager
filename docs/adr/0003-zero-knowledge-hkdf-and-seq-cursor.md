---
status: accepted
---

# Strict Zero-Knowledge Sync Vault with HKDF Key Separation and Monotonic Sequence Cursor

The Sync Vault must never be able to read financial data, Book names, device names, or transaction timing—even if Turso or Worker logs are compromised—while still supporting fast incremental pulls and idempotent pushes. Each client will derive separate keys from the 32-byte `book_key` via HKDF-SHA256: an `enc_key` (never leaves the device) to AES-256-GCM encrypt each complete Op envelope, and `(vault_id, auth_token)` to identify and authenticate the stream on the Worker; Turso will assign a monotonic integer `seq` per Op so devices pull incrementally via `last_pulled_seq` and deduplicate pushes using `op_id = SHA256(enc_key || hlc_timestamp)` instead of exposing HLC timestamps or running full-table vector clock scans.

## Considered Options

- **Semi-Encrypted Vault + Vector Clock Frontier**: Storing `book_id`, `device_id`, `table_name`, and `hlc_timestamp` in plaintext lets the server reuse the existing vector-clock frontier protocol and simplifies debugging in Turso Studio, but leaks Book activity patterns, device counts, and transaction timestamps.

## Consequences

- Clients track `last_pulled_seq` in local `meta` and an `is_synced` flag on local `crdt_oplog` rows, keeping push and pull operations O(delta).
- Existing client-side `mergeRemoteOplog` (HLC Last-Write-Wins) remains unchanged after decryption; server `seq` only determines delivery order, never conflict resolution.
- Debugging sync issues on the server side relies on opaque `vault_id`, `seq`, and batch counts rather than inspecting Op contents.
