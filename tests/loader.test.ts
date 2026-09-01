import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { loadConfig, mergeConfigs, findConfigFile } from '../src/config/loader';
import { getDefaultConfig } from '../src/config/defaults';

describe('Config Loader', () => {
  const tempDir = path.join(os.tmpdir(), 'agy-config-test-' + Date.now());

  beforeEach(() => {
    fs.mkdirSync(tempDir, { recursive: true });
  });

  afterEach(() => {
    try {
      if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    } catch {
      // Ignore
    }
  });

  it('should load default configuration when no file is found', () => {
    const config = loadConfig(undefined, tempDir);
    expect(config.enabled).toBe(true);
    expect(config.riskThreshold).toBe(60);
    expect(config.maxConsecutiveBlocks).toBe(3);
    expect(config.maxTurnsPerSession).toBe(30);
    expect(config.rules.denyPaths.length).toBeGreaterThan(0);
  });

  it('should find and load .agyguardrailrc.json', () => {
    const configPath = path.join(tempDir, '.agyguardrailrc.json');
    const customConfig = {
      riskThreshold: 75,
      maxConsecutiveBlocks: 5,
      rules: {
        denyPaths: ['**/custom-secret.json'],
        denyCommands: ['reboot'],
      },
    };
    fs.writeFileSync(configPath, JSON.stringify(customConfig), 'utf-8');

    const loaded = loadConfig(undefined, tempDir);
    expect(loaded.riskThreshold).toBe(75);
    expect(loaded.maxConsecutiveBlocks).toBe(5);
    expect(loaded.rules.denyPaths).toContain('**/custom-secret.json');
    expect(loaded.rules.denyCommands).toContain('reboot');
  });

  it('should merge defaults properly without losing default deny paths', () => {
    const defaults = getDefaultConfig();
    const merged = mergeConfigs(defaults, {
      rules: {
        denyPaths: ['**/my-secret/**'],
        denyCommands: [],
        allowCommands: [],
        denyTools: [],
        allowTools: [],
      },
    });

    expect(merged.rules.denyPaths).toContain('**/my-secret/**');
    expect(merged.rules.denyPaths).toContain('**/.env*');
  });
});
