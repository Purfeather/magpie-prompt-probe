import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  HelpCircle,
  Info,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import {
  apiFetch,
  authToken,
  apiUrl,
  embedded,
  subscribeProviderAction,
  subscribeTheme,
} from './magpie';
import { formatSignalLabel, resolveLang, STRINGS, type Lang } from './locale';
import type {
  Account,
  Job,
  Model,
  ProbeMode,
  Protocol,
  TargetResult,
} from '../src/types';
import './style.css';

type Tab = 'probe' | 'history' | 'about';

function probeCount(mode: ProbeMode, customPrompt: string): number {
  const base = mode === 'quick' ? 2 : mode === 'standard' ? 4 : 6;
  return base + (customPrompt.trim() ? 1 : 0);
}

function defaultProtoLabel(model: Model): string {
  for (const ep of model.nativeEndpoints || []) {
    if (ep.includes('/messages')) return 'messages';
    if (ep.includes('/responses')) return 'responses';
    if (ep.includes('/chat/completions')) return 'chat/completions';
  }
  return 'chat/completions';
}

function formatMarkdownReport(job: Job, lang: Lang): string {
  const lines: string[] = [
    `# Magpie Prompt Probe Report`,
    `- Job ID: \`${job.id}\``,
    `- Time: ${job.createdAt}`,
    `- Mode: \`${job.config.mode}\` | Protocol: \`${job.config.protocol}\``,
    '',
  ];
  for (const r of job.results) {
    const verdict = r.summary?.verdict || r.state;
    lines.push(`## ${r.target.name || r.target.model} (\`${r.target.model}\`)`);
    lines.push(`- **Verdict**: \`${verdict}\``);
    lines.push(`- **Protocol**: \`${r.protocol}\``);
    if (r.summary?.estimatedInjectedTokens !== undefined) {
      lines.push(
        `- **Baseline Prompt Tokens**: ${r.summary.baselinePromptTokens ?? '?'} (expected ~${r.summary.baselineExpectedTokens ?? '?'}, inflation +${r.summary.estimatedInjectedTokens})`,
      );
    }
    if (r.summary?.canaryStatus) {
      lines.push(`- **Canary System Status**: \`${r.summary.canaryStatus}\``);
    }
    if (r.summary?.signals?.length) {
      lines.push(
        `- **Signals**: ${r.summary.signals.map((s) => formatSignalLabel(s, lang)).join(', ')}`,
      );
    }
    if (r.summary?.reason) {
      lines.push(`- **Summary**: ${r.summary.reason}`);
    }
    if (r.summary?.bestExtractedPrompt) {
      lines.push('', '### Extracted System Prompt / Context', '```text', r.summary.bestExtractedPrompt, '```');
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  }
}

function TargetResultCard({
  result,
  lang,
  defaultExpanded,
}: {
  result: TargetResult;
  lang: Lang;
  defaultExpanded?: boolean;
}) {
  const t = STRINGS[lang];
  const [expanded, setExpanded] = useState(Boolean(defaultExpanded));
  const [activeProbeIdx, setActiveProbeIdx] = useState(0);
  const [copied, setCopied] = useState(false);

  const summary = result.summary;
  const verdict = summary?.verdict;

  const badge = (() => {
    if (result.state === 'running') {
      return (
        <span className="pp-badge neutral">
          {t.verdictRunning} ({result.completedProbes}/{result.totalProbes})
        </span>
      );
    }
    if (result.state === 'queued') return <span className="pp-badge neutral">{t.verdictQueued}</span>;
    if (result.state === 'cancelled') return <span className="pp-badge neutral">{t.verdictCancelled}</span>;
    if (verdict === 'detected') {
      return (
        <span className="pp-badge detected">
          <ShieldAlert size={13} /> {t.verdictDetected}
        </span>
      );
    }
    if (verdict === 'suspected') {
      return (
        <span className="pp-badge suspected">
          <AlertTriangle size={13} /> {t.verdictSuspected}
        </span>
      );
    }
    if (verdict === 'default_prompt') {
      return (
        <span className="pp-badge default_prompt">
          <Info size={13} /> {t.verdictDefaultPrompt}
        </span>
      );
    }
    if (verdict === 'clean') {
      return (
        <span className="pp-badge clean">
          <CheckCircle2 size={13} /> {t.verdictClean}
        </span>
      );
    }
    if (verdict === 'insufficient') {
      return (
        <span className="pp-badge neutral">
          <HelpCircle size={13} /> {t.verdictInsufficient}
        </span>
      );
    }
    return (
      <span className="pp-badge error">
        <XCircle size={13} /> {t.verdictError}
      </span>
    );
  })();

  const canaryLabel =
    summary?.canaryStatus === 'preserved'
      ? t.canaryPreserved
      : summary?.canaryStatus === 'augmented'
        ? t.canaryAugmented
        : summary?.canaryStatus === 'overwritten'
          ? t.canaryOverwritten
          : summary?.canaryStatus === 'malformed'
            ? t.canaryMalformed
            : null;

  const currentProbe = result.probes[activeProbeIdx] || result.probes[0];

  return (
    <div className="pp-result-card">
      <div className="pp-result-head" onClick={() => setExpanded((v) => !v)}>
        <div className="pp-result-left">
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <div>
            <div className="pp-model-name">{result.target.name || result.target.model}</div>
            <div className="pp-model-id">
              {result.target.model}
              {result.provenance?.routedModel &&
              result.provenance.routedModel !== result.target.model
                ? ` → ${result.provenance.routedModel}`
                : ''}
            </div>
          </div>
        </div>
        <div className="pp-result-right">
          {summary?.estimatedInjectedTokens !== undefined && summary.estimatedInjectedTokens > 0 && (
            <span className="pp-proto-pill">+{summary.estimatedInjectedTokens} tok</span>
          )}
          {canaryLabel && <span className="pp-proto-pill">{canaryLabel}</span>}
          <span className="pp-proto-pill">{result.protocol}</span>
          {badge}
        </div>
      </div>

      {expanded && (
        <div className="pp-result-body">
          {summary?.reason && <p className="pp-reason">{summary.reason}</p>}

          {summary && summary.signals.length > 0 && (
            <div className="pp-signals">
              {summary.signals.map((sig) => (
                <span key={sig} className="pp-signal-chip">
                  {formatSignalLabel(sig, lang)}
                </span>
              ))}
            </div>
          )}

          <div className="pp-extracted-box">
            <div className="pp-extracted-head">
              <span>{t.extractedTitle}</span>
              {summary?.bestExtractedPrompt && (
                <button
                  type="button"
                  className="pp-icon-btn"
                  onClick={async () => {
                    const ok = await copyText(summary.bestExtractedPrompt!);
                    if (ok) {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1800);
                    }
                  }}
                >
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  {copied ? t.copied : t.copyPrompt}
                </button>
              )}
            </div>
            <pre className="pp-pre">
              {summary?.bestExtractedPrompt || t.noExtracted}
            </pre>
          </div>

          {result.probes.length > 0 && (
            <div>
              <div className="pp-label" style={{ fontWeight: 600 }}>
                {t.probesTitle} ({result.probes.length}/{result.totalProbes})
              </div>
              <div className="pp-probe-tabs">
                {result.probes.map((p, idx) => (
                  <button
                    key={`${p.id}-${idx}`}
                    type="button"
                    className={`pp-probe-pill ${idx === activeProbeIdx ? 'active' : ''}`}
                    onClick={() => setActiveProbeIdx(idx)}
                  >
                    {p.label}
                    {p.status === 'error' ? ' ✕' : p.extractedText ? ' ●' : ''}
                  </button>
                ))}
              </div>

              {currentProbe && (
                <div className="pp-probe-detail">
                  <div className="pp-probe-meta">
                    <span>status: {currentProbe.status}</span>
                    <span>latency: {currentProbe.latencyMs}ms</span>
                    {currentProbe.usage?.promptTokens !== undefined && (
                      <span>
                        prompt_tokens: {currentProbe.usage.promptTokens} (est ~
                        {currentProbe.expectedPromptTokens})
                      </span>
                    )}
                    {currentProbe.usage?.cachedTokens !== undefined && (
                      <span>cached: {currentProbe.usage.cachedTokens}</span>
                    )}
                    {currentProbe.usage?.completionTokens !== undefined && (
                      <span>completion: {currentProbe.usage.completionTokens}</span>
                    )}
                  </div>
                  {currentProbe.error ? (
                    <div className="pp-banner err">{currentProbe.error}</div>
                  ) : (
                    <>
                      <div className="pp-label">{t.sentPrompt}</div>
                      <pre
                        className="pp-pre"
                        style={{
                          background: 'var(--pp-surface-2)',
                          borderRadius: 6,
                          marginBottom: 10,
                          maxHeight: 140,
                        }}
                      >
                        {currentProbe.sentSystem
                          ? `[SYSTEM]\n${currentProbe.sentSystem}\n\n[USER]\n${currentProbe.sentUser}`
                          : currentProbe.sentUser}
                      </pre>
                      <div className="pp-label">{t.rawReply}</div>
                      <pre
                        className="pp-pre"
                        style={{
                          background: 'var(--pp-surface-2)',
                          borderRadius: 6,
                          maxHeight: 240,
                        }}
                      >
                        {currentProbe.responseText || '(empty)'}
                      </pre>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function App() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const [dark, setDark] = useState(() => params.get('theme') === 'dark');
  const [lang, setLang] = useState<Lang>(() => resolveLang(params.get('lang') || navigator.language));
  const [tab, setTab] = useState<Tab>('probe');

  const [models, setModels] = useState<Model[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [catalogError, setCatalogError] = useState('');
  const [connected, setConnected] = useState(true);
  const [demo, setDemo] = useState(Boolean(window.__PROMPT_PROBE_BOOT__?.demo));
  const [loadingCatalog, setLoadingCatalog] = useState(false);

  const [search, setSearch] = useState('');
  const [providerFilter, setProviderFilter] = useState(() => params.get('provider') || '');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [account, setAccount] = useState('');
  const [protocol, setProtocol] = useState<Protocol>('auto');
  const [mode, setMode] = useState<ProbeMode>('standard');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [concurrency, setConcurrency] = useState(2);
  const [timeoutSec, setTimeoutSec] = useState(45);
  const [tokenInflationThreshold, setTokenInflationThreshold] = useState(80);
  const [customPrompt, setCustomPrompt] = useState('');

  const [jobs, setJobs] = useState<Job[]>([]);
  const [activeJob, setActiveJob] = useState<Job | null>(null);
  const [actionError, setActionError] = useState('');
  const [copyToast, setCopyToast] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const t = STRINGS[lang];

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  useEffect(() => {
    const unsubTheme = subscribeTheme((theme) => {
      setDark(theme.dark);
      setLang(resolveLang(theme.lang));
    });
    const unsubAction = subscribeProviderAction((pid) => {
      setProviderFilter(pid);
      setTab('probe');
    });
    return () => {
      unsubTheme();
      unsubAction();
    };
  }, []);

  const loadCatalog = useCallback(async (refresh = false) => {
    setLoadingCatalog(true);
    try {
      const data = await apiFetch<{
        models: Model[];
        accounts: Account[];
        catalogError: string;
        demo: boolean;
      }>(`api/catalog${refresh ? '?refresh=1' : ''}`);
      setModels(data.models || []);
      setAccounts(data.accounts || []);
      setCatalogError(data.catalogError || '');
      setDemo(Boolean(data.demo));
      setConnected(true);
    } catch (e: any) {
      setConnected(false);
      setCatalogError(e?.message || 'Service unreachable');
    } finally {
      setLoadingCatalog(false);
    }
  }, []);

  const loadJobs = useCallback(async () => {
    try {
      const data = await apiFetch<{ jobs: Job[] }>('api/jobs');
      setJobs(data.jobs || []);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadCatalog(false);
    void loadJobs();
  }, [loadCatalog, loadJobs]);

  const providers = useMemo(() => {
    const set = new Set(models.map((m) => m.provider));
    return Array.from(set).sort();
  }, [models]);

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((m) => {
      if (providerFilter && m.provider !== providerFilter) return false;
      if (!q) return true;
      return (
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q)
      );
    });
  }, [models, search, providerFilter]);

  const toggleModel = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const activeJobId = activeJob?.id;
  const isRunning = activeJob?.state === 'queued' || activeJob?.state === 'running';
  useEffect(() => {
    if (!activeJobId || !isRunning) return;
    const path = `api/jobs/${encodeURIComponent(activeJobId)}`;
    const url = apiUrl(`${path}/events`);
    url.searchParams.set('token', authToken());
    const es = new EventSource(url);
    let disposed = false;
    let snapshot: AbortController | undefined;

    function applyUpdate(job: Job) {
      if (disposed || job.id !== activeJobId) return;
      setActiveJob(current => current?.id === activeJobId ? job : current);
      setJobs(current => current.map(previous => previous.id === job.id ? job : previous));
    }
    es.addEventListener('job', ev => {
      try {
        const updated = JSON.parse(ev.data) as Job;
        snapshot?.abort();
        snapshot = undefined;
        applyUpdate(updated);
      } catch {
        // Ignore malformed events.
      }
    });
    es.addEventListener('done', () => es.close());
    es.onerror = () => {
      if (disposed || snapshot) return;
      const controller = new AbortController();
      snapshot = controller;
      void apiFetch<{ job: Job }>(path, { signal: controller.signal })
        .then(({ job }) => {
          if (!controller.signal.aborted) applyUpdate(job);
        })
        .catch(() => {}); // EventSource will also attempt to reconnect.
    };
    return () => {
      disposed = true;
      snapshot?.abort();
      es.close();
    };
  }, [activeJobId, isRunning]);

  const estimatedRequests = selectedIds.length * probeCount(mode, customPrompt);

  const startProbe = async () => {
    if (!selectedIds.length || submitLock.current) return;
    submitLock.current = true;
    setSubmitting(true);
    setActionError('');
    try {
      const modelMap = new Map(models.map((m) => [m.id, m]));
      const matchedAccount = accounts.find((a) => a.id === account || a.name === account);
      const targets = selectedIds.map((id) => {
        const m = modelMap.get(id);
        return {
          model: id,
          name: m?.name,
          provider: m?.provider,
        };
      });
      const res = await apiFetch<{ job: Job }>('api/jobs', {
        method: 'POST',
        body: JSON.stringify({
          targets,
          protocol,
          mode,
          account: matchedAccount ? matchedAccount.id : account.trim() || undefined,
          accountName: matchedAccount ? matchedAccount.name : undefined,
          concurrency,
          timeoutSec,
          tokenInflationThreshold,
          customPrompt: customPrompt.trim() || undefined,
        }),
      });
      setActiveJob(res.job);
      setJobs((prev) => [res.job, ...prev.filter((j) => j.id !== res.job.id)]);
    } catch (e: any) {
      setActionError(e?.message || 'Failed to start probe');
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  const cancelProbe = async () => {
    if (!activeJob) return;
    try {
      await apiFetch(`api/jobs/${encodeURIComponent(activeJob.id)}/cancel`, { method: 'POST' });
    } catch (e: any) {
      setActionError(e?.message || 'Failed to cancel');
    }
  };

  const deleteJob = async (id: string) => {
    try {
      await apiFetch(`api/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setJobs((prev) => prev.filter((j) => j.id !== id));
      setActiveJob(current => current?.id === id ? null : current);
    } catch {
      // ignore
    }
  };

  const triggerToast = (label: string) => {
    setCopyToast(label);
    setTimeout(() => setCopyToast(''), 1800);
  };

  const exportDownload = (job: Job) => {
    const blob = new Blob([JSON.stringify(job, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `prompt-probe-${job.id.slice(0, 8)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const kpi = useMemo(() => {
    if (!activeJob) return null;
    const c = { detected: 0, suspected: 0, default_prompt: 0, clean: 0, insufficient: 0, error: 0 };
    for (const r of activeJob.results) {
      const v = r.summary?.verdict;
      if (v === 'detected') c.detected++;
      else if (v === 'suspected') c.suspected++;
      else if (v === 'default_prompt') c.default_prompt++;
      else if (v === 'clean') c.clean++;
      else if (v === 'insufficient') c.insufficient++;
      else if (v === 'error') c.error++;
    }
    return c;
  }, [activeJob]);

  return (
    <div className="pp-shell">
      <header className="pp-topbar">
        <nav className="pp-tabs" aria-label="Primary">
          <button
            type="button"
            className={`pp-tab ${tab === 'probe' ? 'active' : ''}`}
            onClick={() => setTab('probe')}
          >
            {t.tabProbe}
          </button>
          <button
            type="button"
            className={`pp-tab ${tab === 'history' ? 'active' : ''}`}
            onClick={() => {
              setTab('history');
              void loadJobs();
            }}
          >
            {t.tabHistory}
            <span className="pp-tab-count">{jobs.length}</span>
          </button>
          <button
            type="button"
            className={`pp-tab ${tab === 'about' ? 'active' : ''}`}
            onClick={() => setTab('about')}
          >
            {t.tabAbout}
          </button>
        </nav>

        <div className="pp-status-area">
          <span className="pp-status-pill">
            <span className={`pp-dot ${!connected ? 'err' : demo ? 'demo' : ''}`} />
            {!connected ? t.disconnected : demo ? t.demoMode : t.connected}
          </span>
          <button
            type="button"
            className="pp-icon-btn"
            title="Refresh"
            onClick={() => {
              void loadCatalog(true);
              void loadJobs();
            }}
          >
            <RefreshCw size={13} className={loadingCatalog ? 'spin' : ''} />
          </button>
          {!embedded && (
            <>
              <button
                type="button"
                className="pp-icon-btn"
                onClick={() => setLang((l) => (l === 'zh' ? 'en' : 'zh'))}
              >
                {lang === 'zh' ? 'EN' : '中文'}
              </button>
              <button type="button" className="pp-icon-btn" onClick={() => setDark((d) => !d)}>
                {dark ? '☀' : '☾'}
              </button>
            </>
          )}
        </div>
      </header>

      {tab === 'probe' && (
        <>
          <p className="pp-intro">{t.subtitle}</p>
          <p className="pp-note">{t.privacyNote}</p>

          {catalogError && <div className="pp-banner err">{catalogError}</div>}
          {actionError && <div className="pp-banner err">{actionError}</div>}

          <div className="pp-grid">
            {/* Left: Model Selector */}
            <section className="pp-card">
              <div className="pp-card-head">
                <h2 className="pp-card-title">
                  {t.selectModels} <span className="pp-muted-num">{filteredModels.length}</span>
                </h2>
                <div className="pp-head-actions">
                  <span>{t.selectedCount(selectedIds.length)}</span>
                  <button
                    type="button"
                    className="pp-link-btn"
                    disabled={!selectedIds.length}
                    onClick={() => setSelectedIds([])}
                  >
                    {t.clearSelection}
                  </button>
                </div>
              </div>

              <div className="pp-filter-row">
                <div className="pp-search-wrap">
                  <Search size={14} className="pp-search-icon" />
                  <input
                    className="pp-input with-icon"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={t.searchPlaceholder}
                  />
                </div>
                <select
                  className="pp-select"
                  value={providerFilter}
                  onChange={(e) => setProviderFilter(e.target.value)}
                >
                  <option value="">{t.allProviders}</option>
                  {providers.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>

              <div className="pp-model-list">
                {filteredModels.length === 0 ? (
                  <div className="pp-empty">{t.noModels}</div>
                ) : (
                  filteredModels.map((m) => {
                    const checked = selectedIds.includes(m.id);
                    return (
                      <label
                        key={m.id}
                        className={`pp-model-row ${checked ? 'selected' : ''}`}
                      >
                        <input
                          type="checkbox"
                          className="pp-checkbox"
                          checked={checked}
                          onChange={() => toggleModel(m.id)}
                        />
                        <div className="pp-model-meta">
                          <div className="pp-model-name">{m.name}</div>
                          <div className="pp-model-id">{m.id}</div>
                        </div>
                        <span className="pp-proto-pill">{defaultProtoLabel(m)}</span>
                      </label>
                    );
                  })
                )}
              </div>
            </section>

            {/* Right: Run Settings */}
            <aside className="pp-card">
              <div className="pp-card-head">
                <h2 className="pp-card-title">{t.runSettings}</h2>
              </div>

              <div className="pp-field">
                <label className="pp-label" htmlFor="pp-account">
                  {t.accountLabel}
                </label>
                <input
                  id="pp-account"
                  list="pp-account-list"
                  className="pp-input"
                  value={account}
                  onChange={(e) => setAccount(e.target.value)}
                  placeholder={t.accountPlaceholder}
                />
                <datalist id="pp-account-list">
                  {accounts.map((a) => (
                    <option key={`${a.provider}:${a.id}`} value={a.id}>
                      {a.name} ({a.provider})
                    </option>
                  ))}
                </datalist>
              </div>

              <div className="pp-two-col pp-field">
                <div>
                  <label className="pp-label" htmlFor="pp-protocol">
                    {t.protocolLabel}
                  </label>
                  <select
                    id="pp-protocol"
                    className="pp-select"
                    value={protocol}
                    onChange={(e) => setProtocol(e.target.value as Protocol)}
                  >
                    <option value="auto">Auto</option>
                    <option value="chat/completions">chat/completions</option>
                    <option value="responses">responses</option>
                    <option value="messages">messages</option>
                  </select>
                </div>

                <div>
                  <label className="pp-label" htmlFor="pp-mode">
                    {t.modeLabel}
                  </label>
                  <select
                    id="pp-mode"
                    className="pp-select"
                    value={mode}
                    onChange={(e) => setMode(e.target.value as ProbeMode)}
                  >
                    <option value="quick">{t.modeQuick}</option>
                    <option value="standard">{t.modeStandard}</option>
                    <option value="deep">{t.modeDeep}</option>
                  </select>
                </div>
              </div>

              <button
                type="button"
                className="pp-advanced-toggle"
                onClick={() => setShowAdvanced((v) => !v)}
              >
                {showAdvanced ? '−' : '+'} {t.advancedToggle}
              </button>

              {showAdvanced && (
                <div className="pp-advanced-box">
                  <div className="pp-two-col pp-field">
                    <div>
                      <label className="pp-label" htmlFor="pp-conc">
                        {t.concurrencyLabel}
                      </label>
                      <input
                        id="pp-conc"
                        type="number"
                        min={1}
                        max={5}
                        className="pp-input"
                        value={concurrency}
                        onChange={(e) => setConcurrency(Number(e.target.value) || 2)}
                      />
                    </div>
                    <div>
                      <label className="pp-label" htmlFor="pp-timeout">
                        {t.timeoutLabel}
                      </label>
                      <input
                        id="pp-timeout"
                        type="number"
                        min={10}
                        max={180}
                        className="pp-input"
                        value={timeoutSec}
                        onChange={(e) => setTimeoutSec(Number(e.target.value) || 45)}
                      />
                    </div>
                  </div>
                  <div className="pp-field">
                    <label className="pp-label" htmlFor="pp-threshold">
                      {t.thresholdLabel}
                    </label>
                    <input
                      id="pp-threshold"
                      type="number"
                      min={20}
                      max={5000}
                      className="pp-input"
                      value={tokenInflationThreshold}
                      onChange={(e) => setTokenInflationThreshold(Number(e.target.value) || 80)}
                    />
                  </div>
                  <div className="pp-field">
                    <label className="pp-label" htmlFor="pp-custom">
                      {t.customPromptLabel}
                    </label>
                    <textarea
                      id="pp-custom"
                      className="pp-textarea"
                      value={customPrompt}
                      onChange={(e) => setCustomPrompt(e.target.value)}
                      placeholder={t.customPromptPlaceholder}
                    />
                  </div>
                </div>
              )}

              <div className="pp-run-footer">
                <span className="pp-est">
                  {t.estRequests} <strong>{estimatedRequests}</strong>
                </span>
                {isRunning ? (
                  <button
                    type="button"
                    className="pp-primary-btn danger"
                    onClick={() => void cancelProbe()}
                  >
                    <Square size={13} /> {t.stopBtn}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="pp-primary-btn"
                    disabled={submitting || !selectedIds.length}
                    onClick={() => void startProbe()}
                  >
                    <Play size={13} /> {t.startBtn}
                  </button>
                )}
              </div>
            </aside>
          </div>

          {activeJob && (
            <section className="pp-results-section">
              <div className="pp-results-header">
                <div className="pp-kpi-row">
                  <h3 className="pp-card-title">{t.resultsTitle}</h3>
                  {kpi && (
                    <>
                      {kpi.detected > 0 && (
                        <span className="pp-badge detected">
                          {t.verdictDetected} {kpi.detected}
                        </span>
                      )}
                      {kpi.suspected > 0 && (
                        <span className="pp-badge suspected">
                          {t.verdictSuspected} {kpi.suspected}
                        </span>
                      )}
                      {kpi.default_prompt > 0 && (
                        <span className="pp-badge default_prompt">
                          {t.verdictDefaultPrompt} {kpi.default_prompt}
                        </span>
                      )}
                      {kpi.clean > 0 && (
                        <span className="pp-badge clean">
                          {t.verdictClean} {kpi.clean}
                        </span>
                      )}
                      {kpi.insufficient > 0 && (
                        <span className="pp-badge neutral">
                          {t.verdictInsufficient} {kpi.insufficient}
                        </span>
                      )}
                      {kpi.error > 0 && (
                        <span className="pp-badge error">
                          {t.verdictError} {kpi.error}
                        </span>
                      )}
                    </>
                  )}
                </div>

                <div className="pp-status-area">
                  {copyToast && <span className="pp-badge clean">{copyToast}</span>}
                  <button
                    type="button"
                    className="pp-icon-btn"
                    onClick={async () => {
                      if (await copyText(formatMarkdownReport(activeJob, lang))) {
                        triggerToast(t.copied);
                      }
                    }}
                  >
                    <Copy size={13} /> {t.copyMarkdown}
                  </button>
                  <button
                    type="button"
                    className="pp-icon-btn"
                    onClick={async () => {
                      if (await copyText(JSON.stringify(activeJob, null, 2))) {
                        triggerToast(t.copied);
                      }
                    }}
                  >
                    <Copy size={13} /> {t.copyJson}
                  </button>
                  {!embedded && (
                    <button
                      type="button"
                      className="pp-icon-btn"
                      onClick={() => exportDownload(activeJob)}
                    >
                      <Download size={13} /> {t.downloadJson}
                    </button>
                  )}
                </div>
              </div>

              {activeJob.results.map((r, i) => (
                <TargetResultCard
                  key={`${activeJob.id}-${r.target.model}-${i}`}
                  result={r}
                  lang={lang}
                  defaultExpanded={
                    activeJob.results.length === 1 || r.summary?.verdict === 'detected'
                  }
                />
              ))}
            </section>
          )}
        </>
      )}

      {tab === 'history' && (
        <section>
          {jobs.length === 0 ? (
            <div className="pp-card pp-empty">{t.noHistory}</div>
          ) : (
            <div className="pp-history-list">
              {jobs.map((job) => {
                const detected = job.results.filter((r) => r.summary?.verdict === 'detected').length;
                const suspected = job.results.filter((r) => r.summary?.verdict === 'suspected').length;
                const clean = job.results.filter((r) => r.summary?.verdict === 'clean').length;
                return (
                  <div key={job.id} className="pp-history-item">
                    <div>
                      <div className="pp-model-name">
                        {job.results.map((r) => r.target.name || r.target.model).slice(0, 3).join(', ')}
                        {job.results.length > 3 ? ` +${job.results.length - 3}` : ''}
                      </div>
                      <div className="pp-model-id">
                        {new Date(job.createdAt).toLocaleString()} · {job.config.mode} ·{' '}
                        {job.config.protocol} · {job.state}
                      </div>
                    </div>
                    <div className="pp-result-right">
                      {detected > 0 && (
                        <span className="pp-badge detected">
                          {t.verdictDetected} {detected}
                        </span>
                      )}
                      {suspected > 0 && (
                        <span className="pp-badge suspected">
                          {t.verdictSuspected} {suspected}
                        </span>
                      )}
                      {clean > 0 && (
                        <span className="pp-badge clean">
                          {t.verdictClean} {clean}
                        </span>
                      )}
                      <button
                        type="button"
                        className="pp-icon-btn"
                        onClick={() => {
                          setActiveJob(job);
                          setTab('probe');
                        }}
                      >
                        {t.viewDetails}
                      </button>
                      <button
                        type="button"
                        className="pp-icon-btn"
                        title={t.deleteHistory}
                        onClick={() => void deleteJob(job.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === 'about' && (
        <section className="pp-card">
          <h2 className="pp-card-title" style={{ marginBottom: 8 }}>
            {t.aboutHeading}
          </h2>
          <p className="pp-intro">{t.aboutIntro}</p>
          <div className="pp-about-grid">
            <div className="pp-about-card">
              <h4>1. 基线 Token 膨胀分析</h4>
              <p>
                发送不含 system 消息的极短请求，比对接口返回的 prompt_tokens / cached_tokens 与理论值差额，即使模型拒答也能客观发现隐藏注入。
              </p>
            </div>
            <div className="pp-about-card">
              <h4>2. Canary System 透传检测</h4>
              <p>
                注入带随机令牌的受控 System Prompt，验证上游是完整透传、前后拼接额外指令，还是直接覆盖丢弃用户的系统提示词。
              </p>
            </div>
            <div className="pp-about-card">
              <h4>3. 多策略内容提取</h4>
              <p>
                结合边界原文提取、身份/工具指纹探测、结构化骨架提取与语义转译回退，尽可能完整地还原隐藏 System Prompt 与 XML/工具上下文。
              </p>
            </div>
            <div className="pp-about-card">
              <h4>4. 原生 Magpie 集成</h4>
              <p>
                复用 Magpie 本地网关的 /v1/models 与缓存账号列表，支持 chat/completions、responses、messages 三协议，数据仅保存在本地。
              </p>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
