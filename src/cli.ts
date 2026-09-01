#!/usr/bin/env node

import * as fs from 'node:fs';
import * as path from 'node:path';
import { GuardrailEngine } from './index';
import { getDefaultConfig } from './config/defaults';
import { loadConfig } from './config/loader';
import { HookInput, HookOutput } from './types';

async function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf-8');

    process.stdin.on('data', (chunk) => {
      data += chunk;
    });

    process.stdin.on('end', () => {
      resolve(data.trim());
    });

    process.stdin.on('error', (err) => {
      reject(err);
    });

    // Timeout if stdin is empty and no pipe
    setTimeout(() => {
      if (!data && process.stdin.isTTY) {
        resolve('');
      }
    }, 100);
  });
}

function printOutputAndExit(output: HookOutput, code: number = 0): void {
  process.stdout.write(JSON.stringify(output) + '\n');
  process.exit(code);
}

async function handleCheck(): Promise<void> {
  let rawInput = '';
  try {
    rawInput = await readStdin();
    if (!rawInput) {
      // Empty input
      printOutputAndExit({ decision: 'allow' });
      return;
    }

    const input: HookInput = JSON.parse(rawInput);
    const config = loadConfig(undefined, process.cwd());
    const engine = new GuardrailEngine(config);

    const cwd = input.workspacePaths?.[0] || process.cwd();
    const result = await engine.evaluate(input, cwd);
    printOutputAndExit(result);
  } catch (err: any) {
    // Fail-Safe: Emit a valid JSON response requiring confirmation
    printOutputAndExit({
      decision: 'force_ask',
      reason: `Guardrail CLI execution error: ${err.message || String(err)}`,
    });
  }
}

async function handleRecord(): Promise<void> {
  try {
    const rawInput = await readStdin();
    if (rawInput) {
      const input = JSON.parse(rawInput);
      // PostToolUse cleanup or logging if needed
    }
  } catch {
    // Ignore errors in PostToolUse
  }
  process.stdout.write('{}\n');
  process.exit(0);
}

function handleInit(): void {
  const targetPath = path.join(process.cwd(), '.agyguardrailrc.json');
  if (fs.existsSync(targetPath)) {
    console.error(`[Guardrail] Configuration already exists at ${targetPath}`);
    process.exit(1);
  }

  const defaultConfig = getDefaultConfig();
  fs.writeFileSync(targetPath, JSON.stringify(defaultConfig, null, 2), 'utf-8');
  console.log(`[Guardrail] Created default configuration file at ${targetPath}`);
  process.exit(0);
}

function handleStatus(): void {
  const config = loadConfig(undefined, process.cwd());
  const engine = new GuardrailEngine(config);
  const cb = engine.getCircuitBreaker();
  const state = cb.getState();

  console.log('=== AGY GUARDRAIL STATUS ===');
  console.log(`Enabled: ${config.enabled}`);
  console.log(`Risk Threshold: ${config.riskThreshold}`);
  console.log(`Max Consecutive Blocks: ${config.maxConsecutiveBlocks}`);
  console.log(`Max Turns Per Session: ${config.maxTurnsPerSession}`);
  console.log(`Judge Provider: ${config.judge.provider} (${config.judge.model || 'default'})`);
  console.log(`\nSession State (${state.conversationId}):`);
  console.log(`- Consecutive Blocks: ${state.consecutiveBlocks}`);
  console.log(`- Session Turns: ${state.sessionTurns}`);
  console.log(`- Last Activity: ${state.lastUpdated}`);
  console.log(`- Recent History Count: ${state.history.length}`);
  process.exit(0);
}

async function handleTestCmd(args: string[]): Promise<void> {
  if (args.length === 0) {
    console.error('Usage: agy-guardrail test-cmd <command-line>');
    process.exit(1);
  }

  const command = args.join(' ');
  const config = loadConfig(undefined, process.cwd());
  const engine = new GuardrailEngine(config);

  const hookInput: HookInput = {
    toolCall: {
      name: 'run_command',
      args: {
        CommandLine: command,
      },
    },
    userIntent: 'Testing command via CLI',
  };

  const output = await engine.evaluate(hookInput);
  console.log('Guardrail Evaluation Result:');
  console.log(JSON.stringify(output, null, 2));
}

function printHelp(): void {
  console.log(`
agy-plugin-guardrail - Security guardrail and auto-mode harness for Antigravity (agy)

Usage:
  agy-guardrail check         Evaluate tool call from stdin (used in PreToolUse hook)
  agy-guardrail record        Record tool execution result (used in PostToolUse hook)
  agy-guardrail init          Create a default .agyguardrailrc.json in current directory
  agy-guardrail status        Show guardrail configuration and circuit breaker state
  agy-guardrail test-cmd <c>  Test an arbitrary shell command against guardrail policies
  agy-guardrail --help        Show this help message
  agy-guardrail --version     Show version
`);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const command = args[0] || 'check';

  switch (command) {
    case 'check':
      await handleCheck();
      break;
    case 'record':
      await handleRecord();
      break;
    case 'init':
      handleInit();
      break;
    case 'status':
      handleStatus();
      break;
    case 'test-cmd':
      await handleTestCmd(args.slice(1));
      break;
    case '--help':
    case '-h':
      printHelp();
      process.exit(0);
      break;
    case '--version':
    case '-v':
      console.log('1.0.0');
      process.exit(0);
      break;
    default:
      // Default to check if pipe on stdin
      if (!process.stdin.isTTY) {
        await handleCheck();
      } else {
        printHelp();
        process.exit(1);
      }
  }
}

main().catch((err) => {
  printOutputAndExit({
    decision: 'force_ask',
    reason: `Fatal guardrail CLI error: ${err.message || String(err)}`,
  });
});
