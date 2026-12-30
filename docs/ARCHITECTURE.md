# Architecture

This repository is the **runtime** of the demo platform: it does not contain the systems, it clones them, builds them into images and runs them together behind one door. This page says what runs, how a request travels, what is published, what recovers by itself, and why each choice was made. Every statement here is checked by `compose.yml`, `platform.json`, `docker/entry/default.conf.template` or a test in `test/`; where something is a limit rather than a feature, it says so.

## What runs

```mermaid
flowchart LR
  visitor([Visitor's browser]) --> portal["Portal on Vercel<br/>(web parts only)"]
  portal -->|API calls and sign-in| tunnel[Tunnel to this machine]
  tunnel --> entry

  subgraph machine [One machine, Docker Compose]
    entry["entry<br/>nginx, 127.0.0.1 only"]
    entry --> sso["sso<br/>identity provider :7300<br/>gateway :4200"]
    entry --> gms["gms<br/>guest system :7200"]
    entry --> dms["dms<br/>document system :7100"]
    entry --> dcc["dcc<br/>social media governance<br/>web :7717 (API on its own loopback)"]
    entry --> apps["retail :16101<br/>library :16102<br/>martronics :16103<br/>jobpilot :16104"]
    dms --- worker[dms-worker]
    sso --> pg[("postgres 18<br/>one database per system")]
    gms --> pg
    dms --> pg
    dcc --> pg
    apps --> pg
    sso --> vk[("valkey")]
    gms --> vk
    dms --> vk
    dms --- files[("dmsstorage<br/>document files")]
    worker --- files
    minio[("minio<br/>object storage")]
    dms --> av["clamav<br/>scans every upload"]
    dms --> ms[("meilisearch<br/>full-text search")]
    worker --> ms
    dms --> emb["embeddings<br/>search by meaning (bge-m3)"]
    worker --> emb
    backup[backup<br/>pg_dump every 24 h] --> pg
  end
```

| Part | What it is | Where it comes from |
| --- | --- | --- |
| `sso` | OpenID Connect identity provider, admin console, the launcher portal | the `sso-saas` edition (cloned by `npm run setup`) |
| `gms` | Guest and visitor management | the `gms-saas` edition |
| `dms` and `dms-worker` | Document management and its background worker | the `dms-saas` edition |
| `dcc` | Social media governance (DCC): its API and its web part in one container, because the API listens on its own loopback only. Signs in through the identity provider as the client `dcc`; served under `/dcc` | the `dcc-saas` edition, built by `docker/dcc.Dockerfile` |
| `retail`, `library`, `martronics`, `jobpilot` | Four product apps, each with its own database | their own repositories (`platform.json`, `apps`) |
| `postgres`, `valkey`, `minio` | Database; cache and queue (the identity provider, the guest system and the document system wait for it to be healthy); object storage | public images, versions pinned in `compose.yml` |
| `clamav`, `meilisearch` | The document system's antivirus scanner (every upload is scanned; signatures in a volume, kept current by freshclam) and its full-text search engine (the index in a volume). Neither publishes a port | public images, versions pinned in `compose.yml` |
| `embeddings`, `embeddings-model` | The model that lets DMS search by meaning: `embeddings` runs Ollama (version pinned) with no published port, because the text of documents is sent to it; `embeddings-model` is a one-shot job that downloads `bge-m3` into the `ollamadata` volume (about 1.2 GB, once). DMS reaches it by its service name and does not wait for the download: without it, search by words works as before | public image `ollama/ollama`, version pinned in `compose.yml` |
| `migrate-*`, `provision-dcc` | One-shot jobs that apply each system's migrations before it starts (`provision-dcc` first creates DCC's database and its two roles) | the same image as the system, `restart: 'no'` |
| `backup` | A dump of every database a minute after start and then every 24 hours; dumps older than `BACKUP_KEEP` days (default 7) are removed, and only after a run in which every dump succeeded | `compose.yml` |
| `entry` | The only door: nginx routing by path | `docker/entry/default.conf.template` |

`platform.json` is the one place that says which repositories, internal ports and databases exist. `test/platform.test.mjs` checks it against `compose.yml` and the nginx file, so the three cannot drift apart without a failing test.

## How a request travels

