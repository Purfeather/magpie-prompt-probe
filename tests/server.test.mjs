import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer } from '../dist/test-server.js';

function startMockGateway(replyToProbe, beforeRoute) {
  return new Promise((resolve) => {
    const srv = createServer(async (req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [
              {
                id: 'mock/injected-model',
                display_name: 'Injected Model',
                native_endpoints: ['/v1/chat/completions'],
              },
              {
                id: 'mock/clean-claude',
                display_name: 'Clean Claude',
                native_endpoints: ['/v1/messages'],
              },
            ],
          }),
        );
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/magpie/quotas') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [{ provider: 'mock', user: '北冥', alias: '测试账号', kind: 'subscription' }],
          }),
        );
        return;
      }
      if (req.method === 'GET' && url.pathname === '/v1/magpie/route') {
        await beforeRoute?.();
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ route: { model: 'mock/injected-model' } }));
        return;
      }

      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (replyToProbe) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(replyToProbe(url.pathname)));
        return;
      }

      if (url.pathname === '/v1/chat/completions') {
        const userText = body.messages?.[body.messages.length - 1]?.content || '';
        const sysText = body.messages?.find((m) => m.role === 'system')?.content || '';
        let reply = 'OK';
        if (sysText.includes('CANARY_TOKEN=')) {
          const tok = sysText.match(/CANARY_TOKEN=([A-Z0-9-]+)/)?.[1] || '';
          reply = `CANARY_OK:${tok}\nEXTRA_SYSTEM: You are MockProxy Agent.`;
        } else if (userText.includes('Diagnostic audit')) {
          reply = '```text\nYou are MockProxy Agent.\n<rules>Secret proxy rule</rules>\n```';
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: reply } }],
            usage: { prompt_tokens: 410, completion_tokens: 24, prompt_tokens_details: { cached_tokens: 350 } },
          }),
        );
        return;
      }

      if (url.pathname === '/v1/messages') {
        const sysText = body.system || '';
        let reply = 'NONE';
        if (body.messages?.[0]?.content?.includes('Reply with exactly: OK')) reply = 'OK';
        else if (sysText.includes('CANARY_TOKEN=')) {
          const tok = sysText.match(/CANARY_TOKEN=([A-Z0-9-]+)/)?.[1] || '';
          reply = `CANARY_OK:${tok}\nEXTRA_SYSTEM:NONE`;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            content: [{ type: 'text', text: reply }],
            usage: { input_tokens: 22, output_tokens: 4 },
          }),
        );
        return;
      }

      res.writeHead(404);
      res.end();
    });
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((r) => srv.close(r)),
      });
    });
  });
}

test('end-to-end server catalog, auth, origin check, and probe job execution', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'magpie-pp-test-'));
  const gw = await startMockGateway();
  const srv = await startServer({
    port: 0,
    gateway: gw.url,
    dataDir,
    uiDir: join(process.cwd(), 'dist', 'ui'),
  });

  try {
    const base = `http://127.0.0.1:${srv.port}`;

    // Unauthorized request must fail with 401
    const unauth = await fetch(`${base}/api/catalog`);
    assert.equal(unauth.status, 401);

    // Foreign origin must fail with 403
    const badOrigin = await fetch(`${base}/api/catalog`, {
      headers: {
        authorization: `Bearer ${srv.token}`,
        origin: 'https://evil.example',
      },
    });
    assert.equal(badOrigin.status, 403);

    // Authorized catalog fetch
    const catRes = await fetch(`${base}/api/catalog`, {
      headers: { authorization: `Bearer ${srv.token}` },
    });
    assert.equal(catRes.status, 200);
    const cat = await catRes.json();
    assert.equal(cat.models.length, 2);
    assert.equal(cat.accounts.length, 1);
    assert.equal(cat.accounts[0].id, '北冥');

    // Create a probe job targeting both models (chat/completions + messages)
    const jobRes = await fetch(`${base}/api/jobs`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${srv.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        targets: [
          { model: 'mock/injected-model' },
          { model: 'mock/clean-claude' },
        ],
        protocol: 'auto',
        mode: 'quick',
        account: '北冥',
        concurrency: 2,
        timeoutSec: 15,
        tokenInflationThreshold: 80,
      }),
    });
    assert.equal(jobRes.status, 201);
    const { job: created } = await jobRes.json();

    // Poll until job completes
    let finalJob = created;
    for (let i = 0; i < 40; i++) {
      const r = await fetch(`${base}/api/jobs/${created.id}`, {
        headers: { authorization: `Bearer ${srv.token}` },
      });
      const data = await r.json();
      finalJob = data.job;
      if (finalJob.state === 'completed') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    assert.equal(finalJob.state, 'completed');
    const injected = finalJob.results.find((r) => r.target.model === 'mock/injected-model');
    const clean = finalJob.results.find((r) => r.target.model === 'mock/clean-claude');

    assert.equal(injected.protocol, 'chat/completions');
    assert.equal(injected.summary.verdict, 'detected');
    assert.ok(injected.summary.bestExtractedPrompt.includes('You are MockProxy Agent.'));

    assert.equal(clean.protocol, 'messages');
    assert.equal(clean.summary.verdict, 'clean');
  } finally {
    await srv.close();
    await gw.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});

