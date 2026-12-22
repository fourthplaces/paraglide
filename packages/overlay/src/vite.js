// 1-line transparent Vite dev plugin (`paraglideVite({ agent })`).
// Auto-spawns `paraglide dev` on a loopback port with separate CSPRNG per-run reporter & runner
// Bearer tokens, proxies same-origin `/__paraglide/*` cleanly (zero wildcard CORS, zero unread
// stdout pipe deadlock, non-crashing ENOENT handling), resolves `@dotwork/pc-dom` and
// `@fourthplaces/machine-runtime`, and stops cleanly on exit.

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OVERLAY_ROOT = path.resolve(__dirname, '..');
const PC_DOM_ENTRY = path.resolve(OVERLAY_ROOT, '../../../dotwork/libs/pc-dom/src/index.ts');
const MACHINE_RT_ENTRY = path.resolve(OVERLAY_ROOT, '../../../tinkertank/libs/runtime/index.ts');

function findFreeLoopbackPort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 4321;
      srv.close(() => resolve(port));
    });
  });
}

function isLoopbackHostHeader(host) {
  const clean = String(host || '').trim().toLowerCase();
  const bare = clean.startsWith('[') ? clean.slice(0, clean.indexOf(']') + 1) : clean.split(':')[0];
  return bare === 'localhost' || bare === '127.0.0.1' || bare === '[::1]';
}

export function paraglideVite(options = {}) {
  let child = null;
  let daemonUrl = null;
  const reporterToken = options.token || `pgdev_${crypto.randomBytes(24).toString('hex')}`;
  const runnerToken = options.runnerToken || `pgrun_${crypto.randomBytes(24).toString('hex')}`;

  return {
    name: 'paraglide-transparent-dev',
    config(userConfig) {
      const appRoot = path.resolve(userConfig?.root || process.cwd());
      const allow = [appRoot, OVERLAY_ROOT];
      const alias = [];
      if (fs.existsSync(PC_DOM_ENTRY)) {
        allow.push(path.dirname(path.dirname(PC_DOM_ENTRY)));
        alias.push({ find: /^@dotwork\/pc-dom$/, replacement: PC_DOM_ENTRY });
      }
      if (fs.existsSync(MACHINE_RT_ENTRY)) {
        allow.push(path.dirname(MACHINE_RT_ENTRY));
        alias.push({ find: /^@fourthplaces\/machine-runtime$/, replacement: MACHINE_RT_ENTRY });
      }
      return {
        resolve: { alias },
        server: { fs: { allow } },
      };
    },
    async configureServer(server) {
      const rootDir = options.cwd || server.config.root || process.cwd();
      const port = options.port || (await findFreeLoopbackPort());
      const dbPath = options.db || path.join(rootDir, '.paraglide', 'paraglide.db');
      const binCandidates = [
        options.binaryPath,
        process.env.PARAGLIDE_BIN,
        path.resolve(OVERLAY_ROOT, '../../target/release/paraglide'),
        path.resolve(OVERLAY_ROOT, '../../target/debug/paraglide'),
        path.resolve(rootDir, '../../target/debug/paraglide'),
        path.join(os.homedir(), '.local/bin/paraglide'),
        'paraglide',
      ].filter(Boolean);
      const bin = options.binaryPath || binCandidates.find((p) => p === 'paraglide' || fs.existsSync(p)) || 'paraglide';

      const args = [
        'dev',
        '--bind', `127.0.0.1:${port}`,
        '--db', dbPath,
        '--token', reporterToken,
        '--runner-token', runnerToken,
      ];
      const explicitAgent = options.agent || process.env.PARAGLIDE_LOCAL_AGENT;
      let agentCmd = explicitAgent;
      if (!agentCmd && options.autoAgent !== false) {
        let probe = path.resolve(rootDir);
        let devloopRepo = null;
        for (let depth = 0; depth < 4; depth++) {
          if (fs.existsSync(path.join(probe, 'devloop.toml'))) {
            devloopRepo = probe;
            break;
          }
          const parent = path.dirname(probe);
          if (parent === probe) break;
          probe = parent;
        }
        const devloopBin = path.join(os.homedir(), '.local/bin/devloop');
        if (devloopRepo && fs.existsSync(devloopBin)) {
          agentCmd = `"${devloopBin}" local --repo "${devloopRepo}"`;
        }
      }
      if (agentCmd) {
        args.push('--agent', agentCmd);
      }
      const syncGithub = options.syncGithub ?? (process.env.PARAGLIDE_SYNC_GITHUB === '1' || process.env.PARAGLIDE_SYNC_GITHUB === 'true');
      if (syncGithub) {
        args.push('--sync-github');
      }
      const githubRepo = options.githubRepo || options.repo || process.env.PARAGLIDE_GITHUB_REPO;
      if (githubRepo) {
        args.push('--github-repo', githubRepo);
      }

      daemonUrl = `http://127.0.0.1:${port}`;
      // P1-6: Use 'inherit' (never unread 'pipe') so chatty agents never deadlock on pipe buffer.
      child = spawn(bin, args, {
        cwd: rootDir,
        stdio: ['ignore', 'inherit', 'inherit'],
      });
      // P1-6: Never crash host Vite if the `paraglide` binary hasn't been built yet.
      child.on('error', (err) => {
        console.warn(
          `[paraglide] Failed to launch '${bin}': ${err?.message || err}. ` +
          `Run \`cargo build --bin paraglide\` or install \`paraglide\` on PATH.`,
        );
        child = null;
      });

      const cleanup = () => {
        if (child && !child.killed) {
          child.kill('SIGTERM');
          child = null;
        }
      };
      server.httpServer?.once('close', cleanup);
      process.once('exit', cleanup);

      // Proxy injects ONLY the reporter token (never runnerToken) so browser scripts cannot call runner routes.
      server.middlewares.use('/__paraglide', async (req, res) => {
        if (!isLoopbackHostHeader(req.headers.host)) {
          res.statusCode = 403;
          res.end(JSON.stringify({ error: 'Non-loopback Host rejected' }));
          return;
        }
        const sfs = String(req.headers['sec-fetch-site'] || '').toLowerCase();
        if (sfs && sfs !== 'same-origin' && sfs !== 'same-site' && sfs !== 'none') {
          res.statusCode = 403;
          res.end(JSON.stringify({ error: 'Cross-site request rejected' }));
          return;
        }

        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = chunks.length ? Buffer.concat(chunks) : undefined;

        const targetUrl = `${daemonUrl}${req.url || '/'}`;
        const fwdHeaders = { Authorization: `Bearer ${reporterToken}` };
        if (req.headers['content-type']) {
          fwdHeaders['Content-Type'] = String(req.headers['content-type']);
        }
        try {
          const upstream = await fetch(targetUrl, {
            method: req.method,
            headers: fwdHeaders,
            body: req.method === 'GET' || req.method === 'HEAD' ? undefined : body,
          });
          res.statusCode = upstream.status;
          const ct = upstream.headers.get('content-type');
          if (ct) res.setHeader('Content-Type', ct);
          const buf = Buffer.from(await upstream.arrayBuffer());
          res.end(buf);
        } catch (err) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: `paraglide dev unreachable: ${err?.message || err}` }));
        }
      });
    },
  };
}
