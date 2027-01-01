// MOS runs from its own repository, so Docker Compose here does not list it and the watchdog does not start it. The portal does offer it,
// though: when it is down a visitor gets an empty 502 from the tunnel, which a browser shows as its own error page. These are the two
// questions `npm run status` asks about it, and what to do about each answer. No Docker in here, so it is tested on its own.

const trim = (address) => (address ?? '').trim().replace(/\/+$/, '');

/** Where to ask, or null when MOS is not part of this machine's platform. The first runs on this machine, the second is what a visitor opens. */
export function mosProbes(settings) {
  const origin = trim(settings.MOS_ORIGIN);
  if (!origin) return null;
  const internal = trim(settings.MOS_INTERNAL_URL) || 'http://host.docker.internal:8069';
  return {
    // The containers' name for this machine means nothing to a script running on it.
    here: `${internal.replace('//host.docker.internal', '//127.0.0.1')}/web/health`,
    public: `${origin}/mos/oidc/login`,
  };
}

/**
 * @param here    { status } or { error } from the health address on this machine
 * @param outside { status, location } or { error } from the sign-in address a visitor opens (redirects not followed)
 * @returns [{ label, ok, what, hint }]
 */
export function mosVerdicts({ here, outside, issuer }) {
  const up = here.status === 200;
  const rows = [
    {
      label: 'MOS (here)',
      ok: up,
      what: here.error ?? String(here.status),
      hint: up ? '' : here.error
        ? 'nothing answers on this machine: in the mos-odoo folder, docker compose --env-file <its env file> up -d'
        : 'MOS answers with an error: docker logs mos-odoo-odoo-1 --tail 100',
    },
  ];
  const goesToSignIn = [302, 303].includes(outside.status) && (outside.location ?? '').startsWith(`${trim(issuer)}/`);
  let hint = '';
  if (!goesToSignIn && !up) hint = 'fix the line above first';
  else if (!goesToSignIn && [502, 503, 504].includes(outside.status)) hint = 'the tunnel does not reach MOS: tailscale funnel status, and compare the port it forwards to';
  else if (!goesToSignIn && outside.error) hint = 'the public address does not answer: tailscale funnel status';
  else if (!goesToSignIn && /\/mos\/oidc\/denied/.test(outside.location ?? '')) hint = 'MOS cannot read the sign-in document: docker logs mos-odoo-odoo-1 --tail 100';
  else if (!goesToSignIn) hint = 'after an update of its code MOS needs tools/upgrade.sh (in the mos-odoo folder): a new field without it breaks every page';
  rows.push({ label: 'MOS (public)', ok: goesToSignIn, what: goesToSignIn ? 'sends visitors to the sign-in page' : (outside.error ?? String(outside.status)), hint });
  return rows;
}
