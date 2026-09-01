import { describe, it, expect, vi } from 'vitest';
import {
  OllamaManager,
  DEFAULT_CPU_MODEL,
  RECOMMENDED_CPU_MODELS,
  matchOllamaModel,
} from '../src/safety/ollama-manager';

describe('OllamaManager', () => {
  it('should have llama3.2:1b as default CPU model', () => {
    expect(DEFAULT_CPU_MODEL).toBe('llama3.2:1b');
    expect(RECOMMENDED_CPU_MODELS).toContain('llama3.2:1b');
  });

  it('should detect running state with mocked fetch', async () => {
    const manager = new OllamaManager('http://127.0.0.1:11434');

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
    } as any);

    const isUp = await manager.isRunning();
    expect(isUp).toBe(true);
  });

  it('should report false when endpoint is not reachable', async () => {
    const manager = new OllamaManager('http://127.0.0.1:9999');

    global.fetch = vi.fn().mockRejectedValue(new Error('Connection refused'));

    const isUp = await manager.isRunning(50);
    expect(isUp).toBe(false);
  });

  it('should list installed models from /api/tags', async () => {
    const manager = new OllamaManager('http://127.0.0.1:11434');

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        models: [
          { name: 'llama3.2:1b' },
          { name: 'qwen2.5:1.5b' },
        ],
      }),
    } as any);

    const models = await manager.listInstalledModels();
    expect(models).toEqual(['llama3.2:1b', 'qwen2.5:1.5b']);
  });

  it('should select best installed CPU model', () => {
    const manager = new OllamaManager();
    const installed = ['mistral:latest', 'qwen2.5:1.5b', 'deepseek-r1:1.5b'];

    const best = manager.findBestInstalledModel(installed);
    expect(best).toBe('qwen2.5:1.5b');
  });

  it('should auto-pull model if missing and daemon is reachable', async () => {
    const manager = new OllamaManager('http://127.0.0.1:11434');

    // 1st fetch: isRunning -> ok
    // 2nd fetch: listInstalledModels -> []
    // 3rd fetch: pullModel -> ok
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({ ok: true } as any)
      .mockResolvedValueOnce({ ok: true, json: async () => ({ models: [] }) } as any)
      .mockResolvedValueOnce({ ok: true, text: async () => '{"status":"success"}' } as any);

    const status = await manager.autoSetup({ preferredModel: 'llama3.2:1b', autoPull: true });
    expect(status.available).toBe(true);
    expect(status.selectedModel).toBe('llama3.2:1b');
    expect(status.autoPulled).toBe(true);
  });
});

describe('matchOllamaModel', () => {
  it('should match exact model names with tags', () => {
    expect(matchOllamaModel('llama3.2:1b', 'llama3.2:1b')).toBe(true);
    expect(matchOllamaModel('llama3.2:3b', 'llama3.2:3b')).toBe(true);
  });

  it('should NOT match different tags with the same base name', () => {
    expect(matchOllamaModel('llama3.2:1b', 'llama3.2:3b')).toBe(false);
    expect(matchOllamaModel('llama3.2:3b', 'llama3.2:1b')).toBe(false);
    expect(matchOllamaModel('qwen2.5:1.5b', 'qwen2.5:7b')).toBe(false);
  });

  it('should match base name without tag to any tag', () => {
    expect(matchOllamaModel('llama3.2:1b', 'llama3.2')).toBe(true);
    expect(matchOllamaModel('llama3.2:latest', 'llama3.2')).toBe(true);
  });
});
