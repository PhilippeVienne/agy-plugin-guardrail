import { GuardrailConfig } from '../types';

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
  const provider =
    process.env.GUARDRAIL_PROVIDER === 'gemini' ||
    (!process.env.ANTHROPIC_API_KEY && process.env.GEMINI_API_KEY)
      ? 'gemini'
      : 'anthropic';

  const defaultModel =
    provider === 'gemini' ? 'gemini-2.5-flash' : 'claude-3-5-haiku-20241022';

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
      temperature: 0.0,
      timeoutMs: 3000,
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
