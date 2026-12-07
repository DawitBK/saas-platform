# Security

## Reporting a vulnerability

Use GitHub's private vulnerability reporting: **Security → Report a vulnerability** on this repository. Please do not open a public issue for a security problem. You will get an answer, and the report is handled in private until a fix is released.

## What must never be committed

`.env`, anything under `.state/` (generated passwords, keys, env files, backups) and any real address or credential. `.gitignore` excludes them, and `test/platform.test.mjs` fails if a file names a machine, a user, a drive or an employer. If you find a secret in this repository's history or files, report it as above.

## What this repository enforces

- Only the `entry` container and the data-plane tool ports (PostgreSQL, Valkey, MinIO) are published to the host, and only on `127.0.0.1` (a test).
- The entry forwards an allow-list of identity-provider paths and the `/app-api/<app>/api/v1/` routes; everything else under those prefixes is a 404.
- Passwords and keys are generated once by `npm run configure` into `.state/`; none is written in a tracked file.

## What it does not claim

It is a demonstration platform on one machine. It has not been penetration-tested, and the tunnel that makes it reachable from the internet is outside this repository. The systems it runs have their own repositories and their own security notes.
