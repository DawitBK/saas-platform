# Contributing

This repository runs the demo platform; the systems and apps it runs live in their own repositories (`platform.json`). Changes to a system belong in that system's repository.

## Before you open a pull request

```bash
npm ci
npm test
```

`npm test` needs only Node 22; the compose checks run when Docker is installed and are skipped (and say so) when it is not. CI runs the same command with Docker present.

## Rules the tests hold you to

- `compose.yml`, `platform.json` and `docker/entry/default.conf.template` must agree about every service, port and route. Add an app in `platform.json` first; the tests tell you what else is missing.
- A long-running service needs `restart: unless-stopped`. Only the entry and the data-plane tool ports may be published, and only on `127.0.0.1`.
- No tracked file may name a machine, a user, a drive or an employer. Machine values go in `.env` (never committed), generated secrets in `.state/`.
- A change to how the platform starts, stops or recovers is covered by a test in `test/` (see `supervise.test.mjs` and `netwatch.test.mjs` for the style: no real Docker needed).

## Commits

One change per commit, an imperative subject that says what changed and why it matters, no generated or boilerplate trailers. Do not force-push `main`.
