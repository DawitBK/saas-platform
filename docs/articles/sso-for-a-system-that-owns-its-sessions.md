# Single sign-on for a system that already owns its sessions

*How the identity provider in [sso-saas](https://github.com/DawitBK/sso-saas) signs people in to the guest-management system ([gms-saas](https://github.com/DawitBK/gms-saas)) without turning that system into an OpenID Connect client. Everything below is read from the code in those two repositories; file names are given so you can check it.*

## The problem

Most single sign-on advice assumes the application can be changed to trust an identity provider: add an OIDC client library, verify an `id_token`, create a local session. That is the right design for a new system. It is the wrong starting point for one that already has its own login screen, its own access and refresh tokens, its own signing keys and its own role names, and whose single-page app keeps its session state in the browser.

The guest system in this platform is that kind of system. It issues its own JWT access token, sets an HttpOnly refresh cookie and a double-submit CSRF cookie, and its front end persists a small session object in `localStorage`. To sign people in from the identity provider there are four options, and three of them cost too much:

- *Rewrite the application's login around OIDC.* Correct in the long run, and a large change to a system people already use.
- *Have the identity provider mint a token the application accepts.* This means sharing the application's signing key with another system, which moves the application's most sensitive secret.
- *Run a reverse proxy that injects an identity header.* The application must then trust a header, and every path that bypasses the proxy becomes a way to impersonate anyone.
- **A token bridge plus a same-origin gateway.** The application keeps minting and owning its own sessions; it only gains one small, internal, key-protected endpoint that says "create or find this person and start a session for them with these roles". That is what this platform does.

## The shape of it

```
browser ──▶ /bridge/gms/start ──▶ /authorize (the identity provider's own OIDC endpoint)
                                       │ code + state
browser ◀── /bridge/gms/callback ◀─────┘
              │ 1. exchange the code (PKCE, client secret)
              │ 2. verify the id_token (issuer, audience, RS256, nonce)
              │ 3. POST /internal/sso/sessions to the guest system (API key)
              │      → the guest system creates or finds the user and mints ITS OWN session
              │ 4. keep that session server-side under a one-time code
browser ◀── /bridge/gms/handoff ──▶ same-origin gateway /__sso?code=…
                                      sets the guest system's cookies, seeds the single-page
                                      app's stored state, redirects to the right landing page
```

The bridge (`backend/src/bridge/router.ts`) is an ordinary OIDC *relying party for the identity provider itself*, registered as the client `gms`. It uses the authorization-code flow with PKCE (S256), a random `state` and a random `nonce`. When the code comes back it verifies the `id_token` against the provider's own key set and pins the algorithm to RS256, so a key of another type that is added later is not silently accepted. Only then does it know who the person is.

It does **not** connect to the guest system's database and it does **not** mint a guest-system token. It calls the guest system's internal API (`backend/src/bridge/gms.ts`), authenticated with an API key, passing the person's email, name, the roles the identity provider resolved for them and where those roles came from. The guest system mints the session, with its own keys, exactly as it would for its own login. A secret never leaves the system that owns it.

## Why a gateway

The single-page app reads its session out of its own `localStorage`. The identity provider is a different origin, and one origin cannot write another's storage. So the platform adds a small Express app (`backend/src/gateway/server.ts`) that serves the guest system's front end and API under **one** origin. Its `/__sso` route redeems a one-time code, sets the cookies the guest system expects, writes the persisted session object the front end expects, and redirects to the landing page for the person's role. Because the API calls are then same-origin, there is no CORS configuration to loosen and no change in the guest system's code.

Two details in that route are worth reading closely.

**It does not put the access token in `localStorage`.** The guest system's front end stopped persisting its access token, to avoid a bearer token that any injected script can read. If the bridge seeded one it would bring back exactly that exposure, through a side door. So the persisted object carries only `authenticated: true`, the user id, roles and office, and the real credential is the HttpOnly refresh cookie, which the app trades for an in-memory access token on first load: the same path a reloaded normal session takes. A bridged session is therefore not a special case in the application.

**Cookie scope is decided per cookie, and one of them is deliberately wide.** The refresh cookie is scoped to `/api/v1`, the only place anything reads it, so that on a shared origin it is not sent to the other systems (an earlier version used `Path=/`, which handed it to every sibling application). The CSRF cookie has to be `Path=/` and is not HttpOnly, because the application's own page script reads it and echoes it in a header to the API: it must be visible both to the page and to the API, and `/` is the only path that covers both. The code says so in a comment instead of leaving it to look like an oversight, and says why the leftover exposure is small: the cookie carries no authority on its own.

## The security details that carry the weight

**Login CSRF between the start and the callback.** A `state` value is unguessable but it is not bound to a browser. An attacker who completes an authorization for their *own* account holds a valid `code` and `state`, and can try to feed them to a victim's browser, which would then be signed in as the attacker. The fix (`backend/src/auth/flow-binding.ts`) is to mint a random token at the start, store only its SHA-256 with the pending flow, and give the raw token to the browser as an HttpOnly cookie scoped to the callback path. At the callback the cookie must be present and must hash to the stored value. The attacker can copy the URL, but cannot write an HttpOnly cookie into the victim's browser, so the victim's request fails before any token exchange. Both sides are hashed so they are always 32 bytes, which also avoids the length leak and the exception of `timingSafeEqual`. The guest bridge matters more here than most: a successful callback mints a real session in a second system.

**A one-time code that cannot be redeemed by whoever finds it.** The handoff code is stored server-side in Postgres (so handoffs survive a restart), expires after **two minutes**, and is deleted on first read. At the same-origin hop before the gateway it is also bound to an HttpOnly cookie whose hash is stored with it, so a code that leaks through a log, a proxy or a link-scanner prefetch cannot be redeemed by anyone but the browser that completed the callback.

**What is not protected, said plainly.** The last hop is on the gateway's origin, where that cookie is not sent. At that point the code is a bare bearer secret, protected only by the two-minute lifetime, single use and a rate limit (20 redemptions a minute). Anyone who captures the code in transit inside that window could redeem it. The code carries a comment recording this as an accepted risk rather than leaving it implicit.

**Compensating a half-finished sign-in.** Minting the guest-system session is a write in another system. If the bridge's own write of the handoff record then fails, a live session would be left that nobody can ever redeem. The callback catches that case and asks the guest system to revoke the sessions for that email (best effort, and a failure to revoke is logged without hiding the original error).

**The only HTML the gateway serves is locked down.** The handoff page needs one inline script, so it gets a per-response nonce and a policy of `script-src 'nonce-…'`, `default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`. The gateway has its own helmet, a rate limiter and a loopback bind: it once listened on every interface although only one path was ever routed to it.

## Who has which role

The identity provider is the system of record for the role of any account it has an opinion about. It resolves it in one rule (`backend/src/auth/client-role-claims.ts`): an explicit per-user grant wins; otherwise a directory-group mapping gives the roles; otherwise the person is a plain `guest`, and that fallback is marked as a *default* so the guest system never lets it replace roles a person really has. `backend/tests/gms-role-resolution.test.ts` pins each branch. After sign-in, the landing page follows the same normalisation the front end uses (trim, lower-case, `receptionist` means `reception`, unknown names dropped, duplicates removed), and a person with more than one role lands on the chooser instead of being silently put in the highest one (`backend/tests/gateway-landing.test.ts`). That case, a host who is also a super-administrator, is the one that looped before it was written down as a test.

## What it costs, and what it does not give you

- **A second process to run and watch.** The gateway is a separate Express app inside the identity provider's process, on its own port and origin.
- **A secret between two systems.** The guest system trusts the identity provider's API key on the internal endpoint. The platform restricts that endpoint to listed callers by address, but it is one more credential to rotate.
- **Sign-out is best effort.** Propagating a sign-out to the guest system is a call that can fail; it does not give a guarantee that every session is gone.
- **It is not a model for new systems.** A system you are writing today should be an OIDC relying party. The platform does that for its document system and its newer apps. The bridge exists for the one system that could not be changed first.

## Check it yourself

Read `backend/src/bridge/router.ts`, `backend/src/bridge/gms.ts`, `backend/src/gateway/server.ts` and `backend/src/auth/flow-binding.ts` in [sso-saas](https://github.com/DawitBK/sso-saas); run `npm test` in `backend/` for the tests named above; the platform that runs both together is [saas-platform](https://github.com/DawitBK/saas-platform) (see its [architecture page](../ARCHITECTURE.md)).
