---
status: accepted
---

# Ephemeral 6-Character Pairing Code Backed by Turso

Permanent fragment-only Sync Links are long (~160+ characters) and awkward to share or type manually across devices. We will generate a single-use 6-character case-sensitive Pairing Code from `A-Za-z2-9` (60 chars, ~46.6 billion combinations) valid for 3 minutes, derive a hashed `lookup_id` and AES-256-GCM `encKey` from the code on the client via HKDF-SHA256, and store only `(lookup_id, ciphertext, expires_at)` in Turso's `sync_links` table—peeking on preview, deleting immediately on join, and lazily pruning expired rows. The permanent fragment-only Sync Link remains available as a secondary recovery option.

## Considered Options

- **Permanent 6-Character Code in Turso**: Convenient, but exposes a small keyspace to brute-force on public deployments and stores Book Keys permanently on the server.
- **Fragment-Only Binary Compression (No Server)**: Keeps strict zero-knowledge permanently, but still produces ~75-character strings that cannot be typed comfortably.

## Consequences

- Neither the plaintext 6-character code nor the `book_key` is ever stored in Turso, though the Worker receives the `lookup_id` hash and ciphertext during the 3-minute window.
- Pairing Codes expire strictly by server clock after 180 seconds and are deleted immediately after one successful join.
- Disaster recovery across months still relies on the secondary permanent Recovery Token or encrypted `.fmm.enc` backup.
