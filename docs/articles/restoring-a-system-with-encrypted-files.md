# Restoring a system whose files are encrypted: three pieces that must come back together

*What the document-management system in [dms-saas](https://github.com/DawitBK/dms-saas) needs in order to survive a dead server, which parts of that the repository automates, which it cannot, and how a restore proves it worked. Everything below is read from the runbook, the scripts and the encryption guide in that repository; file names are given so you can check it.*

## The shape of the problem

A document system that encrypts what it stores has a backup problem that a plain database does not. Reading one file back needs **three separate pieces at once** (`Documentations/DMS-ENCRYPTION-STORAGE-GUIDE.md`):

```
   [ .enc file in the object store ]  +  [ document_deks row in the database ]  +  [ master key (VAULT_MASTER_KEY) ]
          the locked box                   that box's own key, itself locked          the key that unlocks the room keys
```

Each stored version of a document gets its own data key (a DEK), which is kept in the `document_deks` table, **wrapped** (encrypted) under a master key (the KEK). The file on disk is useless without its row, and the row is useless without the master key that wrapped it. The consequences for a backup are the whole point of the runbook (`Documentations/DR-RUNBOOK.md`):

| What is lost | What happens |
| --- | --- |
| The database | Records are lost: document metadata, letters, the audit chain and the wrapped keys. |
| The object store | The encrypted files are lost. |
| **The master keys** | **Everything is unreadable, past and future.** The wrapped keys cannot be unwrapped, and no backup of the files or the database changes that. |
| The search index and the queue store | Nothing: both are rebuilt (reindex; queues repopulate and repeatable jobs re-register when the worker starts). |

So "back up the database" is not a plan. The plan has to say where the database dump, the files and the master keys each go, and, crucially, **that the keys do not live only with the data they protect**.

## What the repository automates, and how

In the Docker stack, two things are done for you:

- **A nightly database dump** (`deploy/backup/pg-backup-loop.sh`): `pg_dump` in custom format, written to a `.part` file and renamed only when the dump succeeds, so a half-written dump is never mistaken for a good one. A failure is logged and the partial file removed. Dumps older than `BACKUP_RETENTION_DAYS` (default 14) are pruned.
- **Protection against overwrite and deletion of files** (`deploy/backup/minio-init.sh`, a one-shot that is safe to run again): object versioning on the documents and archive buckets, so a deleted or overwritten file can be recovered from an earlier version.

## What it cannot automate, and says so

The runbook's own heading for this part is "what you must add per environment (not automatable from the repo)", and the first line of it is the one that matters: **a backup on the same disk as the database is not disaster recovery.**

1. **An off-server copy of the dumps.** The runbook gives a cron entry that syncs the dump folder to any remote.
2. **An off-server copy of the files**, either the same way or with a mirror from a second machine.
3. **Escrow of the master keys**: every `VAULT_MASTER_KEY` version, the audit HMAC secret and the signing keypair, stored somewhere separate from the server (a password manager, a sealed envelope). With the external key-vault backend, the unseal keys and a periodic snapshot of the vault storage instead.

A single-machine variant of the same idea is in [saas-platform](https://github.com/DawitBK/saas-platform): `npm run backup` writes a dump of every database, the object storage, the document system's local files and a copy of the generated settings and secrets, and then says: "Keep a copy somewhere other than this machine: backups in the same place as the data are not a backup."

## Restoring: the order matters

On a fresh server with the repository cloned and the settings restored from escrow, the runbook's order is:

1. **Start only the datastores**, not the application. The database must be restored *before* migrations run, otherwise the migration tool stamps a fresh migration table and the restored one is never used.
2. **Restore the newest dump** with `pg_restore`.
3. **Restore the files** into the object store from the off-server copy, then re-run the versioning one-shot.
4. **Start the full stack.** Migrations are then a no-op if the restored migration table is current, or apply only the missing ones, forward.
5. **Rebuild derived state**: reindex search (it happens lazily through the outbox; there is also an operations endpoint for a full rebuild). Nothing to restore for the queue store.

The runbook states the first rule that is easy to get wrong: starting the application before the database is restored makes migrations behave as if the system were new. A second follows from how the pieces fit, though the runbook does not spell it out, so add it to your own: files restored from a copy **older than the dump** leave database rows that point at files that are not there.

## Proving it worked

The runbook's verification block has three layers, and the last one is the only one that tests the premise of this whole article:

- **Readiness and health**, with no token: the readiness endpoint answers 200 only when the database, the queue store and the workers are up; the health endpoint reports each dependency.
- **The audit chain still verifies** (`backend/test-scripts/verify-audit-atomicity.ts`). The audit trail is hash-chained, so damage to it is detectable rather than silent.
- **Download one known document and one letter PDF end to end.** That is the check that proves the **three pieces came back together**: the file, its wrapped key and the escrowed master key. Health checks cannot show it, because a system with an unusable master key is perfectly healthy until someone opens a file.

## Rotating the master key without a restore

The same structure explains how a master key is changed safely (`backend/scripts/rewrap-deks.ts`). Master keys are numbered (`VAULT_MASTER_KEY`, `_V2`, `_V3`). Setting a new current version makes every *new* data key use it, but existing rows stay wrapped under the version they were created under until they are re-wrapped. The script re-wraps them in batches, selects only rows not already on the current version (so a finished row drops out of the next batch), and is therefore **resumable and idempotent**: an interrupted run loses no progress and is safe to run again. It is a dry run unless given `--execute`, and it can target a single row for a repair or a safe check against one throwaway row.

## What this does not claim

- **A rehearsed restore of this edition.** The runbook says plainly that the drill is its acceptance test: restore last night's dump and a copy of the files on a scratch machine and run the verification block. In the project this was extracted from, a script automates the *database* half of that drill (a disposable scratch database, row-count spot checks, then dropping it), and the file restore and the key-unwrap check are manual. That script is not part of this edition, and this article does not claim a restore of this edition has been performed.
- **Off-server copies.** The repository gives you the recipe, not the remote. If nobody sets it up, the backups share a fate with the server.
- **Fine-grained recovery.** A custom-format dump restores a database; restoring one tenant's records out of a shared database is a different job.

## Check it yourself

In [dms-saas](https://github.com/DawitBK/dms-saas): `Documentations/DR-RUNBOOK.md`, `Documentations/DMS-ENCRYPTION-STORAGE-GUIDE.md`, `deploy/backup/pg-backup-loop.sh`, `deploy/backup/minio-init.sh`, `backend/scripts/rewrap-deks.ts` and `backend/test-scripts/verify-audit-atomicity.ts`.
