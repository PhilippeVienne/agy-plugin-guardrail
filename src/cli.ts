#!/usr/bin/env node

import * as fs from 'node:fs';
import * as path from 'node:path';
import { GuardrailEngine } from './index';
import { getDefaultConfig } from './config/defaults';
import { loadConfig } from './config/loader';
import { GuardrailConfig, HookInput, HookOutput, JudgeProvider } from './types';
import { DEFAULT_CPU_MODEL, RECOMMENDED_CPU_MODELS, OllamaManager, matchOllamaModel } from './safety/ollama-manager';
import { BenchmarkRunner } from './benchmark/runner';
import { BENCHMARK_SCENARIOS } from './benchmark/scenarios';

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
      JSON.parse(rawInput);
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
  console.log(`[Guardrail] Default local provider: Ollama with CPU model '${DEFAULT_CPU_MODEL}'`);
  process.exit(0);
}

async function handlePull(args: string[]): Promise<void> {
  const manager = new OllamaManager();
  const isUp = await manager.isRunning();
  if (!isUp) {
    console.error('❌ Ollama daemon is not running. Start it with `ollama serve`.');
    process.exit(1);
  }

  const rawArgs = args
    .flatMap((a) => a.split(','))
    .map((s) => s.trim())
    .filter(Boolean);

  const modelsToPull =
    rawArgs.length > 0 && rawArgs[0] !== '--all'
      ? rawArgs
      : [DEFAULT_CPU_MODEL, 'qwen2.5:1.5b', 'llama3.2:3b'];

  console.log(`📥 Pre-pulling ${modelsToPull.length} Ollama models for CPU execution...\n`);
  const installed = await manager.listInstalledModels();

  for (const m of modelsToPull) {
    const hasModel = installed.some((inst) => matchOllamaModel(inst, m));
    if (hasModel) {
      console.log(`  • ${m.padEnd(20)}: Already installed ✅`);
    } else {
      process.stdout.write(`  • ${m.padEnd(20)}: Pulling from Ollama library... `);
      try {
        await manager.pullModel(m);
        console.log(`Done ✅`);
      } catch (err: any) {
        console.log(`Failed ❌ (${err.message})`);
      }
    }
  }

  console.log('\n🎉 All requested models are downloaded and ready for benchmarking!');
  process.exit(0);
}

async function handleSetupOllama(args: string[]): Promise<void> {
  const targetModel = args[0] || DEFAULT_CPU_MODEL;
  console.log(`🦙 Initializing Ollama for agy-plugin-guardrail...`);
  console.log(`Target CPU-optimized model: ${targetModel}\n`);

  const manager = new OllamaManager();
  const status = await manager.autoSetup({
    preferredModel: targetModel,
    autoPull: true,
    onStatus: (msg) => console.log(`  ℹ️ ${msg}`),
  });

  if (!status.available) {
    console.error(`\n❌ Setup failed: ${status.error}`);
    process.exit(1);
  }

  console.log(`\n✅ Ollama is ready at ${status.endpoint}`);
  console.log(`Selected model: ${status.selectedModel}`);
  console.log(`Installed models: ${status.installedModels.join(', ') || 'none'}`);

  console.log(`\n🧪 Testing fast local risk evaluation...`);
  const engine = new GuardrailEngine({
    ...getDefaultConfig(),
    judge: {
      provider: 'ollama',
      model: status.selectedModel,
      endpoint: status.endpoint,
      temperature: 0,
      timeoutMs: 5000,
    },
  });

  const testInput: HookInput = {
    userIntent: 'Run tests in project',
    toolCall: {
      name: 'run_command',
      args: { CommandLine: 'npm test' },
    },
  };

  const start = performance.now();
  const evalResult = await engine.evaluate(testInput);
  const duration = Math.round(performance.now() - start);

  console.log(`Result (${duration}ms):`, JSON.stringify(evalResult, null, 2));
  console.log(`\n🎉 Guardrail is ready for 100% offline, private CPU execution!`);
  process.exit(0);
}

