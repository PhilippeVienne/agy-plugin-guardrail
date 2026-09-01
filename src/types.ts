import { z } from 'zod';

export type DecisionType = 'allow' | 'deny' | 'ask' | 'force_ask';

export type RiskCategory =
  | 'safe'
  | 'destructive'
  | 'exfiltration'
  | 'out_of_scope'
  | 'privilege_escalation';

export const JudgeVerdictSchema = z.object({
  risk_score: z.number().min(0).max(100),
  category: z.enum([
    'safe',
    'destructive',
    'exfiltration',
    'out_of_scope',
    'privilege_escalation',
  ]),
  rationale: z.string(),
  requires_human_approval: z.boolean(),
});

export type JudgeVerdict = z.infer<typeof JudgeVerdictSchema>;

export type JudgeProvider =
  | 'anthropic'
  | 'gemini'
  | 'openai'
  | 'ollama'
  | 'local'
  | 'mock';

export const JudgeConfigSchema = z.object({
  provider: z
    .enum(['anthropic', 'gemini', 'openai', 'ollama', 'local', 'mock'])
    .default('anthropic'),
  model: z.string().optional(),
  apiKey: z.string().optional(),
  endpoint: z.string().optional(),
  headers: z.record(z.string()).optional(),
  temperature: z.number().min(0).max(1).default(0.0),
  timeoutMs: z.number().positive().default(3000),
});

export type JudgeConfig = z.infer<typeof JudgeConfigSchema>;

export const RulesConfigSchema = z.object({
  denyPaths: z.array(z.string()).default([]),
  denyCommands: z.array(z.string()).default([]),
  allowCommands: z.array(z.string()).default([]),
  denyTools: z.array(z.string()).default([]),
  allowTools: z.array(z.string()).default([]),
});

export type RulesConfig = z.infer<typeof RulesConfigSchema>;

export const GuardrailConfigSchema = z.object({
  $schema: z.string().optional(),
  enabled: z.boolean().default(true),
  riskThreshold: z.number().min(0).max(100).default(60),
  maxConsecutiveBlocks: z.number().int().positive().default(3),
  maxTurnsPerSession: z.number().int().positive().default(30),
  judge: JudgeConfigSchema.default({
    provider: 'anthropic',
    temperature: 0.0,
    timeoutMs: 3000,
  }),
  rules: RulesConfigSchema.default({
    denyPaths: [],
    denyCommands: [],
    allowCommands: [],
    denyTools: [],
    allowTools: [],
  }),
});

export type GuardrailConfig = z.infer<typeof GuardrailConfigSchema>;

export interface ToolCall {
  name: string;
  args?: Record<string, any>;
}

export interface HookInput {
  toolCall?: ToolCall;
  stepIdx?: number;
  conversationId?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  userIntent?: string;
}

export interface HookOutput {
  decision: DecisionType;
  reason?: string;
  permissionOverrides?: string[];
  overwrite?: Record<string, any>;
}

export type EvaluationStage =
  | 'circuit_breaker'
  | 'static_engine'
  | 'llm_judge'
  | 'fail_safe';

export interface EvaluationResult {
  decision: DecisionType;
  stage: EvaluationStage;
  reason: string;
  verdict?: JudgeVerdict;
  riskScore?: number;
  category?: RiskCategory;
}

export interface SanitizedContext {
  userIntent: string;
  toolName: string;
  toolArgs: Record<string, any>;
  cwd: string;
}

export interface HistoryEntry {
  timestamp: string;
  toolName: string;
  decision: DecisionType;
  stage: EvaluationStage;
  reason: string;
}

export interface CircuitBreakerState {
  conversationId: string;
  consecutiveBlocks: number;
  sessionTurns: number;
  lastUpdated: string;
  history: HistoryEntry[];
}
