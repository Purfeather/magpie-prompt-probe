import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import type { ResolvedOptions } from './config';

export const APP_NAME = 'magpie-prompt-probe';
export const PROTOCOL_VERSION = 1;
export const VERSION = '0.1.0';

async function loadOrCreateSecret(dataDir: string): Promise<string> {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const keyPath = join(dataDir, '.service-key');
  const secret = randomBytes(32).toString('hex');
  try {
    await writeFile(keyPath, secret, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return secret;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
  }
  // Another host may have opened the file but not finished writing it yet.
  for (let attempt = 0; attempt < 10; attempt++) {
    const existing = (await readFile(keyPath, 'utf8')).trim();
    if (existing.length >= 32) return existing;
    await delay(20);
  }
  throw new Error('Incomplete .service-key');
}

export async function serviceIdentity(opt: ResolvedOptions) {
  const secret = await loadOrCreateSecret(opt.dataDir);
  const payload = JSON.stringify({
    gateway: opt.gateway,
    apiKey: opt.apiKey,
    dataDir: opt.dataDir,
    demo: opt.demo,
    port: opt.port,
  });
  const configuration = createHmac('sha256', secret).update(payload).digest('hex');
  return {
    app: APP_NAME,
    version: VERSION,
    protocol: PROTOCOL_VERSION,
    configuration,
  };
}
