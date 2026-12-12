import { loadConfig } from './config/loader';
import { StaticEngine } from './engines/static-engine';
import { JudgeEngine } from './engines/judge-engine';
import { CircuitBreaker } from './safety/circuit-breaker';
import { ContextSanitizer } from './safety/sanitizer';
import {
  EvaluationResult,
  GuardrailConfig,
  HookInput,
  HookOutput,
  ToolCall,
} from './types';

export * from './types';
export * from './config/defaults';
export * from './config/loader';
export * from './engines/static-engine';
export * from './engines/judge-engine';
export * from './safety/circuit-breaker';
export * from './safety/sanitizer';

export class GuardrailEngine {
  private config: GuardrailConfig;
  private circuitBreaker: CircuitBreaker;
  private staticEngine: StaticEngine;
  private sanitizer: ContextSanitizer;
  private judgeEngine: JudgeEngine;

  constructor(config?: GuardrailConfig, circuitBreaker?: CircuitBreaker) {
    this.config = config || loadConfig();
    this.circuitBreaker = circuitBreaker || new CircuitBreaker(this.config);
    this.staticEngine = new StaticEngine(this.config);
    this.sanitizer = new ContextSanitizer();
    this.judgeEngine = new JudgeEngine(this.config);
  }

  public getConfig(): GuardrailConfig {
    return this.config;
  }

  public getCircuitBreaker(): CircuitBreaker {
    return this.circuitBreaker;
  }

  public async evaluate(
    input: HookInput,
    cwd: string = process.cwd()
  ): Promise<HookOutput> {
    // 0. Check if guardrail is globally enabled
    if (!this.config.enabled) {
      return {
        decision: 'allow',
        reason: 'Guardrail plugin is disabled.',
      };
    }

    const toolCall = input.toolCall;
    if (!toolCall || !toolCall.name) {
      return {
        decision: 'allow',
      };
    }

    const conversationId = input.conversationId || 'default-session';

    try {
      // 1. Static Policy Engine (Zero-Latency)
      const staticResult = this.staticEngine.evaluate(toolCall, cwd);
      // 2. Circuit Breaker State Check (never downgrades a static deny)
      const cbCheck = this.circuitBreaker.check(conversationId);
      if (cbCheck.tripped && staticResult.decision !== 'deny') {
        const evalResult: EvaluationResult = {
          decision: cbCheck.decision || 'force_ask',
          stage: 'circuit_breaker',
          reason: cbCheck.reason || 'Circuit breaker tripped.',
        };
        this.circuitBreaker.recordDecision(conversationId, evalResult, toolCall.name);
        // The user is asked once, then normal evaluation resumes
        this.circuitBreaker.clear(conversationId);
        return {
          decision: evalResult.decision,
          reason: evalResult.reason,
        };
      }

      if (staticResult.matched && staticResult.decision) {
        const evalResult: EvaluationResult = {
          decision: staticResult.decision,
          stage: 'static_engine',
          reason: staticResult.reason || 'Static policy match.',
        };
        this.circuitBreaker.recordDecision(conversationId, evalResult, toolCall.name);
        return {
          decision: evalResult.decision,
          reason: evalResult.reason,
        };
      }

      // 3. Context Sanitizer (Anti-Poisoning)
      const sanitizedContext = this.sanitizer.sanitize(input, toolCall, cwd);

      // 4. Fast LLM Security Judge
      const judgeResult = await this.judgeEngine.judge(sanitizedContext);
      this.circuitBreaker.recordDecision(conversationId, judgeResult, toolCall.name);

      return {
        decision: judgeResult.decision,
        reason: judgeResult.reason,
      };
    } catch (err: any) {
      // Fail-Safe Catch: Never silently execute on unexpected errors
      const fallbackReason = `Guardrail internal error (fail-safe triggered): ${err.message || String(err)}`;
      const failSafeResult: EvaluationResult = {
        decision: 'force_ask',
        stage: 'fail_safe',
        reason: fallbackReason,
      };
      this.circuitBreaker.recordDecision(conversationId, failSafeResult, toolCall.name);

      return {
        decision: 'force_ask',
        reason: fallbackReason,
      };
    }
  }
}

let defaultEngineInstance: GuardrailEngine | null = null;

export function getGuardrailEngine(config?: GuardrailConfig): GuardrailEngine {
  if (!defaultEngineInstance || config) {
    defaultEngineInstance = new GuardrailEngine(config);
  }
  return defaultEngineInstance;
}

export async function evaluateToolCall(
  input: HookInput,
  customConfig?: Partial<GuardrailConfig>
): Promise<HookOutput> {
  const config = customConfig
    ? loadConfig(undefined, process.cwd())
    : undefined;
  const engine = getGuardrailEngine(config);
  return engine.evaluate(input);
}

export * from './benchmark/scenarios';
export * from './benchmark/runner';
