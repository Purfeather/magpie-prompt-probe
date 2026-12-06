export type MagpieTheme = {
  dark: boolean;
  lang: string;
  tokens: Record<string, string>;
};

type ThemeListener = (theme: MagpieTheme) => void;
type MagpieBridge = {
  theme?: unknown;
  ready?: Promise<unknown>;
  onTheme?: (listener: (theme: unknown) => void) => void;
  onAction?: (listener: (action: { id?: string; provider?: { id?: string; name?: string } }) => void) => void;
};

declare global {
  interface Window {
    magpie?: MagpieBridge;
    __PROMPT_PROBE_BOOT__?: {
      token: string;
      version: string;
      demo: boolean;
    };
  }
}

export const embedded = typeof window !== 'undefined' && window.parent !== window;

export function normalizeTheme(value: unknown): MagpieTheme | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as { dark?: unknown; lang?: unknown; tokens?: unknown };
  if (typeof candidate.dark !== 'boolean') return null;
  const tokens: Record<string, string> = {};
  if (candidate.tokens && typeof candidate.tokens === 'object') {
    for (const [k, v] of Object.entries(candidate.tokens)) {
      if (typeof v === 'string') tokens[k] = v;
    }
  }
  return {
    dark: candidate.dark,
    lang: typeof candidate.lang === 'string' && candidate.lang ? candidate.lang : 'zh-CN',
    tokens,
  };
}

const listeners = new Set<ThemeListener>();
let wired = false;
let wiring = false;
let latest: MagpieTheme | null = null;

const bridgeLoaded =
  embedded && typeof document !== 'undefined'
    ? import('./vendor/magpie-bridge.js').catch(() => undefined)
    : Promise.resolve(undefined);

function publish(value: unknown) {
  const theme = normalizeTheme(value);
  if (!theme) return;
  latest = theme;
  document.documentElement.dataset.magpie = 'connected';
  for (const fn of listeners) {
    try {
      fn(theme);
    } catch {
      // isolate
    }
  }
}

function wire() {
  if (wired || wiring || !embedded) return;
  wiring = true;
  void bridgeLoaded.then(() => {
    const api = window.magpie;
    if (!api) return;
    wired = true;
    api.onTheme?.(publish);
    api.ready?.then(publish, () => undefined);
    if (api.theme) publish(api.theme);
  });
}

export function subscribeTheme(listener: ThemeListener): () => void {
  if (!embedded) return () => undefined;
  listeners.add(listener);
  if (latest) listener(latest);
  wire();
  return () => listeners.delete(listener);
}

export function subscribeProviderAction(onProvider: (providerId: string) => void): () => void {
  if (!embedded) return () => undefined;
  let active = true;
  void bridgeLoaded.then(() => {
    if (!active) return;
    window.magpie?.onAction?.((action) => {
      if (action?.provider?.id) onProvider(action.provider.id);
    });
  });
  return () => {
    active = false;
  };
}

export function authToken(): string {
  return window.__PROMPT_PROBE_BOOT__?.token || '';
}

export function apiUrl(path: string): URL {
  return new URL(path, window.location.href);
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const tok = authToken();
  if (tok) headers.set('authorization', `Bearer ${tok}`);
  if (init.body && !headers.has('content-type')) {
    headers.set('content-type', 'application/json');
  }
  const res = await fetch(apiUrl(path), { ...init, headers });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data as T;
}
