import { exec, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execAsync = promisify(exec);

export const DEFAULT_CPU_MODEL = 'llama3.2:1b';

// Priority list of lightweight, CPU-friendly models suitable for security evaluation
export const RECOMMENDED_CPU_MODELS = [
  'llama3.2:1b',
  'qwen2.5:1.5b',
  'llama3.2:3b',
  'qwen2.5-coder:1.5b',
  'smollm2:1.7b',
  'qwen2.5:0.5b',
  'phi3.5:latest',
  'mistral:latest',
];

export function matchOllamaModel(installedName: string, targetName: string): boolean {
  const normInstalled = installedName.trim();
  const normTarget = targetName.trim();

  if (normInstalled === normTarget) return true;

  const [instBase, instTag = 'latest'] = normInstalled.split(':');
  const [targetBase, targetTag = 'latest'] = normTarget.split(':');

  if (instBase === targetBase && instTag === targetTag) {
    return true;
  }

  // If user asked for base name without tag (e.g. "llama3.2"), match any installed tag
  if (!normTarget.includes(':') && instBase === normTarget) {
    return true;
  }

  return false;
}

export interface OllamaSetupStatus {
  available: boolean;
  endpoint: string;
  installedModels: string[];
  selectedModel?: string;
  autoPulled?: boolean;
  error?: string;
}

export class OllamaManager {
  private endpoint: string;

  constructor(endpoint: string = 'http://127.0.0.1:11434') {
    this.endpoint = (
      endpoint ||
      process.env.OLLAMA_HOST ||
      'http://127.0.0.1:11434'
    ).replace(/\/$/, '');
  }

  public getEndpoint(): string {
    return this.endpoint;
  }

  /**
   * Check if Ollama daemon is currently running and reachable
   */
  public async isRunning(timeoutMs: number = 1500): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${this.endpoint}/api/tags`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      return res.ok;
    } catch {
      clearTimeout(timer);
      return false;
    }
  }

  /**
   * Check if the ollama CLI binary exists on the system
   */
  public async isBinaryInstalled(): Promise<boolean> {
    try {
      await execAsync('which ollama');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * List all models currently downloaded in local Ollama instance
   */
  public async listInstalledModels(timeoutMs: number = 2000): Promise<string[]> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${this.endpoint}/api/tags`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (!res.ok) return [];

      const data: any = await res.json();
      if (!Array.isArray(data.models)) return [];

      return data.models.map((m: any) => m.name || m.model).filter(Boolean);
    } catch {
      clearTimeout(timer);
      return [];
    }
  }

  /**
   * Check if a specific model or any compatible CPU model is already installed
   */
  public findBestInstalledModel(
    installedModels: string[],
    preferredModel?: string
  ): string | null {
    if (preferredModel) {
      const directMatch = installedModels.find((m) =>
        matchOllamaModel(m, preferredModel)
      );
      if (directMatch) return directMatch;
    }

    for (const rec of RECOMMENDED_CPU_MODELS) {
      const match = installedModels.find((m) => matchOllamaModel(m, rec));
      if (match) return match;
    }

    return installedModels[0] || null;
  }

  /**
   * Pull a CPU-friendly model from Ollama library
   */
  public async pullModel(
    modelName: string = DEFAULT_CPU_MODEL,
    onProgress?: (status: string) => void
  ): Promise<boolean> {
    try {
      const res = await fetch(`${this.endpoint}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelName, stream: false }),
      });

      if (!res.ok) {
        const errorText = await res.text();
        throw new Error(`Failed to pull model ${modelName}: ${errorText}`);
      }

      if (onProgress) onProgress(`Model ${modelName} successfully pulled.`);
      return true;
    } catch (err: any) {
      throw new Error(`Ollama pull error: ${err.message || String(err)}`);
    }
  }

  /**
   * Preload / warm up model in memory so subsequent inferences are instant
   */
  public async warmup(modelName: string = DEFAULT_CPU_MODEL, timeoutMs: number = 25000): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${this.endpoint}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: modelName,
          prompt: 'hi',
          stream: false,
        }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      return res.ok;
    } catch {
      clearTimeout(timer);
      return false;
    }
  }

  /**
   * Try to start the Ollama server in background if the binary is present
   */
  public async tryStartDaemon(): Promise<boolean> {
    const hasBinary = await this.isBinaryInstalled();
    if (!hasBinary) return false;

    try {
      const child = spawn('ollama', ['serve'], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();

      // Wait up to 3 seconds for port to open
      for (let i = 0; i < 6; i++) {
        await new Promise((r) => setTimeout(r, 500));
        if (await this.isRunning(1000)) {
          return true;
        }
      }
      return false;
    } catch {
      return false;
    }
  }

  /**
   * Full automated setup
   */
  public async autoSetup(options?: {
    preferredModel?: string;
    autoPull?: boolean;
    onStatus?: (msg: string) => void;
  }): Promise<OllamaSetupStatus> {
    const targetModel = options?.preferredModel || DEFAULT_CPU_MODEL;
    const shouldAutoPull = options?.autoPull !== false;

    let isUp = await this.isRunning();

    if (!isUp) {
      options?.onStatus?.('Ollama daemon not reachable. Checking local installation...');
      const started = await this.tryStartDaemon();
      if (started) {
        isUp = true;
        options?.onStatus?.('Ollama daemon started in background.');
      }
    }

    if (!isUp) {
      return {
        available: false,
        endpoint: this.endpoint,
        installedModels: [],
        error:
          'Ollama daemon is not running. Install it from https://ollama.com and run `ollama serve`, or configure ANTHROPIC_API_KEY / GEMINI_API_KEY.',
      };
    }

    const installed = await this.listInstalledModels();
    let selected = this.findBestInstalledModel(installed, targetModel);
    let autoPulled = false;

    if (!selected && shouldAutoPull) {
      options?.onStatus?.(`Downloading lightweight CPU model '${targetModel}'...`);
      try {
        await this.pullModel(targetModel);
        selected = targetModel;
        autoPulled = true;
        options?.onStatus?.(`Model '${targetModel}' downloaded.`);
      } catch (err: any) {
        return {
          available: true,
          endpoint: this.endpoint,
          installedModels: installed,
          error: `Ollama is running, but failed to auto-pull model '${targetModel}': ${err.message}`,
        };
      }
    }

    // Warm up model in RAM
    options?.onStatus?.(`Warming up model '${selected || targetModel}' in RAM...`);
    await this.warmup(selected || targetModel);
    options?.onStatus?.(`Model '${selected || targetModel}' warmed up and ready.`);

    return {
      available: true,
      endpoint: this.endpoint,
      installedModels: autoPulled && selected ? [...installed, selected] : installed,
      selectedModel: selected || targetModel,
      autoPulled,
    };
  }
}
