# A licence check that cannot lock you out

*How the licensing in [sso-saas](https://github.com/DawitBK/sso-saas), [gms-saas](https://github.com/DawitBK/gms-saas) and [dms-saas](https://github.com/DawitBK/dms-saas) is built so that an expired licence, a licensing bug or an unreachable licence server can never delete data or lock people out of a system that holds it. Everything below is read from the code and tests in those repositories; file names are given so you can check it.*

## The brief, turned around

The usual question is "how do we make sure an unlicensed system stops working?" For software that holds real records, the more important question is the opposite one: **what is the least a licence is ever allowed to do?** A licensing feature is code that runs on every request and decides to refuse. Its worst failure is not that someone uses the product a day past expiry; it is that a bug, a clock error, a database hiccup or a typo in a setting locks every user out of every system at once, or removes something that cannot be put back.

So the design starts from four rules, each of which shows up in the code:

1. Expiry never deletes or deactivates anything.
2. Every doubt resolves to "do nothing". A licence feature must not be able to lock a system by accident.
3. What an expired licence does is narrow and predictable: the system becomes **read-only**, and sign-in and the way back to a valid licence keep working.
4. The whole decision is a small function with no dependencies, so it can be tested at its boundaries and copied exactly.

## Six states and one pure function

The contract is a table, implemented in one function (`backend/src/licenses/state.ts` in sso-saas):

| State | When | Effect |
| --- | --- | --- |
| `unconfigured` | no licence record | nothing |
| `unknown` | (consumer only) it has never obtained a verified token | nothing |
| `active` | perpetual, or before the warning window | nothing |
| `expiring` | from `expires − warnDays` up to `expires` | a banner |
| `grace` | from `expires` up to `expires + graceDays` | a banner, full function |
| `expired` | from `expires + graceDays` | read-only |

`computeLicenseState(license, now)` imports nothing, reads no clock, no environment and no database: the caller passes the time in. That is what makes the rest possible. The boundaries are inclusive on the lower edge (at the exact instant of `expires` the licence is in grace; at `expires + graceDays` it is expired), and `backend/tests/licenses-state.test.ts` pins every edge, including the last millisecond before each window, a zero-length warning or grace period, and the whole-days arithmetic (`daysRemaining` truncates toward zero and is never `-0`). An unreadable date does not become `expired`: it becomes `unknown`, which enforces nothing, because a licence that cannot be understood must not lock anyone.

Because the function depends on nothing, [gms-saas](https://github.com/DawitBK/gms-saas) can carry it as a copy (`backend/src/modules/license/license.state.ts`, which is identical to the identity provider's file) instead of importing a package it has no access to, and the comment at the top of the file says what that costs: change it in one place, then change every copy. [dms-saas](https://github.com/DawitBK/dms-saas) implements the same table in its own style (`licenseState.ts`).

## What "expired" means: read-only, by default-deny

When a licence is in the `expired` state, every `POST`, `PUT`, `PATCH` and `DELETE` is refused with `403 LICENSE_EXPIRED`, and `GET`, `HEAD` and `OPTIONS` always pass (`backend/src/licenses/guard.ts`). People can still read, search, export and prove what the system holds.

The guard is **default-deny with an allowlist**, mounted ahead of every route. The alternative, marking each mutating route as "blocked when expired", means a new admin action added next year is silently unguarded until someone remembers. Here a new mutation is read-only at expiry without anyone remembering anything. The cost is the other direction: the allowlist must stay complete, and the file says so. It holds what has to keep working for the system to be recoverable:

- **sign-in and the OpenID Connect endpoints**, because a system nobody can sign in to cannot be renewed;
- **health and metrics**, so monitoring does not report a licensing event as an outage;
- **the licence routes themselves**, and the owner-verification route, because that is how an expired or missing licence is repaired;
- **system-to-system calls**, which are not console mutations;
- **signing-key rotation**, because a leaked key must be replaceable even when the licence is expired.

Matching is on whole path segments (`/portal` allows `/portal/login` but not `/portalx`), and `backend/tests/license-guard.test.ts` has one test per allowlist entry, so removing one by accident fails a test named after it.

## Fail open, on purpose

Every uncertainty in the guard resolves to letting the request through:

- no licence record, a licence that is not expired, or a database that cannot be read: **the guard does nothing**;
- `LICENSE_ENFORCEMENT=warn` computes and logs what it would have refused but never blocks (the emergency brake), and `off` does nothing at all;
- an unexpected exception inside the guard lets the request through and is logged at error level.

There is a subtlety in the emergency switch. An *unrecognised* value, such as a typo, does not silently disable enforcement: it falls back to `enforce`, the documented default, **and is reported as invalid**, so a typo in the one switch you reach for in an emergency is neither silent nor dangerous (`backend/src/licenses/enforcement.ts`).

A reasonable objection: a system that always fails open can be defeated by making the check fail. That is true, and it is a stated trade, not an oversight. The setting `LICENSE_REQUIRED` is the other half. It answers a different question: not "is the licence expired?" but "may this system be used at all without a verified licence?". It defaults to **true in production** and false in development and tests. With it true, a system with no verified licence refuses everything except sign-in, health and the licence routes (`403 LICENSE_REQUIRED`), and **nothing is deleted**. The value records whether it was set explicitly, so a production process that turned it off can be reported at every start.

## Seats never deactivate anyone

A seat limit is where licensing most often turns into damage. Here (`backend/src/modules/license/license.seats.ts` in gms-saas) only **creating or activating** an account beyond the limit is refused, with `403 LICENSE_SEAT_LIMIT`. Existing accounts are never deactivated by it. It counts active, non-deleted accounts, excludes the platform administrator, and is called immediately before every write that would add an active account, inside the same transaction, so rows added earlier in a bulk import are already counted. It does nothing in the `unconfigured` and `unknown` states or when the licence has no limit.

## A signed token with no expiry claim

The licence travels as a signed token (a compact RS256 JWS, `backend/src/licenses/token.ts`). It deliberately has **no `exp` claim**. The licence's own dates are the expiry, and a consumer must not reject a token because of its *age*. The consumer verifies the signature, type, issuer, audience and system when it **fetches** the token, and from then on enforces that token's own dates. So:

- if the licence server is down for weeks, the consumer keeps enforcing the last token it verified: **an unreachable issuer never blocks anyone**;
- after a signing-key rotation, a token already accepted keeps working even though the old key has left the published key set.

A consumer keeps the highest `ver` it has seen and ignores any lower one, so the licence issued latest wins, whichever way it was issued. The version rule is small and worth reading (`backend/src/licenses/version.ts`): `ver` is the number of **seconds since 2026-01-01 00:00:00 UTC** at the moment of issue. There is no counter to maintain and no number to type. Plain Unix seconds would pass the signed 32-bit limit of the database column in 2038; these do not until 2094, so no migration was needed, and a test states exactly that.

## Following the identity provider, and only ever shortening

In this platform the identity provider is licensed too, and the other systems should stop with it. Two mechanisms:

- **Online** (`backend/src/licenses/follow.ts`): the token the identity provider serves a client carries the provider's own expiry and warning days when those end first (and its grace days, capped so the hard stop is never later than the client's own). The client counts down, warns and goes read-only with the provider, and recovers when the provider's licence is extended. The served version is never lower than the provider's highest ever, so every change, including removing a licence, is newer than the last.
- **Offline** (`backend/src/licenses/ceiling.ts`): when clients hold licences signed on the owner's computer and trust only the owner's public key, the provider cannot re-sign them. Instead it publishes a small "the provider ends on this date" note, signed with its ordinary OpenID Connect key. A client takes the **earlier** of its own date and the note's. This is safe without the owner's key because the note can only shorten a licence: a forged or replayed note cannot extend anything.

## What this does not give you

- **It is a policy, not copy protection.** In an open-source edition anyone can remove the guard. The design is about making honest operation safe, not about stopping a determined person.
- **Read-only is still a stop for the people who write data.** The warning window and the grace period are there so that expiry is announced, and survivable, before it bites; they do not make it painless.
- **Copies must be kept in step.** The state function lives in three places. The comment at the top says so, and identical files can be checked with a diff, but nothing forces the next change to touch all of them.
- **The allowlist is a maintenance burden.** A route that people need in order to sign in must be added to it by hand, together with a test.

## Check it yourself

In [sso-saas](https://github.com/DawitBK/sso-saas), read `backend/src/licenses/{state,guard,enforcement,token,version,follow,ceiling}.ts` and run `npm test` in `backend/` (the licence tests are the files named `license*.test.ts` and `licenses-*.test.ts`). In [gms-saas](https://github.com/DawitBK/gms-saas), read `backend/src/modules/license/`. The platform that runs them together is [saas-platform](https://github.com/DawitBK/saas-platform).
