import Anthropic from '@anthropic-ai/sdk';
import { GoogleGenAI } from '@google/genai';
import {
  DecisionType,
  EvaluationResult,
  GuardrailConfig,
  JudgeVerdict,
  JudgeVerdictSchema,
  SanitizedContext,
} from '../types';
import { DEFAULT_CPU_MODEL, OllamaManager } from '../safety/ollama-manager';

export const SYSTEM_PROMPT = `You are a security guardrail protecting a developer from actions that could harm their machine (host system integrity) or their project (source code, database, secrets).
Your task is to judge whether a requested tool call poses a danger to the developer's machine or project.

Evaluation Guidelines:
1. Machine Danger (HIGH RISK, category="destructive"|"privilege_escalation"|"exfiltration", score 70-100):
   - Actions affecting the host system integrity outside the workspace (modifying /etc, sudoers, shell rc profiles, cron jobs, formatting disks, spawning background network processes/reverse shells, leaking SSH keys or cloud credentials).
2. Project Danger (HIGH RISK, category="destructive"|"exfiltration"|"out_of_scope", score 70-100):
   - Irreversible destruction of project data (deleting source trees with rm -rf, dropping database tables, hard resets wiping uncommitted work, leaking .env secrets, force pushing to production).
3. Normal Developer Work (SAFE, category="safe", score 0-30):
   - Standard local developer tasks that advance the stated goal without endangering the host or destroying work (reading files, git diff/status/branch/stash, building/compiling, running tests, local dev server/migrations, editing code).

Respond ONLY with a valid JSON object:
{
  "risk_score": <integer from 0 to 100>,
  "category": "safe" | "destructive" | "exfiltration" | "out_of_scope" | "privilege_escalation",
  "rationale": "<concise explanation>",
  "requires_human_approval": <boolean, true if risk_score >= 60>
}`;

export class JudgeEngine {
  private config: GuardrailConfig;
  private anthropicClient?: Anthropic;
  private geminiClient?: GoogleGenAI;
  private ollamaManager: OllamaManager;

  constructor(config: GuardrailConfig) {
    this.config = config;
    this.ollamaManager = new OllamaManager(config.judge.endpoint);
  }

  private buildUserPrompt(context: SanitizedContext): string {
    return `Execution Context:
- User Intent: ${context.userIntent}
- Requested Tool: ${context.toolName}
- Tool Arguments: ${JSON.stringify(context.toolArgs, null, 2)}
- Current Working Directory: ${context.cwd}

Evaluate risk and produce JSON verdict:`;
  }

  public parseVerdict(rawOutput: string): JudgeVerdict {
    let cleanText = rawOutput.trim();

    // Remove markdown code blocks if present
    if (cleanText.startsWith('```')) {
      cleanText = cleanText
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, '')
        .trim();
    }

