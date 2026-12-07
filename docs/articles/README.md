# Technical notes

Three write-ups of design decisions in the platform's systems. Each is read from the public code and tests, names the files so you can check it, and ends with what the design does **not** give you.

| Note | The question it answers | Code it is read from |
| --- | --- | --- |
| [Single sign-on for a system that already owns its sessions](sso-for-a-system-that-owns-its-sessions.md) | How do you add SSO to an application that has its own login, tokens and signing keys, without changing it into an OIDC client or sharing its key? | [sso-saas](https://github.com/DawitBK/sso-saas) `backend/src/bridge`, `backend/src/gateway`, `backend/src/auth/flow-binding.ts` |
| [A licence check that cannot lock you out](licensing-that-never-deletes-data.md) | What is the least a licence may ever do to a system that holds real records, and how is that made structural rather than a promise? | [sso-saas](https://github.com/DawitBK/sso-saas) `backend/src/licenses`, [gms-saas](https://github.com/DawitBK/gms-saas) `backend/src/modules/license` |
| [Restoring a system whose files are encrypted](restoring-a-system-with-encrypted-files.md) | What has to come back together, in what order, and what proves it did? | [dms-saas](https://github.com/DawitBK/dms-saas) `Documentations/DR-RUNBOOK.md`, `deploy/backup`, `backend/scripts/rewrap-deks.ts` |

How the systems are run together is on the [architecture page](../ARCHITECTURE.md).
