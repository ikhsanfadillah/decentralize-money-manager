# Money Manager

Personal and business multi-book money management with local-first storage and asynchronous encrypted synchronization across devices.

## Language

**Book**:
An isolated financial ledger containing its own Accounts, categories, transactions, budgets, and synchronization history.
_Avoid_: Workspace, notebook, ledger, database

**Account**:
A money container inside a Book (such as cash, a bank account, or an e-wallet) that tracks a balance.
_Avoid_: Wallet, user, profile

**User**:
A person operating the application on one or more devices.
_Avoid_: Account, member, client

**Op**:
A single immutable change to a Book's state, ordered by logical time and replicated across devices.
_Avoid_: Event, mutation, record, diff

**Sync Vault**:
A blind cloud store that persists encrypted Ops for a Book so devices can synchronize asynchronously and recover data without being online simultaneously.
_Avoid_: Sync Relay, cloud mailbox, backend server, cloud database

**Book Key**:
A per-Book secret held exclusively on participating devices, from which encryption keys and Sync Vault access credentials are derived.
_Avoid_: Master key, password, sync token

**Sync Link**:
A permanent link or QR code carrying a Book's identifier and Book Key, granting any recipient device ongoing access to decrypt and synchronize that Book.
_Avoid_: Invite link, ephemeral invite, room ticket

**Pairing Code**:
A temporary, single-use 6-character code (`A-Za-z2-9`) valid for 3 minutes that lets another Device fetch an encrypted Book pairing payload without copying a long Sync Link.
_Avoid_: OTP, PIN, invite code

**Device**:
An individual browser or desktop installation contributing Ops to a Book, identified by a device ID and a display name.
_Avoid_: Peer, node, client

**Local-Only Book**:
A Book whose Ops remain strictly on the current Device and are never uploaded to the Sync Vault.
_Avoid_: Offline book, private book

**Leave Book**:
Removing a Book from the current Device while leaving its encrypted Ops intact in the Sync Vault for other Devices.
_Avoid_: Unlink, soft delete book

**Purge Vault**:
Permanently deleting a Book's encrypted Op stream from the Sync Vault so no Device can pull from it again.
_Avoid_: Hard delete, wipe cloud
