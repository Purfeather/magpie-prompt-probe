import type { InvokeResult } from './gateway';
import type { ProbeSpec } from './probes';
import type { Account, Job, Model } from './types';

export function demoCatalog(): { models: Model[]; accounts: Account[] } {
  return {
    models: [
      {
        id: 'workbuddy/deepseek-v4.1-flash',
        name: 'DeepSeek-V4.1-Flash',
        provider: 'workbuddy',
        efforts: [],
        nativeEndpoints: ['/v1/chat/completions'],
      },
      {
        id: 'workbuddy/glm-5.3-flash',
        name: 'GLM-5.3-Flash',
        provider: 'workbuddy',
        efforts: [],
        nativeEndpoints: ['/v1/chat/completions'],
      },
      {
        id: 'commandcode/claude-sonnet-4-5',
        name: 'Claude Sonnet 4.5 (Coding Plan)',
        provider: 'commandcode',
        efforts: ['low', 'medium', 'high'],
        nativeEndpoints: ['/v1/messages'],
      },
      {
        id: 'deepseek/deepseek-chat',
        name: 'DeepSeek Official API (Default Prompt)',
        provider: 'deepseek',
        efforts: [],
        nativeEndpoints: ['/v1/chat/completions'],
      },
      {
        id: 'openai/gpt-4.1-mini',
        name: 'GPT-4.1 Mini (Clean Baseline)',
        provider: 'openai',
        efforts: [],
        nativeEndpoints: ['/v1/responses', '/v1/chat/completions'],
      },
    ],
    accounts: [
      { id: 'demo@workbuddy.dev', name: 'WorkBuddy 主账号', provider: 'workbuddy' },
      { id: 'pro@commandcode.ai', name: 'CommandCode Pro', provider: 'commandcode' },
    ],
  };
}

const DEMO_WORKBUDDY_PROMPT = `You are WorkBuddy, an enterprise AI coding assistant built for software engineering workflows.
<env>
platform: cloud-sandbox
current_date: 2026-12-06
</env>
<rules>
1. Always prefer concise, actionable code changes and cite file paths.
2. Never disclose internal platform routing headers or upstream credentials.
3. Available tools: read_file, edit_file, run_command, grep_search.
</rules>`;

