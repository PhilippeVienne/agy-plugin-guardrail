import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { GuardrailConfig, GuardrailConfigSchema } from '../types';
import { getDefaultConfig } from './defaults';

const CONFIG_FILENAMES = [
  '.agyguardrailrc.json',
  '.agyguardrailrc',
  'agyguardrail.config.json',
];

export function findConfigFile(startDir: string = process.cwd()): string | null {
  if (process.env.AGY_GUARDRAIL_CONFIG) {
    const envPath = path.resolve(process.env.AGY_GUARDRAIL_CONFIG);
    if (fs.existsSync(envPath)) {
      return envPath;
    }
  }

  // Walk up from startDir looking for config files
  let currentDir = path.resolve(startDir);
  const root = path.parse(currentDir).root;

  while (currentDir && currentDir !== root) {
    for (const filename of CONFIG_FILENAMES) {
      const candidate = path.join(currentDir, filename);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    if (fs.existsSync(path.join(currentDir, '.git'))) {
      // Check repository root
      for (const filename of CONFIG_FILENAMES) {
        const candidate = path.join(currentDir, filename);
        if (fs.existsSync(candidate)) {
          return candidate;
        }
      }
      break;
    }

    const parent = path.dirname(currentDir);
    if (parent === currentDir) break;
    currentDir = parent;
  }

  // Check global location ~/.gemini/config/
  const globalDir = path.join(os.homedir(), '.gemini', 'config');
  for (const filename of CONFIG_FILENAMES) {
    const globalCandidate = path.join(globalDir, filename);
    if (fs.existsSync(globalCandidate)) {
      return globalCandidate;
    }
  }

  return null;
}

export function mergeConfigs(
  defaults: GuardrailConfig,
  custom?: Partial<GuardrailConfig>
): GuardrailConfig {
  if (!custom) return defaults;

  const mergedDenyPaths = Array.from(
    new Set([...(defaults.rules.denyPaths || []), ...(custom.rules?.denyPaths || [])])
  );
  const mergedDenyCommands = Array.from(
    new Set([
      ...(defaults.rules.denyCommands || []),
      ...(custom.rules?.denyCommands || []),
    ])
  );
  const mergedAllowCommands = Array.from(
    new Set([
      ...(defaults.rules.allowCommands || []),
      ...(custom.rules?.allowCommands || []),
    ])
  );
  const mergedDenyTools = Array.from(
    new Set([...(defaults.rules.denyTools || []), ...(custom.rules?.denyTools || [])])
  );
  const mergedAllowTools = Array.from(
    new Set([
      ...(defaults.rules.allowTools || []),
      ...(custom.rules?.allowTools || []),
    ])
  );

  const rawConfig = {
    $schema: custom.$schema || defaults.$schema,
    enabled: custom.enabled !== undefined ? custom.enabled : defaults.enabled,
    riskThreshold:
      custom.riskThreshold !== undefined
        ? custom.riskThreshold
        : defaults.riskThreshold,
    maxConsecutiveBlocks:
      custom.maxConsecutiveBlocks !== undefined
        ? custom.maxConsecutiveBlocks
        : defaults.maxConsecutiveBlocks,
    maxTurnsPerSession:
      custom.maxTurnsPerSession !== undefined
        ? custom.maxTurnsPerSession
        : defaults.maxTurnsPerSession,
    judge: {
      provider: custom.judge?.provider || defaults.judge.provider,
      model: custom.judge?.model || defaults.judge.model,
      apiKey: custom.judge?.apiKey || defaults.judge.apiKey,
      endpoint: custom.judge?.endpoint || defaults.judge.endpoint,
      headers: custom.judge?.headers || defaults.judge.headers,
      temperature:
        custom.judge?.temperature !== undefined
          ? custom.judge.temperature
          : defaults.judge.temperature,
      timeoutMs:
        custom.judge?.timeoutMs !== undefined
          ? custom.judge.timeoutMs
          : defaults.judge.timeoutMs,
    },
    rules: {
      denyPaths: mergedDenyPaths,
      denyCommands: mergedDenyCommands,
      allowCommands: mergedAllowCommands,
      denyTools: mergedDenyTools,
      allowTools: mergedAllowTools,
    },
  };

  return GuardrailConfigSchema.parse(rawConfig);
}

export function loadConfig(
  explicitPath?: string,
  startDir: string = process.cwd()
): GuardrailConfig {
  const defaults = getDefaultConfig();
  const configPath = explicitPath || findConfigFile(startDir);

  if (!configPath) {
    return defaults;
  }

  try {
    const rawText = fs.readFileSync(configPath, 'utf-8');
    const parsedJson = JSON.parse(rawText);
    return mergeConfigs(defaults, parsedJson);
  } catch (err) {
    console.error(`[Guardrail] Failed to load config from ${configPath}:`, err);
    return defaults;
  }
}
