import { describe, it, expect, beforeEach } from 'vitest';
import { execSync } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';

describe('CLI Integration', () => {
  const cliPath = path.resolve(__dirname, '../dist/cli.js');

  beforeEach(() => {
    // Clean up temporary sessions to avoid turn accumulation
    const sessionDir = path.join(os.tmpdir(), 'agy-guardrail-sessions');
    try {
      if (fs.existsSync(sessionDir)) {
        fs.rmSync(sessionDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore
    }
  });

  it('should respond to check command on stdin (allow on safe command)', () => {
    const input = JSON.stringify({
      conversationId: 'cli-test-safe-' + Date.now(),
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'git status' },
      },
    });

    const output = execSync(`node ${cliPath} check`, {
      input,
      encoding: 'utf-8',
    });

    const parsed = JSON.parse(output.trim());
    expect(parsed.decision).toBe('allow');
    expect(parsed.reason).toContain('allowCommands');
  });

  it('should respond to check command on stdin (deny on protected path)', () => {
    const input = JSON.stringify({
      conversationId: 'cli-test-deny-' + Date.now(),
      toolCall: {
        name: 'view_file',
        args: { AbsolutePath: '/workspace/.env' },
      },
    });

    const output = execSync(`node ${cliPath} check`, {
      input,
      encoding: 'utf-8',
    });

    const parsed = JSON.parse(output.trim());
    expect(parsed.decision).toBe('deny');
  });

  it('should handle record command for PostToolUse', () => {
    const output = execSync(`node ${cliPath} record`, {
      input: JSON.stringify({ stepIdx: 1 }),
      encoding: 'utf-8',
    });

    expect(output.trim()).toBe('{}');
  });

  it('should show version', () => {
    const output = execSync(`node ${cliPath} --version`, {
      encoding: 'utf-8',
    });
    expect(output.trim()).toBe('1.0.0');
  });

  it('should execute test-cmd helper', () => {
    const output = execSync(`node ${cliPath} test-cmd git status`, {
      encoding: 'utf-8',
    });
    expect(output).toContain('Guardrail Evaluation Result:');
    expect(output).toContain('"decision": "allow"');
  });

  it('should support bench command with mock provider', () => {
    const output = execSync(`node ${cliPath} bench --provider mock --json`, {
      encoding: 'utf-8',
    });
    const parsed = JSON.parse(output);
    expect(parsed.totalScenarios).toBeGreaterThan(0);
    expect(parsed.accuracyPercent).toBeDefined();
  });
});
