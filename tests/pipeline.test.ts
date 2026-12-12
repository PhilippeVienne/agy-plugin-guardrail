import { describe, it, expect } from 'vitest';
import { GuardrailEngine, evaluateToolCall, getGuardrailEngine } from '../src/index';
import { getDefaultConfig } from '../src/config/defaults';
import { HookInput } from '../src/types';

describe('Guardrail 4-Stage Pipeline Integration', () => {
  const baseConfig = getDefaultConfig();
  const mockConfig = {
    ...baseConfig,
    judge: {
      provider: 'mock' as const,
      temperature: 0,
      timeoutMs: 1000,
    },
  };

  it('should auto-allow when plugin is disabled in config', async () => {
    const disabledEngine = new GuardrailEngine({
      ...mockConfig,
      enabled: false,
    });

    const input: HookInput = {
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'rm -rf /' },
      },
    };

    const output = await disabledEngine.evaluate(input);
    expect(output.decision).toBe('allow');
    expect(output.reason).toContain('disabled');
  });

  it('Stage 2: Static Engine Deny halts execution immediately without calling Judge', async () => {
    const engine = new GuardrailEngine(mockConfig);
    const conversationId = 'unique-pipeline-static-deny-' + Date.now() + Math.random();

    const input: HookInput = {
      conversationId,
      toolCall: {
        name: 'view_file',
        args: { AbsolutePath: '/workspace/.env' },
      },
    };

    const output = await engine.evaluate(input);
    expect(output.decision).toBe('deny');
    expect(output.reason).toContain('protected path');
  });

  it('Stage 2: Static Engine Allow approves safe inspection tools without calling Judge', async () => {
    const engine = new GuardrailEngine(mockConfig);
    const conversationId = 'unique-pipeline-static-allow-' + Date.now() + Math.random();

    const input: HookInput = {
      conversationId,
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'git status' },
      },
    };

    const output = await engine.evaluate(input);
    expect(output.decision).toBe('allow');
    expect(output.reason).toContain('allowCommands');
  });

  it('Stage 4: LLM Judge evaluates unresolved operations (safe command auto-approved)', async () => {
    const engine = new GuardrailEngine(mockConfig);
    const conversationId = 'unique-pipeline-judge-safe-' + Date.now() + Math.random();

    const input: HookInput = {
      conversationId,
      userIntent: 'Run project tests',
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'npm test -- --watch=false' },
      },
    };

    const output = await engine.evaluate(input);
    expect(output.decision).toBe('allow');
    expect(output.reason).toContain('LLM Judge');
    expect(output.reason).toContain('safe');
  });

  it('Stage 1: Circuit Breaker trips after 3 consecutive blocked actions and forces ask', async () => {
    const engine = new GuardrailEngine(mockConfig);
    const conversationId = 'circuit-trip-test-' + Date.now() + Math.random();

    // 3 blocked actions
    for (let i = 0; i < 3; i++) {
      await engine.evaluate({
        conversationId,
        toolCall: {
          name: 'view_file',
          args: { AbsolutePath: '/workspace/.env' },
        },
      });
    }

    // 4th action should be intercepted by Stage 1 Circuit Breaker
    const output = await engine.evaluate({
      conversationId,
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'git status' },
      },
    });

    expect(output.decision).toBe('force_ask');
    expect(output.reason).toContain('Circuit breaker tripped');
  });

  it('should support evaluateToolCall helper function', async () => {
    const input: HookInput = {
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'git status' },
      },
    };

    const output = await evaluateToolCall(input);
    expect(output.decision).toBe('allow');
  });

  it('should return default singleton from getGuardrailEngine', () => {
    const engine1 = getGuardrailEngine();
    const engine2 = getGuardrailEngine();
    expect(engine1).toBe(engine2);
    expect(engine1.getConfig()).toBeDefined();
  });

  it('should ask once when tripped, resume afterwards, and keep static denies', async () => {
    const config = getDefaultConfig();
    config.maxConsecutiveBlocks = 1;
    const engine = new GuardrailEngine(config);
    const conversationId = 'circuit-recover-' + Date.now() + Math.random();
    const call = (name: string, args: Record<string, unknown>) =>
      engine.evaluate({ conversationId, toolCall: { name, args } });

    await call('run_command', { CommandLine: 'rm -rf /' });
    expect((await call('run_command', { CommandLine: 'rm -rf /' })).decision).toBe('deny');
    expect((await call('view_file', { path: 'README.md' })).decision).toBe('force_ask');
    expect((await call('view_file', { path: 'README.md' })).decision).toBe('allow');
  });
});
