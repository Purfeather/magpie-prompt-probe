import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Job } from './types';

const MAX_JOBS = 200;

async function unlinkIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

export class Store {
  readonly jobs = new Map<string, Job>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {}

  async load(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    let files: string[];
    try {
      files = await readdir(this.dir);
    } catch {
      return;
    }
    const loaded: Job[] = [];
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const raw = await readFile(join(this.dir, file), 'utf8');
        const job = JSON.parse(raw) as Job;
        if (!job || typeof job.id !== 'string') continue;
        if (job.state === 'queued' || job.state === 'running') {
          job.state = 'interrupted';
          job.finishedAt = job.finishedAt || new Date().toISOString();
          for (const r of job.results || []) {
            if (r.state === 'queued' || r.state === 'running') {
              r.state = 'cancelled';
              r.finishedAt = r.finishedAt || job.finishedAt;
            }
          }
          await this.writeAtomically(job);
        }
        loaded.push(job);
      } catch {
        // ignore corrupt job file
      }
    }
    loaded.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    for (const job of loaded.slice(0, MAX_JOBS)) {
      this.jobs.set(job.id, job);
    }
  }

  list(): Job[] {
    return Array.from(this.jobs.values()).sort((a, b) =>
      (b.createdAt || '').localeCompare(a.createdAt || ''),
    );
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  save(job: Job): Promise<void> {
    const snapshot = structuredClone(job);
    return this.enqueue(async () => {
      await this.writeAtomically(snapshot);
      this.jobs.set(snapshot.id, snapshot);
      await this.prune();
    });
  }

  delete(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      if (!this.jobs.has(id)) return false;
      await unlinkIfExists(join(this.dir, `${id}.json`));
      return this.jobs.delete(id);
    });
  }

  async flush(): Promise<void> {
    await this.queue;
  }

  private async writeAtomically(job: Job): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const target = join(this.dir, `${job.id}.json`);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      await writeFile(tmp, JSON.stringify(job, null, 2), { encoding: 'utf8', mode: 0o600 });
      await rename(tmp, target);
    } catch (err) {
      await unlinkIfExists(tmp);
      throw err;
    }
  }

  private async prune(): Promise<void> {
    const all = this.list();
    if (all.length <= MAX_JOBS) return;
    for (const old of all.slice(MAX_JOBS)) {
      await unlinkIfExists(join(this.dir, `${old.id}.json`));
      this.jobs.delete(old.id);
    }
  }
}