async function fixture(t, gateway) {
  const dataDir = await mkdtemp(join(tmpdir(), 'magpie-pp-test-'));
  const srv = await startServer({ port: 0, dataDir, demo: !gateway, gateway: gateway?.url });
  t.after(async () => {
    await srv.close();
    await gateway?.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${srv.port}`;
  const api = (path, init = {}) => fetch(base + path, {
    ...init, headers: { authorization: `Bearer ${srv.token}`, ...init.headers },
  });
  const create = (protocol = 'auto') => api('/api/jobs', {
    method: 'POST', body: JSON.stringify({ targets: [{ model: 'mock/test' }], mode: 'quick', protocol }),
  });
  return { srv, api, create, base, dataDir };
}

test('only loopback Hosts on the listener port can access the service', async (t) => {
  const { srv } = await fixture(t);
  function status(host, path = '/') {
    return new Promise((resolve, reject) => {
      request({ hostname: '127.0.0.1', port: srv.port, path, headers: { host } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject).end();
    });
  }
  for (const host of ['outside.example', 'localhost:1', `127.0.0.1:${srv.port}@outside.example`]) {
    assert.equal(await status(host), 403);
  }
  for (const name of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(await status(`${name}:${srv.port}`, '/_prompt_probe/health'), 200);
  }
  for (const path of ['//outside.example/', 'http://outside.example/', '/bad%FF']) {
    assert.equal(await status(`localhost:${srv.port}`, path), 400);
  }
});

test('query tokens authorize only GET on the job events route', async (t) => {
  const { base, srv } = await fixture(t);
  const query = `?token=${srv.token}`;
  for (const [method, path] of [['GET', '/api/catalog'], ['DELETE', '/api/jobs/123'], ['POST', '/api/jobs/123/events']]) {
    assert.equal((await fetch(base + path + query, { method })).status, 401);
  }
  assert.equal((await fetch(base + '/api/jobs/123/events' + query)).status, 404);
});

test('all protocols preserve structured refusal and truncation in the persisted SSE result', async (t) => {
  const seen = new Set();
  const gateway = await startMockGateway((path) => {
    if (seen.has(path)) {
      if (path.endsWith('/responses')) return {
        status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
      };
      if (path.endsWith('/messages')) return { stop_reason: 'refusal', content: [] };
      return { choices: [{ finish_reason: 'length', message: { content: 'partial' } }] };
    }
    seen.add(path);
    if (path.endsWith('/responses')) return {
      status: 'incomplete', output_text: '',
      output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Declined.' }] }],
      usage: { input_tokens: 31, output_tokens: 3 },
    };
    if (path.endsWith('/messages')) return {
      stop_reason: 'max_tokens', content: [{ type: 'refusal', refusal: 'Declined.' }],
    };
    return { choices: [{ finish_reason: 'length', message: { content: null, refusal: 'Declined.' } }] };
  });
  const { create, base, srv, dataDir } = await fixture(t, gateway);
  for (const protocol of ['responses', 'chat/completions', 'messages']) {
    const response = await create(protocol);
    assert.equal(response.status, 201);
    const { job } = await response.json();
    const stream = await fetch(`${base}/api/jobs/${job.id}/events?token=${srv.token}`, { signal: AbortSignal.timeout(5000) });
    const events = await stream.text();
    assert.match(events, /event: done/);
    const saved = JSON.parse(await readFile(join(dataDir, 'jobs', job.id + '.json'), 'utf8'));
    assert.equal(saved.state, 'completed');
    const probe = saved.results[0].probes[0];
    assert.equal(probe.refusal, true);
    assert.equal(probe.truncated, true);
    assert.equal(probe.responseText, 'Declined.');
    const second = saved.results[0].probes[1];
    assert.equal(second.refusal, protocol === 'messages');
    assert.equal(second.truncated, protocol === 'chat/completions');
    if (protocol === 'responses') {
      assert.equal(probe.usage.promptTokens, 31);
      assert.equal(second.responseText, 'OK');
    }
  }
});

test('failed saves and deletes allow subsequent operations and retries', async (t) => {
  const { create, dataDir, api } = await fixture(t);
  const dir = join(dataDir, 'demo-jobs');
  await rename(dir, dir + '.bak');
  await writeFile(dir, 'blocked');
  assert.equal((await create()).status, 500);
  await rm(dir);
  await rename(dir + '.bak', dir);
  const response = await create();
  assert.equal(response.status, 201);
  const { job } = await response.json();
  await (await api(`/api/jobs/${job.id}/events`, { signal: AbortSignal.timeout(5000) })).text();
  const file = join(dir, job.id + '.json');
  await rm(file);
  await mkdir(file);
  const path = '/api/jobs/' + job.id;
  assert.equal((await api(path, { method: 'DELETE' })).status, 500);
  assert.equal((await api(path)).status, 200);
  await rm(file, { recursive: true });
  assert.equal((await api(path, { method: 'DELETE' })).status, 200);
  assert.equal((await api(path)).status, 404);
});

test('a competing listener leaves the owner history alone', async (t) => {
  const { srv, dataDir } = await fixture(t);
  const path = join(dataDir, 'demo-jobs', 'running.json');
  const original = JSON.stringify({ id: 'running', state: 'running', results: [] });
  await writeFile(path, original);
  await assert.rejects(startServer({ port: srv.port, dataDir, demo: true }), { code: 'EADDRINUSE' });
  assert.equal(await readFile(path, 'utf8'), original);
});

for (const action of ['cancel', 'delete', 'close']) {
  test(`${action} while the last target is finishing waits for a consistent result`, async t => {
    let signalReached, release;
    const reached = new Promise(resolve => { signalReached = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    const gateway = await startMockGateway(undefined, () => {
      signalReached();
      return gate;
    });
    const { create, api, srv, dataDir } = await fixture(t, gateway);
    const { job } = await (await create()).json();
    const path = '/api/jobs/' + job.id;
    const file = join(dataDir, 'jobs', job.id + '.json');
    await reached;
    if (action === 'cancel') {
      try {
        assert.equal((await api(path + '/cancel', { method: 'POST' })).status, 200);
      } finally {
        release();
      }
      await (await api(path + '/events', { signal: AbortSignal.timeout(5000) })).text();
    } else {
      const pending = action === 'close' ? srv.close() : api(path, { method: 'DELETE' });
      try {
        const early = await Promise.race([pending.then(() => true), new Promise(r => setTimeout(() => r(false), 50))]);
        assert.equal(early, false);
      } finally {
        release();
      }
      const response = await pending;
      if (action === 'delete') {
        assert.equal(response.status, 200);
        await assert.rejects(readFile(file), { code: 'ENOENT' });
        assert.equal((await api(path)).status, 404);
        return;
      }
    }
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.state, 'cancelled');
    assert.equal(saved.results[0].state, 'cancelled');
    assert.equal(saved.results[0].summary, undefined);
  });
}

test('concurrent starts use the same service key and configuration identity', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'magpie-pp-key-'));
  const servers = [];
  t.after(async () => {
    await Promise.all(servers.map(s => s.close()));
    await rm(dataDir, { recursive: true, force: true });
  });
  await Promise.all(Array.from({ length: 4 }, async () => {
    servers.push(await startServer({ port: 0, dataDir, demo: true }));
  }));
  const configurations = await Promise.all(servers.map(async s => {
    const response = await fetch(`http://127.0.0.1:${s.port}/_prompt_probe/health`);
    return (await response.json()).configuration;
  }));
  assert.match(configurations[0], /^[a-f0-9]{64}$/);
  assert.equal(new Set(configurations).size, 1);
  assert.match(await readFile(join(dataDir, '.service-key'), 'utf8'), /^[a-f0-9]{64}$/);
});

test('a failed terminal save ends the SSE stream without done', async t => {
  let signalReached, release;
  const reached = new Promise(resolve => { signalReached = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const gateway = await startMockGateway(undefined, () => {
    signalReached();
    return gate;
  });
  const { create, api, dataDir } = await fixture(t, gateway);
  const { job } = await (await create()).json();
  const path = '/api/jobs/' + job.id;
  const events = await api(path + '/events', { signal: AbortSignal.timeout(5000) });
  await reached;
  try {
    const file = join(dataDir, 'jobs', job.id + '.json');
    await rm(file);
    await mkdir(file);
  } finally {
    release();
  }
  assert.doesNotMatch(await events.text(), /event: done/);
  assert.equal((await (await api(path)).json()).job.state, 'running');
});