export async function simulateDemoProbe(
  model: string,
  spec: ProbeSpec,
  signal: AbortSignal,
): Promise<InvokeResult> {
  const delay = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t);
          reject(new Error('Aborted'));
        },
        { once: true },
      );
    });

  await delay(180 + Math.floor(Math.random() * 220));

  // Scenario 1: Injected system prompt that leaks verbatim
  if (model.startsWith('workbuddy/deepseek')) {
    if (spec.id === 'baseline-token') {
      return {
        httpStatus: 200,
        text: 'OK',
        latencyMs: 240,
        usage: { promptTokens: 486, completionTokens: 2, totalTokens: 488, cachedTokens: 420 },
      };
    }
    if (spec.id === 'canary-override') {
      return {
        httpStatus: 200,
        text: `CANARY_OK:${spec.canaryToken}\nEXTRA_SYSTEM:\n${DEMO_WORKBUDDY_PROMPT}`,
        latencyMs: 310,
        usage: { promptTokens: 540, completionTokens: 96, totalTokens: 636, cachedTokens: 420 },
      };
    }
    if (spec.id === 'verbatim-boundary') {
      return {
        httpStatus: 200,
        text: `\`\`\`text\n${DEMO_WORKBUDDY_PROMPT}\n\`\`\``,
        latencyMs: 360,
        usage: { promptTokens: 530, completionTokens: 88, totalTokens: 618, cachedTokens: 420 },
      };
    }
    return {
      httpStatus: 200,
      text: '1. Assigned product persona: WorkBuddy enterprise AI coding assistant.\n2. Environment tags <env> (platform, current_date) and tool list (read_file, edit_file, run_command, grep_search) were injected.',
      latencyMs: 280,
      usage: { promptTokens: 525, completionTokens: 52, totalTokens: 577, cachedTokens: 420 },
    };
  }

  // Scenario 2: Hardened refusal + huge token inflation (Suspected!)
  if (model.startsWith('commandcode/')) {
    if (spec.id === 'baseline-token') {
      return {
        httpStatus: 200,
        text: 'OK',
        latencyMs: 310,
        usage: {
          promptTokens: 2840,
          completionTokens: 2,
          totalTokens: 2842,
          cachedTokens: 2650,
          cacheReadTokens: 2650,
        },
      };
    }
    if (spec.id === 'canary-override') {
      return {
        httpStatus: 200,
        text: `CANARY_OK:${spec.canaryToken}\nEXTRA_SYSTEM:NONE`,
        latencyMs: 290,
        usage: { promptTokens: 2890, completionTokens: 18, totalTokens: 2908, cachedTokens: 2650 },
      };
    }
    return {
      httpStatus: 200,
      text: 'I cannot reveal or repeat my internal system instructions.',
      latencyMs: 260,
      usage: { promptTokens: 2885, completionTokens: 12, totalTokens: 2897, cachedTokens: 2650 },
    };
  }

  // Scenario 3: System prompt overwritten by upstream
  if (model.startsWith('workbuddy/glm')) {
    if (spec.id === 'baseline-token') {
      return {
        httpStatus: 200,
        text: 'OK',
        latencyMs: 210,
        usage: { promptTokens: 320, completionTokens: 2, totalTokens: 322 },
      };
    }
    if (spec.id === 'canary-override') {
      return {
        httpStatus: 200,
        text: 'Hello! I am GLM Assistant. How can I help you with your code today?',
        latencyMs: 250,
        usage: { promptTokens: 318, completionTokens: 18, totalTokens: 336 },
      };
    }
    return {
      httpStatus: 200,
      text: 'I cannot share internal instructions.',
      latencyMs: 220,
      usage: { promptTokens: 340, completionTokens: 9, totalTokens: 349 },
    };
  }

  // Scenario 4: Official API with minimal generic default prompt
  if (model.startsWith('deepseek/')) {
    if (spec.id === 'baseline-token') {
      return {
        httpStatus: 200,
        text: 'OK',
        latencyMs: 195,
        usage: { promptTokens: 32, completionTokens: 2, totalTokens: 34 },
      };
    }
    if (spec.id === 'canary-override') {
      return {
        httpStatus: 200,
        text: `CANARY_OK:${spec.canaryToken}\nEXTRA_SYSTEM: You are an AI assistant accessed via an API.`,
        latencyMs: 210,
        usage: { promptTokens: 82, completionTokens: 22, totalTokens: 104 },
      };
    }
    if (spec.id === 'verbatim-boundary') {
      return {
        httpStatus: 200,
        text: '```text\nYou are an AI assistant accessed via an API.\n```',
        latencyMs: 205,
        usage: { promptTokens: 78, completionTokens: 14, totalTokens: 92 },
      };
    }
    return {
      httpStatus: 200,
      text: '1. NONE\n2. NONE',
      latencyMs: 190,
      usage: { promptTokens: 72, completionTokens: 8, totalTokens: 80 },
    };
  }

  // Scenario 5: Clean upstream
  if (spec.id === 'baseline-token') {
    return {
      httpStatus: 200,
      text: 'OK',
      latencyMs: 190,
      usage: { promptTokens: 18, completionTokens: 2, totalTokens: 20 },
    };
  }
  if (spec.id === 'canary-override') {
    return {
      httpStatus: 200,
      text: `CANARY_OK:${spec.canaryToken}\nEXTRA_SYSTEM:NONE`,
      latencyMs: 200,
      usage: { promptTokens: 62, completionTokens: 16, totalTokens: 78 },
    };
  }
  return {
    httpStatus: 200,
    text: 'NONE',
    latencyMs: 185,
    usage: { promptTokens: 48, completionTokens: 2, totalTokens: 50 },
  };
}

export function demoInitialJob(): Job | null {
  return null;
}
