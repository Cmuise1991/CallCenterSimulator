// Vapi has to reach this server over public HTTPS to deliver webhooks. If PUBLIC_BASE_URL is
// not set, open a temporary Cloudflare quick tunnel and use its address. The address changes
// every time the server starts, which is fine for testing; set PUBLIC_BASE_URL for demo day.

import { spawn } from 'node:child_process';

const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

export function startQuickTunnel({ port, binary = 'cloudflared', timeoutMs = 30000, log = () => {} }) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
    let settled = false;
    const done = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };
    const timer = setTimeout(() => { child.kill(); done(reject, new Error('cloudflared did not report a public address in time')); }, timeoutMs);

    const onData = (chunk) => {
      const match = URL_PATTERN.exec(chunk.toString());
      if (match) done(resolve, { url: match[0], stop: () => child.kill() });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (err) => done(reject, new Error(`could not start cloudflared: ${err.message}`)));
    child.on('exit', (code) => {
      if (settled) log(`tunnel closed (code ${code}); webhooks will stop arriving until the server is restarted`);
      else done(reject, new Error(`cloudflared exited early (code ${code})`));
    });
  });
}
