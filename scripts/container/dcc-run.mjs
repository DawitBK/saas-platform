// Runs INSIDE the dcc container (mounted at /platform): starts DCC's API and its web part together and ends as soon as either one ends.
//
// Why one container: the API listens on 127.0.0.1 only (DCC refuses any other address on purpose), so nothing outside the container can
// reach it, and the web part, which proxies /dcc/api to it, has to share its loopback. Why this launcher and not a shell line: when one
// of the two dies the container must end, so Docker restarts both (a half-running DCC that still answers its health check is worse than
// a restart), and a stop signal must reach both so each can finish what it is doing.
import { spawn } from 'node:child_process';

const web = process.env.DCC_WEB_PORT ?? '7717';
const children = [
  { name: 'api', cmd: [process.execPath, 'dist/main.js'], cwd: '/app/portal/backend', env: {} },
  {
    name: 'web',
    cmd: [process.execPath, '/app/node_modules/next/dist/bin/next', 'start', '--port', web, '--hostname', '0.0.0.0'],
    cwd: '/app/portal/frontend',
    env: { NODE_ENV: 'production' },
  },
];

let ending = false;
const running = children.map((c) => {
  const child = spawn(c.cmd[0], c.cmd.slice(1), { cwd: c.cwd, stdio: 'inherit', env: { ...process.env, ...c.env } });
  child.on('exit', (code, signal) => {
    if (!ending) console.error(`dcc: ${c.name} ended (${signal ?? code}); ending the container so it is restarted whole`);
    stop(code ?? 1);
  });
  return child;
});

function stop(code) {
  if (ending) return;
  ending = true;
  for (const child of running) if (child.exitCode === null) child.kill('SIGTERM');
  // Give both ten seconds to finish, then go regardless.
  setTimeout(() => process.exit(code || 1), 10000).unref();
  Promise.all(running.map((child) => (child.exitCode === null ? new Promise((resolve) => child.once('exit', resolve)) : null))).then(() => process.exit(code));
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => stop(0));
