// Cloudflare quick tunnel: дає тимчасовий https://*.trycloudflare.com без акаунта.
// URL змінюється при кожному перезапуску — бот сам оновлює кнопку меню.
import { spawn } from 'node:child_process';

export function startQuickTunnel(port) {
  return new Promise((resolve, reject) => {
    const proc = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let done = false;
    const onData = (buf) => {
      const m = buf.toString().match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && !done) {
        done = true;
        resolve({ url: m[0], proc });
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', (e) => {
      if (!done) reject(new Error(`cloudflared не запустився (${e.code}). Встанови: brew install cloudflared`));
    });
    proc.on('exit', (code) => {
      if (!done) reject(new Error(`cloudflared завершився з кодом ${code}`));
      else console.error(`cloudflared завершився (${code})`);
    });
    setTimeout(() => !done && reject(new Error('cloudflared: не отримали URL за 30 с')), 30000);
    process.on('exit', () => proc.kill());
  });
}
