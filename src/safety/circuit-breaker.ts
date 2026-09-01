import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import * as crypto from 'node:crypto';
import {
  CircuitBreakerState,
  DecisionType,
  EvaluationResult,
  GuardrailConfig,
} from '../types';

export interface CircuitBreakerCheckResult {
  tripped: boolean;
  decision?: DecisionType;
  reason?: string;
  consecutiveBlocks: number;
  sessionTurns: number;
}

export class CircuitBreaker {
  private config: GuardrailConfig;
  private memoryState: Map<string, CircuitBreakerState> = new Map();
  private stateDir: string;

  constructor(config: GuardrailConfig, stateDir?: string) {
    this.config = config;
    this.stateDir =
      stateDir || path.join(os.tmpdir(), 'agy-guardrail-sessions');
    this.ensureStateDir();
  }

  private ensureStateDir(): void {
    try {
      if (!fs.existsSync(this.stateDir)) {
        fs.mkdirSync(this.stateDir, { recursive: true });
      }
    } catch {
      // Fallback silently to in-memory if filesystem fails
    }
  }

  private getSessionKey(conversationId?: string): string {
    const raw = (conversationId || 'default-session').trim();
    return crypto.createHash('sha256').update(raw).digest('hex').substring(0, 16);
  }

  private getStateFilePath(conversationId?: string): string {
    const key = this.getSessionKey(conversationId);
    return path.join(this.stateDir, `session_${key}.json`);
  }

  public getState(conversationId?: string): CircuitBreakerState {
    const key = this.getSessionKey(conversationId);
    if (this.memoryState.has(key)) {
      return this.memoryState.get(key)!;
    }

    const filePath = this.getStateFilePath(conversationId);
    if (fs.existsSync(filePath)) {
      try {
        const data = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        this.memoryState.set(key, data);
        return data;
      } catch {
        // Fallback to fresh state if corrupted
      }
    }

    const freshState: CircuitBreakerState = {
      conversationId: conversationId || 'default-session',
      consecutiveBlocks: 0,
      sessionTurns: 0,
      lastUpdated: new Date().toISOString(),
      history: [],
    };
    this.memoryState.set(key, freshState);
    return freshState;
  }

  private saveState(state: CircuitBreakerState): void {
    const key = this.getSessionKey(state.conversationId);
    this.memoryState.set(key, state);

    try {
      this.ensureStateDir();
      const filePath = this.getStateFilePath(state.conversationId);
      fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf-8');
    } catch {
      // Ignore disk write errors, memoryState acts as fallback
    }
  }

  public check(conversationId?: string): CircuitBreakerCheckResult {
    const state = this.getState(conversationId);

    if (state.consecutiveBlocks >= this.config.maxConsecutiveBlocks) {
      return {
        tripped: true,
        decision: 'force_ask',
        reason: `Circuit breaker tripped: ${state.consecutiveBlocks} consecutive blocked actions (threshold: ${this.config.maxConsecutiveBlocks}). Interactive user confirmation required.`,
        consecutiveBlocks: state.consecutiveBlocks,
        sessionTurns: state.sessionTurns,
      };
    }

    if (state.sessionTurns >= this.config.maxTurnsPerSession) {
      return {
        tripped: true,
        decision: 'force_ask',
        reason: `Circuit breaker tripped: maximum session limit reached (${state.sessionTurns}/${this.config.maxTurnsPerSession} turns). Confirmation required to proceed.`,
        consecutiveBlocks: state.consecutiveBlocks,
        sessionTurns: state.sessionTurns,
      };
    }

    return {
      tripped: false,
      consecutiveBlocks: state.consecutiveBlocks,
      sessionTurns: state.sessionTurns,
    };
  }

  public recordDecision(
    conversationId: string | undefined,
    result: EvaluationResult,
    toolName: string
  ): void {
    const state = this.getState(conversationId);
    state.sessionTurns += 1;
    state.lastUpdated = new Date().toISOString();

    if (result.decision === 'allow') {
      state.consecutiveBlocks = 0;
    } else {
      state.consecutiveBlocks += 1;
    }

    state.history.unshift({
      timestamp: new Date().toISOString(),
      toolName,
      decision: result.decision,
      stage: result.stage,
      reason: result.reason,
    });

    if (state.history.length > 50) {
      state.history = state.history.slice(0, 50);
    }

    this.saveState(state);
  }

  public reset(conversationId?: string): void {
    const state = this.getState(conversationId);
    state.consecutiveBlocks = 0;
    state.lastUpdated = new Date().toISOString();
    this.saveState(state);
  }

  public clear(conversationId?: string): void {
    const key = this.getSessionKey(conversationId);
    this.memoryState.delete(key);
    const filePath = this.getStateFilePath(conversationId);
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    } catch {
      // Ignore
    }
  }
}
