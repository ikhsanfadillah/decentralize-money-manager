---
status: accepted
---

# Capability-Based Book Access for Sync Vault (No Login in Phase 1)

Requiring user registration and login adds auth infrastructure, password/passphrase recovery flows, and onboarding friction that conflict with the app's frictionless, zero-knowledge model. In Phase 1, access to a Book's Sync Vault stream will be capability-based using credentials derived from the Book's secret key (`book_key`), keeping the protocol decoupled from user identity so an optional Account Vault (Phase 2) can later store encrypted Book keys per User.

## Considered Options

- **Mandatory User Account + Encrypted Key Vault**: Auto-discovers all Books on a new device after login, but requires building auth, session management, and a Master Passphrase recovery UX before shipping sync.

## Consequences

- Users can create, sync, and share Books immediately without creating an account.
- Losing all devices without saving a Book's invite/recovery key or encrypted backup means the Sync Vault cannot decrypt or recover that Book.
- Adding an optional User Account layer in Phase 2 only needs to wrap and sync the list of `(book_id, book_key)` pairs rather than changing the Sync Vault Op protocol.
