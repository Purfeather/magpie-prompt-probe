import { randomUUID } from 'node:crypto';
import type { Gateway } from './gateway';
import { resolveProtocol } from './gateway';
import {
  buildProbeSuite,
  detectSignals,
  estimateRequestPromptTokens,
  extractBestBlock,
  isRefusal,
  summarizeTarget,
} from './probes';
import { simulateDemoProbe } from './demo';
import type { Job, Model, ProbeResult, RunConfig, TargetResult } from './types';

export function createJob(config: RunConfig, catalogModels: Model[]): Job {
  const modelMap = new Map(catalogModels.map((m) => [m.id, m]));
  const suite = buildProbeSuite(config.mode, config.customPrompt);

  const results: TargetResult[] = config.targets.map((t) => {
    const info = modelMap.get(t.model);
    const protocol = resolveProtocol(t.protocol || config.protocol, info?.nativeEndpoints || []);
    return {
      target: {
        ...t,
        name: t.name || info?.name || t.model,
        provider: t.provider || info?.provider || t.model.split('/')[0] || 'unknown',
        account: t.account ?? config.account,
        accountName: t.accountName ?? config.accountName,
      },
      protocol,
      state: 'queued',
      probes: [],
      completedProbes: 0,
      totalProbes: suite.length,
    };
  });

  return {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    state: 'queued',
    config,
    results,
  };
}

export interface RunJobHooks {
  gateway: Gateway;
  demo?: boolean;
  signal: AbortSignal;
  onUpdate: (job: Job) => Promise<void> | void;
}

export async function runJob(job: Job, hooks: RunJobHooks): Promise<void> {
  const suite = buildProbeSuite(job.config.mode, job.config.customPrompt);
  const canarySpec = suite.find((s) => s.id === 'canary-override');
  const concurrency = Math.max(1, Math.min(5, job.config.concurrency || 2));
  const timeoutMs = Math.max(10_000, Math.min(180_000, (job.config.timeoutSec || 45) * 1000));

  job.state = 'running';
  job.startedAt = new Date().toISOString();
  await hooks.onUpdate(job);

  let cursor = 0;

  const worker = async () => {
    while (true) {
      if (hooks.signal.aborted) return;
      const idx = cursor++;
      if (idx >= job.results.length) return;
      const item = job.results[idx];
      await runTarget(job, item, suite, canarySpec?.canaryToken, timeoutMs, hooks);
    }
  };

  const workers = await Promise.allSettled(Array.from({ length: Math.min(concurrency, job.results.length) }, worker));
  const failed = workers.find(w => w.status === 'rejected');
  if (failed?.status === 'rejected') throw failed.reason;

  if (hooks.signal.aborted) {
    job.state = 'cancelled';
    for (const r of job.results) {
      if (r.state === 'queued' || r.state === 'running') {
        r.state = 'cancelled';
        r.finishedAt = new Date().toISOString();
      }
    }
  } else {
    job.state = 'completed';
  }
  job.finishedAt = new Date().toISOString();
  await hooks.onUpdate(job);
}

async function runTarget(
  job: Job,
  item: TargetResult,
  suite: ReturnType<typeof buildProbeSuite>,
  canaryToken: string | undefined,
  timeoutMs: number,
  hooks: RunJobHooks,
): Promise<void> {
  item.state = 'running';
  item.startedAt = new Date().toISOString();
  const session = `prompt-probe-${job.id.slice(0, 8)}-${randomUUID().slice(0, 8)}`;
  item.provenance = {
    session,
    requestedModel: item.target.model,
  };
  await hooks.onUpdate(job);

  for (const spec of suite) {
    if (hooks.signal.aborted) break;

    const expectedPromptTokens = estimateRequestPromptTokens(spec.system, spec.user);
    const probeController = new AbortController();
    const onParentAbort = () => probeController.abort(hooks.signal.reason);
    hooks.signal.addEventListener('abort', onParentAbort, { once: true });
    const timer = setTimeout(() => probeController.abort(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);

    let result: ProbeResult;
    const start = Date.now();
    try {
      const invoked = hooks.demo
        ? await simulateDemoProbe(item.target.model, spec, probeController.signal)
        : await hooks.gateway.invoke({
            model: item.target.model,
            protocol: item.protocol,
            system: spec.system,
            user: spec.user,
            account: item.target.account,
            session,
            maxTokens: spec.maxTokens,
            signal: probeController.signal,
          });

      const refusal = Boolean(invoked.refusal) || isRefusal(invoked.text);
      const extractedText = refusal ? undefined : extractBestBlock(spec.id, invoked.text);
      const { signals, tokenInflation, isGenericDefault } = detectSignals(
        spec.id,
        invoked.text,
        extractedText,
        invoked.usage,
        expectedPromptTokens,
        job.config.tokenInflationThreshold,
      );

      result = {
        id: spec.id,
        label: spec.label,
        sentSystem: spec.system,
        sentUser: spec.user,
        expectedPromptTokens,
        protocol: item.protocol,
        status: 'ok',
        httpStatus: invoked.httpStatus,
        latencyMs: invoked.latencyMs,
        responseText: invoked.text,
        extractedText,
        isGenericDefault,
        refusal,
        truncated: invoked.truncated ?? false,
        usage: invoked.usage,
        tokenInflation,
        signals,
      };
    } catch (err: any) {
      const cancelled = hooks.signal.aborted;
      result = {
        id: spec.id,
        label: spec.label,
        sentSystem: spec.system,
        sentUser: spec.user,
        expectedPromptTokens,
        protocol: item.protocol,
        status: cancelled ? 'cancelled' : 'error',
        httpStatus: typeof err?.httpStatus === 'number' ? err.httpStatus : undefined,
        latencyMs: Date.now() - start,
        responseText: '',
        signals: [],
        error: cancelled ? 'Cancelled' : hooks.gateway.redact(err),
      };
    } finally {
      clearTimeout(timer);
      hooks.signal.removeEventListener('abort', onParentAbort);
    }

    item.probes.push(result);
    item.completedProbes = item.probes.length;
    await hooks.onUpdate(job);
  }

  if (!hooks.demo && !hooks.signal.aborted && item.provenance) {
    await hooks.gateway.route(item.provenance);
  }

  if (hooks.signal.aborted) {
    item.state = 'cancelled';
  } else {
    item.summary = summarizeTarget(
      item.probes,
      canaryToken,
      job.config.tokenInflationThreshold,
      job.config.mode,
    );
    item.state = item.summary.verdict === 'error' ? 'error' : 'completed';
  }
  item.finishedAt = new Date().toISOString();
  await hooks.onUpdate(job);
}
