// What `npm run status` says about MOS (scripts/lib/mos.mjs), tested without Docker or a network.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mosProbes, mosVerdicts } from '../scripts/lib/mos.mjs';

const issuer = 'https://portal.example.org/sso';
const signIn = { status: 303, location: `${issuer}/authorize?client_id=mos` };

test('a machine without MOS is not asked about it', () => {
  assert.equal(mosProbes({}), null);
  assert.equal(mosProbes({ MOS_ORIGIN: ' ' }), null);
});

test('it asks this machine by an address this machine knows, and the address a visitor opens', () => {
  const p = mosProbes({ MOS_ORIGIN: 'https://m.example.org:8443/', MOS_INTERNAL_URL: 'http://host.docker.internal:8070' });
  assert.deepEqual(p, { here: 'http://127.0.0.1:8070/web/health', public: 'https://m.example.org:8443/mos/oidc/login' });
});

test('a healthy MOS sends the visitor to the sign-in page', () => {
  assert.deepEqual(mosVerdicts({ here: { status: 200 }, outside: signIn, issuer }).map((v) => v.ok), [true, true]);
});

test('a stopped MOS (the empty 502 of the tunnel) is reported with how to start it', () => {
  const [here, outside] = mosVerdicts({ here: { error: 'ECONNREFUSED' }, outside: { status: 502 }, issuer });
  assert.equal(here.ok, false);
  assert.match(here.hint, /up -d/);
  assert.equal(outside.ok, false);
  assert.match(outside.hint, /line above/);
});

test('a tunnel that points elsewhere, and code newer than the database, each get their own advice', () => {
  assert.match(mosVerdicts({ here: { status: 200 }, outside: { status: 502 }, issuer })[1].hint, /tailscale funnel status/);
  assert.match(mosVerdicts({ here: { status: 200 }, outside: { status: 500 }, issuer })[1].hint, /upgrade\.sh/);
  assert.match(mosVerdicts({ here: { status: 200 }, outside: { status: 303, location: '/mos/oidc/denied' }, issuer })[1].hint, /sign-in document/);
});

test('a redirect to a look-alike address does not count as the sign-in page', () => {
  assert.equal(mosVerdicts({ here: { status: 200 }, outside: { status: 303, location: 'https://portal.example.org/sso-other' }, issuer })[1].ok, false);
});
