import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { options, type Options } from './config';
import { demoCatalog } from './demo';
import { createJob, runJob } from './engine';
import { Gateway } from './gateway';
import { BodyTooLargeError, readIncomingBody } from './http';
import { serviceIdentity, VERSION } from './service-identity';
import { Store } from './store';
import type { Account, Job, Model, ProbeMode, Protocol, RunConfig } from './types';

const MAX_TARGETS = 24;
const VALID_PROTOCOLS = new Set<Protocol>(['auto', 'chat/completions', 'responses', 'messages']);
const VALID_MODES = new Set<ProbeMode>(['quick', 'standard', 'deep']);

const equal = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

const isTerminal = (job: Job) => !['queued', 'running'].includes(job.state);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
};

function sendJson(
  res: ServerResponse,
  status: number,
  data: unknown,
  headers: Record<string, string> = {},
) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function defaultUiDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // When bundled at dist/plugin.js or dist/cli.js -> dist/ui
  return resolve(here, 'ui');
}

function validHttpOrigin(value: string | null): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {
    // invalid
  }
  return null;
}

export async function startServer(input: Options = {}) {
  const opt = options(input);
  const identity = await serviceIdentity(opt);
  const gateway = new Gateway(opt.gateway, opt.apiKey);
  const store = new Store(join(opt.dataDir, opt.demo ? 'demo-jobs' : 'jobs'));
  const token = randomBytes(32).toString('hex');
  const uiDir = resolve(opt.uiDir || defaultUiDir());

  const active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const listeners = new Map<string, Set<(job?: Job) => void>>();
  let models: Model[] = [];
  let accounts: Account[] = [];
  let catalogError = '';
  let ready = false;
  let closing: Promise<void> | undefined;

  const emit = (id: string, job?: Job) => {
    const set = listeners.get(id);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(job);
      } catch {
        // ignore broken subscriber
      }
    }
  };

  const persist = async (job: Job) => {
    await store.save(job);
    emit(job.id, store.get(job.id));
  };

  async function execute(job: Job, signal: AbortSignal) {
    try {
      await runJob(job, { gateway, demo: opt.demo, signal, onUpdate: persist });
    } catch (err) {
      job.state = 'failed';
      job.error = gateway.redact(err);
      job.finishedAt = new Date().toISOString();
      await persist(job);
    }
  }

  async function refreshCatalog() {
    if (opt.demo) {
      const demo = demoCatalog();
      models = demo.models;
      accounts = demo.accounts;
      catalogError = '';
      return;
    }
    try {
      const cat = await gateway.catalog();
      models = cat.models;
      accounts = cat.accounts;
      catalogError = '';
    } catch (e) {
      catalogError = gateway.redact(e);
    }
  }

  let actualPort = opt.port;

  function isAllowedOrigin(origin: string | undefined): boolean {
    if (!origin) return true;
    if (origin === 'null') return true; // Magpie sandbox iframe
    const localOrigins = new Set([
      `http://127.0.0.1:${actualPort}`,
      `http://localhost:${actualPort}`,
      `http://[::1]:${actualPort}`,
    ]);
    return localOrigins.has(origin);
  }

  function corsHeaders(req: IncomingMessage): Record<string, string> {
    const origin = req.headers.origin;
    if (!origin) return {};
    if (origin === 'null' || isAllowedOrigin(origin)) {
      return {
        'access-control-allow-origin': origin,
        'access-control-allow-headers': 'authorization, content-type',
        'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
        vary: 'Origin',
      };
    }
    return {};
  }

  function isAuthorized(req: IncomingMessage, url: URL): boolean {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      const provided = auth.slice(7).trim();
      if (provided && equal(provided, token)) return true;
    }
    // EventSource cannot set Authorization headers; allow query token on SSE endpoint
    return req.method === 'GET' && /^\/api\/jobs\/[^/]+\/events$/.test(url.pathname)
      && equal(url.searchParams.get('token') || '', token);
  }

  const server = createServer(async (req, res) => {
    let cors: Record<string, string> = {};
    try {
      const host = req.headers.host?.toLowerCase();
      const portSuffix = actualPort === 80 ? '' : `:${actualPort}`;
      if (!['localhost', '127.0.0.1', '[::1]'].some(name =>
        host === name + portSuffix || host === `${name}:${actualPort}`
      )) {
        sendJson(res, 403, { error: 'Host not allowed' });
        return;
      }
      const target = req.url || '';
      if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\') || target.includes('#')) {
        sendJson(res, 400, { error: 'Invalid request URL' });
        return;
      }
      const url = new URL(target, `http://127.0.0.1:${actualPort}`);
      const decoded = decodeURIComponent(url.pathname);
      const method = req.method;
      cors = corsHeaders(req);
      // Public health endpoint for managed-service coordination
      if (method === 'GET' && url.pathname === '/_prompt_probe/health') {
        sendJson(res, 200, identity);
        return;
      }

      if (!ready || closing) {
        sendJson(res, 503, { error: 'Service unavailable' }, cors);
        return;
      }

      if (method === 'OPTIONS') {
        if (!isAllowedOrigin(req.headers.origin)) {
          sendJson(res, 403, { error: 'Origin not allowed' });
          return;
        }
        res.writeHead(204, cors);
        res.end();
        return;
      }

      // Authenticated API routes
      if (url.pathname.startsWith('/api/')) {
        if (!isAllowedOrigin(req.headers.origin)) {
          sendJson(res, 403, { error: 'Origin not allowed' });
          return;
        }
        if (!isAuthorized(req, url)) {
          sendJson(res, 401, { error: 'Unauthorized' }, cors);
          return;
        }

        if (method === 'GET' && url.pathname === '/api/health') {
          sendJson(
            res,
            200,
            {
              ok: true,
              version: VERSION,
              demo: opt.demo,
              gateway: opt.gateway,
              catalogError,
              modelCount: models.length,
            },
            cors,
          );
          return;
        }

        if (method === 'GET' && url.pathname === '/api/catalog') {
          if (url.searchParams.get('refresh') === '1') {
            await refreshCatalog();
          }
          sendJson(
            res,
            200,
            {
              models,
              accounts,
              catalogError,
              demo: opt.demo,
              gateway: opt.gateway,
            },
            cors,
          );
          return;
        }

        if (method === 'GET' && url.pathname === '/api/jobs') {
          sendJson(res, 200, { jobs: store.list() }, cors);
          return;
        }

        if (method === 'POST' && url.pathname === '/api/jobs') {
          const raw = await readIncomingBody(req, 256 * 1024);
          if (closing) {
            sendJson(res, 503, { error: 'Service stopping' }, cors);
            return;
          }
          const payload = JSON.parse(raw || '{}') as Partial<RunConfig>;

          const rawTargets = Array.isArray(payload.targets) ? payload.targets : [];
          if (!rawTargets.length) {
            sendJson(res, 400, { error: 'At least one target model must be selected.' }, cors);
            return;
          }
          if (rawTargets.length > MAX_TARGETS) {
            sendJson(res, 400, { error: `At most ${MAX_TARGETS} targets per batch.` }, cors);
            return;
          }

          const protocol: Protocol = VALID_PROTOCOLS.has(payload.protocol as Protocol)
            ? (payload.protocol as Protocol)
            : 'auto';
          const mode: ProbeMode = VALID_MODES.has(payload.mode as ProbeMode)
            ? (payload.mode as ProbeMode)
            : 'standard';

          const targets = rawTargets
            .filter((t) => t && typeof t.model === 'string' && t.model.trim())
            .map((t) => ({
              model: t.model.trim(),
              name: typeof t.name === 'string' ? t.name : undefined,
              provider: typeof t.provider === 'string' ? t.provider : undefined,
              account: typeof t.account === 'string' && t.account.trim() ? t.account.trim() : undefined,
              accountName: typeof t.accountName === 'string' ? t.accountName : undefined,
            }));

          if (!targets.length) {
            sendJson(res, 400, { error: 'No valid targets provided.' }, cors);
            return;
          }

          const config: RunConfig = {
            targets,
            protocol,
            mode,
            account:
              typeof payload.account === 'string' && payload.account.trim()
                ? payload.account.trim()
                : undefined,
            accountName: typeof payload.accountName === 'string' ? payload.accountName : undefined,
            concurrency: Math.max(1, Math.min(5, Number(payload.concurrency) || 2)),
            timeoutSec: Math.max(10, Math.min(180, Number(payload.timeoutSec) || 45)),
            tokenInflationThreshold: Math.max(
              20,
              Math.min(5000, Number(payload.tokenInflationThreshold) || 80),
            ),
            customPrompt:
              typeof payload.customPrompt === 'string' && payload.customPrompt.trim()
                ? payload.customPrompt.trim().slice(0, 4000)
                : undefined,
          };

          const job = createJob(config, models);
          const controller = new AbortController();
          const initialSave = store.save(job);
          const done = initialSave
            .then(() => execute(job, controller.signal))
            .catch((err) => {
              // If even the failure state cannot be saved, end streams without a done event.
              emit(job.id);
              console.error('Prompt Probe persistence failed:', gateway.redact(err));
            })
            .finally(() => active.delete(job.id));
          active.set(job.id, { controller, done });
          await initialSave;
          sendJson(res, 201, { job }, cors);
          return;
        }

        const jobMatch = url.pathname.match(/^\/api\/jobs\/([^/]+)(\/events|\/cancel)?$/);
        if (jobMatch) {
          const jobId = decodeURIComponent(jobMatch[1]);
          const sub = jobMatch[2] || '';
          const job = store.get(jobId);

          if (!job) {
            sendJson(res, 404, { error: 'Job not found.' }, cors);
            return;
          }

          if (method === 'GET' && !sub) {
            sendJson(res, 200, { job }, cors);
            return;
          }

          if (method === 'DELETE' && !sub) {
            const worker = active.get(jobId);
            worker?.controller.abort(new Error('Deleted by user'));
            await worker?.done;
            await store.delete(jobId);
            sendJson(res, 200, { deleted: true }, cors);
            return;
          }

          if (method === 'POST' && sub === '/cancel') {
            active.get(jobId)?.controller.abort(new Error('Cancelled by user'));
            sendJson(res, 200, { job }, cors);
            return;
          }

          if (method === 'GET' && sub === '/events') {
            res.writeHead(200, {
              'content-type': 'text/event-stream; charset=utf-8',
              'cache-control': 'no-cache, no-transform',
              connection: 'keep-alive',
              ...cors,
            });
            const push = (current?: Job) => {
              if (current) res.write(`event: job\ndata: ${JSON.stringify(current)}\n\n`);
              if (!current || isTerminal(current)) {
                if (current) res.write(`event: done\ndata: {}\n\n`);
                cleanup();
                res.end();
              }
            };
            const set = listeners.get(jobId) || new Set();
            listeners.set(jobId, set);
            const heartbeat = setInterval(() => {
              res.write(`: ping\n\n`);
            }, 15_000);
            const cleanup = () => {
              clearInterval(heartbeat);
              set.delete(push);
              if (set.size === 0) listeners.delete(jobId);
            };
            set.add(push);
            req.on('close', cleanup);
            push(job);
            return;
          }
        }

        sendJson(res, 404, { error: 'API route not found.' }, cors);
        return;
      }

      // Serve index.html with injected per-start auth token and CSP
      if (method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
        let html: string;
        try {
          html = await readFile(join(uiDir, 'index.html'), 'utf8');
        } catch {
          res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' });
          res.end('Prompt Probe UI not built yet. Run `npm run build`.');
          return;
        }
        const nonce = randomBytes(16).toString('base64');
        const uiOrigin = validHttpOrigin(url.searchParams.get('uiOrigin'));
        const localOrigin = `http://127.0.0.1:${actualPort}`;
        const ownSources = uiOrigin && uiOrigin !== localOrigin ? `${localOrigin} ${uiOrigin}` : localOrigin;

        const bootScript = `<script nonce="${nonce}">window.__PROMPT_PROBE_BOOT__=${JSON.stringify({
          token,
          version: VERSION,
          demo: opt.demo,
        })};</script>`;
        const injected = html.includes('</head>')
          ? html.replace('</head>', `${bootScript}</head>`)
          : `${bootScript}${html}`;

        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'content-security-policy': [
            `default-src 'self' ${ownSources}`,
            `connect-src 'self' ${ownSources}`,
            `script-src 'self' ${ownSources} 'nonce-${nonce}'`,
            `style-src 'self' ${ownSources} 'unsafe-inline'`,
            `img-src 'self' ${ownSources} data:`,
            `object-src 'none'`,
            `base-uri 'none'`,
            `form-action 'none'`,
          ].join('; '),
        });
        res.end(injected);
        return;
      }

      // Serve static UI assets
      if (method === 'GET') {
        const file = resolve(uiDir, `.${decoded}`);
        const inside = relative(uiDir, file);
        if (!inside || inside.startsWith('..') || isAbsolute(inside) || decoded.includes('..')) {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
        try {
          const buf = await readFile(file);
          res.writeHead(200, {
            'content-type': MIME[extname(file)] || 'application/octet-stream',
            'access-control-allow-origin': '*',
            'x-content-type-options': 'nosniff',
          });
          res.end(buf);
          return;
        } catch {
          res.writeHead(404);
          res.end('Not found');
          return;
        }
      }

      res.writeHead(405);
      res.end('Method not allowed');
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const diskError = err instanceof Error && 'syscall' in err;
      const status = err instanceof BodyTooLargeError ? 413 : diskError ? 500 : 400;
      sendJson(res, status, { error: gateway.redact(err) }, cors);
    }
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(opt.port, '127.0.0.1', () => {
      server.off('error', rejectListen);
      resolveListen();
    });
  });

  const addr = server.address();
  actualPort = typeof addr === 'object' && addr ? addr.port : opt.port;
  const closeListener = () => new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  try {
    await store.load();
    await refreshCatalog();
    ready = true;
  } catch (err) {
    await closeListener();
    throw err;
  }

  return {
    port: actualPort,
    token,
    demo: opt.demo,
    close() {
      return closing ??= (async () => {
        const workers = [...active.values()];
        for (const { controller } of workers) controller.abort(new Error('Plugin service stopped'));
        await Promise.all(workers.map(worker => worker.done));
        await store.flush();
        for (const id of listeners.keys()) emit(id);
        await closeListener();
      })();
    },
  };
}