1. The visitor opens the portal. Its web parts are static and run on Vercel.
2. Anything that needs data goes to the tunnel and arrives at `entry`, the nginx container, which listens on `127.0.0.1` only.
3. `entry` routes by path and by nothing else:
   - `/sso-backend/` forwards only an allow-list of identity-provider paths (`authorize`, `token`, `me`, `jwks`, `session`, `.well-known`, `bridge`, `portal`, `interaction`, `api/v1`, `health`); any other path under it is a 404;
   - `/gms/__sso` goes to the identity provider's gateway; `/api/` and `/socket.io/` go to the guest system;
   - `/dms/api/v1/` and `/dms/socket.io/` go to the document system;
   - `/dcc/` goes to DCC's web part, which forwards `/dcc/api` to the API inside the same container;
   - `/app-api/<app>/api/v1/` goes to that app; any other path under `/app-api/` is a 404.
4. Sign-in is delegated to the identity provider (OpenID Connect); the launcher portal and the apps send people there.

## What is published, and what is not

Only `entry` and the data-plane tool ports (PostgreSQL, Valkey, MinIO and its console) are published to the host, and **only on `127.0.0.1`**. Nothing else has a host port: the systems and apps are reachable only through the internal network or through `entry`. This is a test, not a comment: `only the entry and the data-plane tool ports are published, and only on loopback`.

What this does not give: it is a single machine with a single point of failure, and the public address depends on the tunnel and the network the machine is on (see the runbook's section on networks).

## What recovers by itself

- Every long-running service has `restart: unless-stopped` (a test asserts it for all of them), and the systems and apps define a health check that fetches their own health endpoint (`compose.yml`).
- With pm2 (`npm run pm2:start`), a watchdog restarts a service that stays unhealthy for three checks in a row, and stops retrying after three fixes in 30 minutes, raising an alert instead of looping. `npm run down` leaves a marker so that stopping on purpose is not undone by the watchdog.
- The `backup` service keeps a rolling set of database dumps inside the machine's own state folder. **That is not an off-machine backup.** `npm run backup` takes a full one (every database, the object storage, the document system's files, and a copy of `.state` with the secrets) and says to keep a copy somewhere else; doing so is a manual step.

## One access model for every application

Applications that are managed from the identity provider's console can only be entered by people who hold one of that application's roles there (`platform.json` lists each app's roles). A person's accounts are created at their first sign-in with the role they were granted; changing or removing a grant takes effect at the next sign-in. `npm run roles:backfill` gives existing account holders the role they already had, so switching an app over locks no one out, and it never creates, changes or removes anything else. `npm run smoke:access` proves the whole path in a real browser: grant, sign in, change, revoke, refused.

## Decisions, and why

| Decision | Why | What it costs |
| --- | --- | --- |
| **One repository runs everything; the systems are cloned, not copied in.** | The three systems and the apps are separate products with their own history and CI. The runtime should not fork them. `npm run setup` clones the refs in `platform.json`. | A fresh machine needs network access to GitHub, and a system's change reaches the platform only after `npm run up` rebuilds it. |
| **One door, on loopback.** | A small, reviewable attack surface: one nginx file decides what is reachable, and a test proves nothing else is published. | Every new route is a deliberate edit to the nginx file and, for an app, to `platform.json`. |
| **One PostgreSQL, one database per system.** | Simple to run and to back up on one machine; systems cannot read each other's tables by accident. | They share a server: a runaway query in one can slow the others. Not a high-availability design. |
| **Migrations run as their own one-shot jobs before a system starts.** | A system never boots against a schema it does not understand, and a failed migration is visible as a failed job rather than a crash loop. | An update is `npm run up`, not a bare restart. |
| **Settings generated once, kept out of git.** | Passwords and keys are generated into `.state/` by `npm run configure`; `.env` and `.state/` are ignored. A test fails if any file names a machine, a user, a drive or an employer. | Losing `.state/` loses the secrets: `npm run backup` includes them, and the copy must be kept private. |
| **A restart policy is part of the definition of a service.** | A long-running service without `restart: unless-stopped` fails `test/platform.test.mjs`. | Slower to add a service. |

## What this is not

It is a demonstration platform on one machine. It has not been load-tested, it is not highly available, and it makes no claim about use by many organisations at once. The systems it runs have their own repositories, test suites and documentation; this one holds only what is needed to run them together.