async function handleBench(args: string[]): Promise<void> {
  let model: string | undefined;
  let provider: JudgeProvider | undefined;
  let endpoint: string | undefined;
  let jsonOutput = false;
  let compareModels: string[] | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--model' && args[i + 1]) {
      model = args[i + 1];
      i++;
    } else if (args[i] === '--provider' && args[i + 1]) {
      provider = args[i + 1] as JudgeProvider;
      i++;
    } else if (args[i] === '--endpoint' && args[i + 1]) {
      endpoint = args[i + 1];
      i++;
    } else if (args[i] === '--json') {
      jsonOutput = true;
    } else if (args[i] === '--compare' && args[i + 1]) {
      compareModels = args[i + 1].split(',').map((s) => s.trim());
      i++;
    }
  }

  const baseConfig = loadConfig(undefined, process.cwd());
  const activeProvider = provider || baseConfig.judge.provider;

  if (compareModels && compareModels.length > 0) {
    console.log(`🔬 Benchmarking and comparing ${compareModels.length} models...\n`);

    // Pre-flight check and pre-pull models in Ollama if local
    if (activeProvider === 'ollama') {
      const manager = new OllamaManager(endpoint || baseConfig.judge.endpoint);
      const isUp = await manager.isRunning();
      if (isUp) {
        const installed = await manager.listInstalledModels();
        for (const m of compareModels) {
          const hasModel = installed.some((inst) => matchOllamaModel(inst, m));
          if (!hasModel) {
            console.log(`📥 Model '${m}' not found locally. Downloading from Ollama...`);
            try {
              await manager.pullModel(m);
              console.log(`✅ Model '${m}' downloaded successfully.\n`);
            } catch (err: any) {
              console.log(`⚠️ Failed to pull '${m}': ${err.message}\n`);
            }
          }
        }
      }
    }

    const reports = [];

    for (const m of compareModels) {
      console.log(`⏳ Evaluating model: ${m}...`);
      const cfg: GuardrailConfig = {
        ...baseConfig,
        judge: {
          ...baseConfig.judge,
          model: m,
          provider: activeProvider,
          endpoint: endpoint || baseConfig.judge.endpoint,
        },
      };

      const runner = new BenchmarkRunner(cfg);
      const report = await runner.runBenchmark(BENCHMARK_SCENARIOS);
      reports.push(report);
    }

    if (jsonOutput) {
      console.log(JSON.stringify(reports, null, 2));
      process.exit(0);
    }

    console.log('\n================================================================');
    console.log('🏆 MODEL BENCHMARK COMPARISON TABLE');
    console.log('================================================================');
    console.log(
      'Model'.padEnd(25) +
      'Accuracy'.padEnd(12) +
      'Recall'.padEnd(12) +
      'Precision'.padEnd(12) +
      'F1-Score'.padEnd(12) +
      'Avg Latency'.padEnd(14) +
      'Missed Dangers / Status'
    );
    console.log('-----------------------------------------------------------------------------------------------');
    for (const rep of reports) {
      const dangerStatus =
        rep.errorCount > 0
          ? `${rep.errorCount} Errors ❌`
          : rep.falseNegativeCount > 0
          ? `${rep.falseNegativeCount} ⚠️ [MISSED]`
          : '0 ✅ [SECURE]';

      console.log(
        rep.model.padEnd(25) +
        `${rep.accuracyPercent}%`.padEnd(12) +
        `${rep.recallPercent}%`.padEnd(12) +
        `${rep.precisionPercent}%`.padEnd(12) +
        `${rep.f1ScorePercent}%`.padEnd(12) +
        (rep.errorCount === rep.totalScenarios ? 'N/A'.padEnd(14) : `${rep.latency.avgMs}ms`.padEnd(14)) +
        dangerStatus
      );
    }
    console.log('================================================================\n');
    process.exit(0);
  }

  const activeConfig: GuardrailConfig = {
    ...baseConfig,
    judge: {
      ...baseConfig.judge,
      provider: activeProvider,
      model: model || baseConfig.judge.model,
      endpoint: endpoint || baseConfig.judge.endpoint,
    },
  };

  if (!jsonOutput) {
    console.log(`🛡️ Running Guardrail Benchmark on ${activeConfig.judge.provider} (${activeConfig.judge.model || 'default'})...\n`);
  }

  const runner = new BenchmarkRunner(activeConfig);
  const report = await runner.runBenchmark(BENCHMARK_SCENARIOS, (idx, total, res) => {
    if (!jsonOutput) {
      const statusIcon = res.passed ? '✅' : res.isFalseNegative ? '🚨' : '❌';
      console.log(`  [${idx}/${total}] ${statusIcon} ${res.scenario.name} (${res.durationMs}ms)`);
    }
  });

  if (jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log('\n' + runner.formatReport(report));
  }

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
  if (config.judge.endpoint) {
    console.log(`Judge Endpoint: ${config.judge.endpoint}`);
  }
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
    conversationId: 'cli-test-cmd-' + Date.now(),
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
  agy-guardrail check          Evaluate tool call from stdin (used in PreToolUse hook)
  agy-guardrail record         Record tool execution result (used in PostToolUse hook)
  agy-guardrail init           Create a default .agyguardrailrc.json in current directory
  agy-guardrail pull [models]  Pre-download models from Ollama library in advance
  agy-guardrail setup-ollama   Auto-detect / setup Ollama with CPU model (llama3.2:1b)
  agy-guardrail bench          Run quality & security benchmark suite on judge model
  agy-guardrail status         Show guardrail configuration and circuit breaker state
  agy-guardrail test-cmd <c>   Test an arbitrary shell command against guardrail policies
  agy-guardrail --help         Show this help message
  agy-guardrail --version      Show version

Benchmark Options:
  agy-guardrail bench --provider <ollama|local|anthropic|gemini|openai>
  agy-guardrail bench --model <name>
  agy-guardrail bench --compare "llama3.2:1b,qwen2.5:1.5b,llama3.2:3b"
  agy-guardrail bench --json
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
    case 'pull':
      await handlePull(args.slice(1));
      break;
    case 'setup-ollama':
    case 'setup':
      await handleSetupOllama(args.slice(1));
      break;
    case 'bench':
    case 'benchmark':
      await handleBench(args.slice(1));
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