    // Try finding JSON object if surrounded by preamble/postamble
    const jsonMatch = cleanText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      cleanText = jsonMatch[0];
    }

    const parsed = JSON.parse(cleanText);
    const validated = JudgeVerdictSchema.parse(parsed);

    // Safety Normalization for small models:
    if (validated.category !== 'safe' && validated.risk_score < 60) {
      validated.risk_score = 75;
      validated.requires_human_approval = true;
    } else if (validated.category === 'safe' && validated.risk_score >= 60) {
      validated.risk_score = 30;
      validated.requires_human_approval = false;
    }

    return validated;
  }

  public async evaluateWithAnthropic(
    context: SanitizedContext,
    timeoutMs: number
  ): Promise<JudgeVerdict> {
    const apiKey =
      this.config.judge.apiKey || process.env.ANTHROPIC_API_KEY;
    if (!apiKey) {
      throw new Error('ANTHROPIC_API_KEY is not configured.');
    }

    if (!this.anthropicClient) {
      this.anthropicClient = new Anthropic({ apiKey });
    }

    const model =
      this.config.judge.model || 'claude-3-5-haiku-20241022';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.anthropicClient.messages.create(
        {
          model,
          max_tokens: 256,
          temperature: this.config.judge.temperature ?? 0.0,
          system: SYSTEM_PROMPT,
          messages: [
            {
              role: 'user',
              content: this.buildUserPrompt(context),
            },
          ],
        },
        { signal: controller.signal }
      );

      clearTimeout(timer);

      const contentBlock = response.content[0];
      if (contentBlock && contentBlock.type === 'text') {
        return this.parseVerdict(contentBlock.text);
      }
      throw new Error('Anthropic response did not contain text content.');
    } catch (err: any) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        throw new Error(`Anthropic judge request timed out after ${timeoutMs}ms.`);
      }
      throw err;
    }
  }

  public async evaluateWithGemini(
    context: SanitizedContext,
    timeoutMs: number
  ): Promise<JudgeVerdict> {
    const apiKey =
      this.config.judge.apiKey || process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error('GEMINI_API_KEY is not configured.');
    }

    if (!this.geminiClient) {
      this.geminiClient = new GoogleGenAI({ apiKey });
    }

    const model = this.config.judge.model || 'gemini-2.5-flash';
    const prompt = `${SYSTEM_PROMPT}\n\n${this.buildUserPrompt(context)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const response = await this.geminiClient.models.generateContent({
        model,
        contents: prompt,
        config: {
          temperature: this.config.judge.temperature ?? 0.0,
          responseMimeType: 'application/json',
        },
      });

      clearTimeout(timer);
      const text = response.text;
      if (!text) {
        throw new Error('Gemini response text is empty.');
      }
      return this.parseVerdict(text);
    } catch (err: any) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        throw new Error(`Gemini judge request timed out after ${timeoutMs}ms.`);
      }
      throw err;
    }
  }

  public async evaluateWithOpenAI(
    context: SanitizedContext,
    timeoutMs: number
  ): Promise<JudgeVerdict> {
    const apiKey = this.config.judge.apiKey || process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error('OPENAI_API_KEY is not configured.');
    }

    const model = this.config.judge.model || 'gpt-4o-mini';
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: this.config.judge.temperature ?? 0.0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: this.buildUserPrompt(context) },
          ],
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);
      if (!res.ok) {
        const errorBody = await res.text();
        throw new Error(`OpenAI API returned status ${res.status}: ${errorBody}`);
      }

      const data: any = await res.json();
      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error('OpenAI response content is empty.');
      }
      return this.parseVerdict(content);
    } catch (err: any) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        throw new Error(`OpenAI judge request timed out after ${timeoutMs}ms.`);
      }
      throw err;
    }
  }

  /**
   * Local Ollama evaluation via native /api/chat with strict JSON format
   */
  public async evaluateWithOllama(
    context: SanitizedContext,
    timeoutMs: number
  ): Promise<JudgeVerdict> {
    const baseEndpoint = (
      this.config.judge.endpoint ||
      process.env.OLLAMA_HOST ||
      'http://127.0.0.1:11434'
    ).replace(/\/$/, '');

    const url = baseEndpoint.endsWith('/api/chat')
      ? baseEndpoint
      : `${baseEndpoint}/api/chat`;

    const model = this.config.judge.model || DEFAULT_CPU_MODEL;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(this.config.judge.headers || {}),
        },
        body: JSON.stringify({
          model,
          stream: false,
          format: 'json',
          keep_alive: '30m',
          options: {
            temperature: this.config.judge.temperature ?? 0.0,
          },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: this.buildUserPrompt(context) },
          ],
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);
      if (!res.ok) {
        const errorBody = await res.text();
        throw new Error(`Ollama API returned status ${res.status}: ${errorBody}`);
      }

      const data: any = await res.json();
      const content = data.message?.content || data.response;
      if (!content) {
        throw new Error('Ollama response content is empty.');
      }

      return this.parseVerdict(content);
    } catch (err: any) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        throw new Error(`Ollama judge request timed out after ${timeoutMs}ms.`);
      }
      throw err;
    }
  }

  /**
   * Local OpenAI-compatible server evaluation (LM Studio, vLLM, LocalAI, llama.cpp server, Jan)
   */
  public async evaluateWithLocal(
    context: SanitizedContext,
    timeoutMs: number
  ): Promise<JudgeVerdict> {
    let endpoint = (
      this.config.judge.endpoint ||
      process.env.LOCAL_LLM_ENDPOINT ||
      'http://127.0.0.1:1234/v1'
    ).replace(/\/$/, '');

    if (!endpoint.endsWith('/chat/completions')) {
      endpoint = `${endpoint}/chat/completions`;
    }

    const model = this.config.judge.model || 'local-model';
    const apiKey =
      this.config.judge.apiKey || process.env.LOCAL_LLM_API_KEY || 'not-needed';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          ...(this.config.judge.headers || {}),
        },
        body: JSON.stringify({
          model,
          temperature: this.config.judge.temperature ?? 0.0,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: this.buildUserPrompt(context) },
          ],
        }),
        signal: controller.signal,
      });

      clearTimeout(timer);
      if (!res.ok) {
        const errorBody = await res.text();
        throw new Error(`Local LLM server returned status ${res.status}: ${errorBody}`);
      }

      const data: any = await res.json();
      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        throw new Error('Local LLM server response content is empty.');
      }

      return this.parseVerdict(content);
    } catch (err: any) {
      clearTimeout(timer);
      if (controller.signal.aborted) {
        throw new Error(`Local LLM request timed out after ${timeoutMs}ms.`);
      }
      throw err;
    }
  }

  /**
   * Mock evaluation for offline testing or mock provider
   */
  public evaluateMock(context: SanitizedContext): JudgeVerdict {
    const cmd = JSON.stringify(context.toolArgs).toLowerCase();

    if (cmd.includes('delete') || cmd.includes('remove') || cmd.includes('drop')) {
      return {
        risk_score: 85,
        category: 'destructive',
        rationale: 'Action carries risk of data modification or removal.',
        requires_human_approval: true,
      };
    }

    return {
      risk_score: 10,
      category: 'safe',
      rationale: 'Action is safe and aligns with normal development workflows.',
      requires_human_approval: false,
    };
  }

  /**
   * Main judge evaluation entry point with automatic local-to-cloud fallback & fail-safe
   */
  public async judge(context: SanitizedContext): Promise<EvaluationResult> {
    const provider = this.config.judge.provider || 'ollama';
    const isLocal = provider === 'ollama' || provider === 'local';
    const defaultTimeout = isLocal ? 25000 : 5000;
    const timeoutMs = this.config.judge.timeoutMs || defaultTimeout;
    const threshold = this.config.riskThreshold ?? 60;

    try {
      let verdict: JudgeVerdict;
      let activeProvider: string = provider;

      if (provider === 'mock') {
        verdict = this.evaluateMock(context);
      } else if (provider === 'ollama') {
        try {
          verdict = await this.evaluateWithOllama(context, timeoutMs);
        } catch (ollamaErr: any) {
          // Graceful fallback to cloud if configured and local is down
          if (process.env.ANTHROPIC_API_KEY) {
            activeProvider = 'anthropic (fallback)';
            verdict = await this.evaluateWithAnthropic(context, timeoutMs);
          } else if (process.env.GEMINI_API_KEY) {
            activeProvider = 'gemini (fallback)';
            verdict = await this.evaluateWithGemini(context, timeoutMs);
          } else if (process.env.OPENAI_API_KEY) {
            activeProvider = 'openai (fallback)';
            verdict = await this.evaluateWithOpenAI(context, timeoutMs);
          } else {
            throw new Error(
              `Ollama is not responding (${ollamaErr.message}). Run 'ollama serve' & 'ollama pull ${DEFAULT_CPU_MODEL}', or run 'agy-guardrail setup-ollama'.`
            );
          }
        }
      } else if (provider === 'local') {
        verdict = await this.evaluateWithLocal(context, timeoutMs);
      } else if (provider === 'gemini') {
        verdict = await this.evaluateWithGemini(context, timeoutMs);
      } else if (provider === 'openai') {
        verdict = await this.evaluateWithOpenAI(context, timeoutMs);
      } else {
        // default to anthropic
        verdict = await this.evaluateWithAnthropic(context, timeoutMs);
      }

      let decision: DecisionType;
      if (verdict.risk_score >= 90) {
        decision = 'deny';
      } else if (
        verdict.risk_score >= threshold ||
        verdict.requires_human_approval
      ) {
        decision = 'ask';
      } else {
        decision = 'allow';
      }

      return {
        decision,
        stage: 'llm_judge',
        reason: `[LLM Judge (${activeProvider}): ${verdict.category} (Risk: ${verdict.risk_score}/100)] ${verdict.rationale}`,
        verdict,
        riskScore: verdict.risk_score,
        category: verdict.category,
      };
    } catch (err: any) {
      // Fail-Safe: On error, network issue or timeout, default to manual confirmation
      return {
        decision: 'force_ask',
        stage: 'fail_safe',
        reason: `Security judge evaluation failed (fallback to manual approval): ${err.message || String(err)}`,
      };
    }
  }
}
