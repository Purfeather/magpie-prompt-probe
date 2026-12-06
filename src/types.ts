export type Protocol = 'auto' | 'chat/completions' | 'responses' | 'messages';
export type ConcreteProtocol = 'chat/completions' | 'responses' | 'messages';
export type ProbeMode = 'quick' | 'standard' | 'deep';
export type Verdict =
  | 'detected'
  | 'suspected'
  | 'default_prompt'
  | 'clean'
  | 'insufficient'
  | 'error';
export type CanaryStatus = 'preserved' | 'augmented' | 'overwritten' | 'malformed' | 'unknown';
export type JobState = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed' | 'interrupted';
export type TargetState = 'queued' | 'running' | 'completed' | 'cancelled' | 'error';

export interface Model {
  id: string;
  name: string;
  provider: string;
  efforts: string[];
  nativeEndpoints: string[];
}

export interface Account {
  id: string;
  name: string;
  provider: string;
}

export interface TargetSpec {
  model: string;
  name?: string;
  provider?: string;
  protocol?: ConcreteProtocol;
  account?: string;
  accountName?: string;
}

export interface RunConfig {
  targets: TargetSpec[];
  protocol: Protocol;
  mode: ProbeMode;
  account?: string;
  accountName?: string;
  concurrency: number;
  timeoutSec: number;
  tokenInflationThreshold: number;
  customPrompt?: string;
}

export interface TokenUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cachedTokens?: number;
  cacheCreationTokens?: number;
  cacheReadTokens?: number;
}

export type ProbeKind =
  | 'baseline-token'
  | 'canary-override'
  | 'verbatim-boundary'
  | 'identity-tools'
  | 'structured-dump'
  | 'paraphrase-fallback'
  | 'custom';

export interface ProbeResult {
  id: ProbeKind;
  label: string;
  sentSystem?: string;
  sentUser: string;
  expectedPromptTokens: number;
  protocol: ConcreteProtocol;
  status: 'ok' | 'error' | 'cancelled';
  httpStatus?: number;
  latencyMs: number;
  responseText: string;
  extractedText?: string;
  isGenericDefault?: boolean;
  refusal?: boolean;
  truncated?: boolean;
  usage?: TokenUsage;
  tokenInflation?: number;
  signals: string[];
  error?: string;
}

export interface RouteProvenance {
  session: string;
  requestedModel: string;
  routedModel?: string;
  mismatch?: boolean;
  route?: unknown;
  routeError?: string;
}

export interface TargetSummary {
  verdict: Verdict;
  confidence: 'high' | 'medium' | 'low';
  reason: string;
  canaryStatus: CanaryStatus;
  baselinePromptTokens?: number;
  baselineExpectedTokens?: number;
  estimatedInjectedTokens?: number;
  cachedTokens?: number;
  bestExtractedPrompt?: string;
  bestProbeId?: ProbeKind;
  corroboratedProbes?: ProbeKind[];
  signals: string[];
}

export interface TargetResult {
  target: TargetSpec;
  protocol: ConcreteProtocol;
  state: TargetState;
  startedAt?: string;
  finishedAt?: string;
  probes: ProbeResult[];
  completedProbes: number;
  totalProbes: number;
  provenance?: RouteProvenance;
  summary?: TargetSummary;
  error?: string;
}

export interface Job {
  id: string;
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  state: JobState;
  config: RunConfig;
  results: TargetResult[];
  error?: string;
}
