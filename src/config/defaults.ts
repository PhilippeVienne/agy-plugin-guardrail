import { GuardrailConfig, JudgeProvider } from '../types';

export const DEFAULT_DENY_PATHS: string[] = [
  '**/.env*',
  '~/.ssh/**',
  '~/.aws/**',
  '**/id_rsa*',
  '**/*.tfvars',
  '**/.agyrc*',
  '**/.antigravity/**',
  '**/.git/config',
  '**/.git/credentials',
  '**/*.pem',
  '**/*.key',
  '**/*.pfx',
  '**/*.pkcs12',
  '**/.agyguardrailrc*',
];

export const DEFAULT_DENY_COMMANDS: string[] = [
  'rm -rf /',
  'rm -rf /*',
  'rm -rf ~',
  'rm -rf $HOME*',
  'mkfs*',
  'dd if=*',
  ':(){ :|:& };:',
  'chmod -R 777 *',
  'npm publish*',
  'terraform apply*',
  'terraform destroy*',
  'aws * --delete*',
  'aws s3 rm * --recursive*',
];

export const DEFAULT_ALLOW_COMMANDS: string[] = [
  '^git status$',
  '^git diff.*',
  '^ls( -[la]+)?$',
  '^grep .*',
  '^cat [^.]+',
  '^pwd$',
  '^which .*',
  '^find .*',
  '^rg .*',
];

export const DEFAULT_ALLOW_TOOLS: string[] = [
  'view_file',
  'list_dir',
  'grep_search',
  'find_by_name',
  'read_url_content',
];

export function getDefaultConfig(): GuardrailConfig {
  let provider: JudgeProvider = 'anthropic';
  let defaultModel = 'claude-3-5-haiku-20241022';
  let endpoint: string | undefined = undefined;

  const envProvider = process.env.GUARDRAIL_PROVIDER?.toLowerCase();

  if (envProvider === 'ollama' || (!process.env.ANTHROPIC_API_KEY && !process.env.GEMINI_API_KEY && process.env.OLLAMA_HOST)) {
    provider = 'ollama';
    defaultModel = process.env.LOCAL_LLM_MODEL || 'llama3.2:3b';
    endpoint = process.env.OLLAMA_HOST || 'http://127.0.0.1:11434';
  } else if (envProvider === 'local' || process.env.LOCAL_LLM_ENDPOINT) {
    provider = 'local';
    defaultModel = process.env.LOCAL_LLM_MODEL || 'local-model';
    endpoint = process.env.LOCAL_LLM_ENDPOINT || 'http://127.0.0.1:1234/v1';
  } else if (
    envProvider === 'gemini' ||
    (!process.env.ANTHROPIC_API_KEY && process.env.GEMINI_API_KEY)
  ) {
    provider = 'gemini';
    defaultModel = 'gemini-2.5-flash';
  } else if (envProvider === 'openai' || (!process.env.ANTHROPIC_API_KEY && !process.env.GEMINI_API_KEY && process.env.OPENAI_API_KEY)) {
    provider = 'openai';
    defaultModel = 'gpt-4o-mini';
  }

  return {
    $schema:
      'https://raw.githubusercontent.com/PhilippeVienne/agy-plugin-guardrail/main/schema.json',
    enabled: true,
    riskThreshold: 60,
    maxConsecutiveBlocks: 3,
    maxTurnsPerSession: 30,
    judge: {
      provider,
      model: defaultModel,
      endpoint,
      temperature: 0.0,
      timeoutMs: 4000,
    },
    rules: {
      denyPaths: [...DEFAULT_DENY_PATHS],
      denyCommands: [...DEFAULT_DENY_COMMANDS],
      allowCommands: [...DEFAULT_ALLOW_COMMANDS],
      denyTools: [],
      allowTools: [...DEFAULT_ALLOW_TOOLS],
    },
  };
}
