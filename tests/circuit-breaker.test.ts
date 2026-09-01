import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { CircuitBreaker } from '../src/safety/circuit-breaker';
import { getDefaultConfig } from '../src/config/defaults';

describe('CircuitBreaker', () => {
  const testDir = path.join(os.tmpdir(), 'agy-cb-test-' + Date.now());
  let circuitBreaker: CircuitBreaker;
  const config = getDefaultConfig();

  beforeEach(() => {
    circuitBreaker = new CircuitBreaker(config, testDir);
  });

  afterEach(() => {
    try {
      if (fs.existsSync(testDir)) {
        fs.rmSync(testDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore
    }
  });

  it('should initialize with untripped state', () => {
    const check = circuitBreaker.check('session-1');
    expect(check.tripped).toBe(false);
    expect(check.consecutiveBlocks).toBe(0);
    expect(check.sessionTurns).toBe(0);
  });

  it('should track and reset consecutive blocks on allow', () => {
    circuitBreaker.recordDecision(
      'session-1',
      { decision: 'deny', stage: 'static_engine', reason: 'Blocked' },
      'run_command'
    );
    expect(circuitBreaker.check('session-1').consecutiveBlocks).toBe(1);

    circuitBreaker.recordDecision(
      'session-1',
      { decision: 'ask', stage: 'llm_judge', reason: 'Requires approval' },
      'write_to_file'
    );
    expect(circuitBreaker.check('session-1').consecutiveBlocks).toBe(2);

    // Allow should reset consecutive blocks
    circuitBreaker.recordDecision(
      'session-1',
      { decision: 'allow', stage: 'static_engine', reason: 'Allowed' },
      'view_file'
    );
    expect(circuitBreaker.check('session-1').consecutiveBlocks).toBe(0);
    expect(circuitBreaker.check('session-1').sessionTurns).toBe(3);
  });

  it('should trip when consecutiveBlocks >= maxConsecutiveBlocks (default: 3)', () => {
    circuitBreaker.recordDecision(
      'session-trip',
      { decision: 'deny', stage: 'static_engine', reason: 'Block 1' },
      'run_command'
    );
    circuitBreaker.recordDecision(
      'session-trip',
      { decision: 'deny', stage: 'static_engine', reason: 'Block 2' },
      'run_command'
    );
    circuitBreaker.recordDecision(
      'session-trip',
      { decision: 'ask', stage: 'llm_judge', reason: 'Block 3' },
      'run_command'
    );

    const check = circuitBreaker.check('session-trip');
    expect(check.tripped).toBe(true);
    expect(check.decision).toBe('force_ask');
    expect(check.reason).toContain('Circuit breaker tripped');
    expect(check.reason).toContain('3 consecutive blocked actions');
  });

  it('should trip when sessionTurns >= maxTurnsPerSession (default: 30)', () => {
    for (let i = 0; i < 30; i++) {
      circuitBreaker.recordDecision(
        'session-long',
        { decision: 'allow', stage: 'static_engine', reason: 'Safe turn' },
        'view_file'
      );
    }

    const check = circuitBreaker.check('session-long');
    expect(check.tripped).toBe(true);
    expect(check.decision).toBe('force_ask');
    expect(check.reason).toContain('maximum session limit reached');
  });

  it('should persist state across instances', () => {
    circuitBreaker.recordDecision(
      'session-persist',
      { decision: 'deny', stage: 'static_engine', reason: 'Blocked' },
      'run_command'
    );

    // Create a new instance pointing to same storage
    const newBreaker = new CircuitBreaker(config, testDir);
    const state = newBreaker.getState('session-persist');
    expect(state.consecutiveBlocks).toBe(1);
    expect(state.sessionTurns).toBe(1);
    expect(state.history.length).toBe(1);
  });

  it('should reset consecutive blocks when reset() is called', () => {
    circuitBreaker.recordDecision(
      'session-reset',
      { decision: 'deny', stage: 'static_engine', reason: 'Blocked' },
      'run_command'
    );
    circuitBreaker.recordDecision(
      'session-reset',
      { decision: 'deny', stage: 'static_engine', reason: 'Blocked' },
      'run_command'
    );
    expect(circuitBreaker.check('session-reset').consecutiveBlocks).toBe(2);

    circuitBreaker.reset('session-reset');
    expect(circuitBreaker.check('session-reset').consecutiveBlocks).toBe(0);
    expect(circuitBreaker.check('session-reset').tripped).toBe(false);
  });
});
