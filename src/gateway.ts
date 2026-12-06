import type { Account, ConcreteProtocol, Model, RouteProvenance, TokenUsage } from './types';
import { boundedText } from './http';

/**
 * X-Magpie-Account header value. Non-ASCII account names are percent-encoded
 * per Magpie's convention (v0.1.2658+).
 */
export function accountHeader(account: string): string {
  return /^[\x20-\x7e]*$/.test(account) ? account : encodeURIComponent(account);
}

export function resolveProtocol(
  requested: 'auto' | ConcreteProtocol,
  nativeEndpoints: string[] = [],
): ConcreteProtocol {
  if (requested !== 'auto') return requested;
  for (const ep of nativeEndpoints) {
    if (ep.includes('/messages')) return 'messages';
    if (ep.includes('/responses')) return 'responses';
    if (ep.includes('/chat/completions')) return 'chat/completions';
  }
  return 'chat/completions';
}

export interface InvokeParams {
  model: string;
  protocol: ConcreteProtocol;
  system?: string;
  user: string;
  account?: string;
  session: string;
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface InvokeResult {
  httpStatus: number;
  text: string;
  usage?: TokenUsage;
  latencyMs: number;
  refusal?: boolean;
  truncated?: boolean;
}

function parseUsage(raw: any): TokenUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const promptTokens =
    typeof raw.prompt_tokens === 'number'
      ? raw.prompt_tokens
      : typeof raw.input_tokens === 'number'
        ? raw.input_tokens
        : undefined;
  const completionTokens =
    typeof raw.completion_tokens === 'number'
      ? raw.completion_tokens
      : typeof raw.output_tokens === 'number'
        ? raw.output_tokens
        : undefined;
  const cacheCreationTokens =
    typeof raw.cache_creation_input_tokens === 'number' ? raw.cache_creation_input_tokens : undefined;
  const cacheReadTokens =
    typeof raw.cache_read_input_tokens === 'number'
      ? raw.cache_read_input_tokens
      : typeof raw.prompt_tokens_details?.cached_tokens === 'number'
        ? raw.prompt_tokens_details.cached_tokens
        : typeof raw.input_tokens_details?.cached_tokens === 'number'
          ? raw.input_tokens_details.cached_tokens
          : undefined;

  // For Anthropic /v1/messages, input_tokens excludes cache_creation + cache_read
  const effectivePrompt =
    typeof raw.input_tokens === 'number' &&
    (typeof raw.cache_creation_input_tokens === 'number' ||
      typeof raw.cache_read_input_tokens === 'number')
      ? raw.input_tokens +
        (raw.cache_creation_input_tokens || 0) +
        (raw.cache_read_input_tokens || 0)
      : promptTokens;

  const totalTokens =
    typeof raw.total_tokens === 'number'
      ? raw.total_tokens
      : effectivePrompt !== undefined && completionTokens !== undefined
        ? effectivePrompt + completionTokens
        : undefined;

  if (
    effectivePrompt === undefined &&
    completionTokens === undefined &&
    cacheReadTokens === undefined
  ) {
    return undefined;
  }

  return {
    promptTokens: effectivePrompt,
    completionTokens,
    totalTokens,
    cachedTokens: cacheReadTokens,
    cacheCreationTokens,
    cacheReadTokens,
  };
}

function blockText(part: any): string {
  if (typeof part?.text === 'string') return part.text;
  return typeof part?.refusal === 'string' ? part.refusal : '';
}

function parseReply(protocol: ConcreteProtocol, data: any): Pick<InvokeResult, 'text' | 'refusal' | 'truncated'> {
  if (protocol === 'chat/completions') {
    const choice = data?.choices?.[0];
    const message = choice?.message;
    const parts = Array.isArray(message?.content) ? message.content : [];
    const text = typeof message?.content === 'string' ? message.content : parts
      .map((part: any) => typeof part === 'string' ? part : blockText(part))
      .join('');
    return {
      text: text || blockText(message),
      refusal: Boolean(message?.refusal) || choice?.finish_reason === 'content_filter'
        || parts.some((part: any) => part?.type === 'refusal'),
      truncated: choice?.finish_reason === 'length',
    };
  }

  if (protocol === 'messages') {
    const blocks = Array.isArray(data?.content) ? data.content : [];
    return {
      text: blocks.filter((b: any) => b?.type === 'text' || b?.type === 'refusal')
        .map(blockText).join('\n'),
      refusal: data?.stop_reason === 'refusal' || blocks.some((b: any) => b?.type === 'refusal'),
      truncated: data?.stop_reason === 'max_tokens',
    };
  }

  const output = Array.isArray(data?.output) ? data.output : [];
  const blocks = output.flatMap((item: any) =>
    item?.type === 'message' && Array.isArray(item.content) ? item.content : [item]
  );
  return {
    text: typeof data?.output_text === 'string' && data.output_text
      ? data.output_text : blocks.map(blockText).filter(Boolean).join('\n'),
    refusal: blocks.some((b: any) => b?.type === 'refusal') || data?.incomplete_details?.reason === 'content_filter',
    truncated: data?.status === 'incomplete',
  };
}

export class Gateway {
  constructor(
    readonly url: string,
    private readonly key = '',
  ) {}

  headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      'content-type': 'application/json',
      ...(this.key ? { authorization: `Bearer ${this.key}` } : {}),
      ...extra,
    };
  }

  redact(message: unknown): string {
    return String(message instanceof Error ? message.message : message)
      .replaceAll(this.key || '\u0000', '[redacted]')
      .slice(0, 500);
  }

  async catalog(): Promise<{ models: Model[]; accounts: Account[] }> {
    const res = await fetch(`${this.url}/v1/models`, {
      headers: this.headers(),
      signal: AbortSignal.timeout(5000),
      redirect: 'error',
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`Magpie model catalog returned HTTP ${res.status}.`);
    }
    const data = JSON.parse(await boundedText(res, 4 * 1024 * 1024)) as {
      data?: Record<string, any>[];
    };

    const models: Model[] = (data.data || [])
      .filter((m) => {
        if (typeof m.id !== 'string' || !m.id.includes('/') || m.id.startsWith('group/')) {
          return false;
        }
        if (/^(embedding|image|audio)(_|$)/.test(m.type || '')) return false;
        if (Array.isArray(m.modalities?.output) && !m.modalities.output.includes('text')) {
          return false;
        }
        const native = Array.isArray(m.native_endpoints) ? m.native_endpoints : [];
        return (
          !native.length ||
          !native.every(
            (ep: unknown) => typeof ep === 'string' && /\/(images|embeddings|audio)\b/.test(ep),
          )
        );
      })
      .map((m) => ({
        id: m.id,
        name: String(m.display_name || m.name || m.id),
        provider: m.id.split('/')[0],
        efforts: (Array.isArray(m.reasoning_levels)
          ? m.reasoning_levels
          : (m.supported_reasoning_levels || []).map((v: any) => v.effort)
        ).filter((v: unknown) => typeof v === 'string'),
        nativeEndpoints: Array.isArray(m.native_endpoints)
          ? m.native_endpoints.filter((v: unknown) => typeof v === 'string')
          : [],
      }));

    // kept=1 reads Magpie's cached report without probing upstream accounts.
    const accounts: Account[] = [];
    try {
      const quotas = await fetch(`${this.url}/v1/magpie/quotas?kept=1`, {
        headers: this.headers(),
        signal: AbortSignal.timeout(2500),
        redirect: 'error',
      });
      if (quotas.ok) {
        const report = JSON.parse(await boundedText(quotas, 1024 * 1024));
        for (const item of report.data || []) {
          if (
            typeof item.provider === 'string' &&
            typeof item.user === 'string' &&
            item.user &&
            (!item.kind || item.kind === 'subscription')
          ) {
            if (!accounts.some((a) => a.provider === item.provider && a.id === item.user)) {
              accounts.push({
                id: item.user,
                name: String(item.alias || item.user),
                provider: item.provider,
              });
            }
          }
        }
      } else {
        await quotas.body?.cancel();
      }
    } catch {
      // Account enumeration is optional.
    }

    return { models, accounts };
  }

  async invoke(params: InvokeParams): Promise<InvokeResult> {
    const start = Date.now();
    const extraHeaders: Record<string, string> = {
      'x-magpie-session': params.session,
    };
    if (params.account) {
      extraHeaders['x-magpie-account'] = accountHeader(params.account);
    }

    let endpoint: string;
    let body: Record<string, unknown>;
    const maxTokens = params.maxTokens ?? 1200;

    if (params.protocol === 'messages') {
      endpoint = `${this.url}/v1/messages`;
      extraHeaders['anthropic-version'] = '2023-06-01';
      body = {
        model: params.model,
        max_tokens: maxTokens,
        temperature: 0,
        stream: false,
        ...(params.system ? { system: params.system } : {}),
        messages: [{ role: 'user', content: params.user }],
      };
    } else if (params.protocol === 'responses') {
      endpoint = `${this.url}/v1/responses`;
      body = {
        model: params.model,
        max_output_tokens: maxTokens,
        temperature: 0,
        stream: false,
        ...(params.system ? { instructions: params.system } : {}),
        input: params.user,
      };
    } else {
      endpoint = `${this.url}/v1/chat/completions`;
      const messages: Array<{ role: string; content: string }> = [];
      if (params.system) {
        messages.push({ role: 'system', content: params.system });
      }
      messages.push({ role: 'user', content: params.user });
      body = {
        model: params.model,
        max_tokens: maxTokens,
        temperature: 0,
        stream: false,
        messages,
      };
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: this.headers(extraHeaders),
      body: JSON.stringify(body),
      signal: params.signal,
      redirect: 'error',
    });

    const rawText = await boundedText(res, 2 * 1024 * 1024);
    const latencyMs = Date.now() - start;

    if (!res.ok) {
      let detail = rawText.slice(0, 300);
      try {
        const errJson = JSON.parse(rawText);
        detail = errJson?.error?.message || errJson?.message || detail;
      } catch {
        // keep text slice
      }
      throw Object.assign(new Error(`HTTP ${res.status}: ${this.redact(detail)}`), {
        httpStatus: res.status,
      });
    }

    let data: any;
    try {
      data = JSON.parse(rawText);
    } catch {
      throw new Error(`Invalid JSON response from gateway (${rawText.slice(0, 120)})`);
    }

    return {
      httpStatus: res.status,
      ...parseReply(params.protocol, data),
      usage: parseUsage(data.usage),
      latencyMs,
    };
  }

  async route(provenance: RouteProvenance): Promise<void> {
    try {
      const res = await fetch(
        `${this.url}/v1/magpie/route?session=${encodeURIComponent(provenance.session)}`,
        {
          headers: this.headers(),
          signal: AbortSignal.timeout(2500),
          redirect: 'error',
        },
      );
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`Route metadata HTTP ${res.status}`);
      }
      provenance.route = JSON.parse(await boundedText(res, 256 * 1024));
      const route = (provenance.route as any)?.route ?? (provenance.route as any);
      if (route?.model && typeof route.model === 'string') {
        provenance.routedModel = route.model;
        if (route.model !== provenance.requestedModel) {
          provenance.mismatch = true;
        }
      }
    } catch (e) {
      provenance.routeError = this.redact(e);
    }
  }
}
