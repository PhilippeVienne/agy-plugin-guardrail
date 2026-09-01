import * as path from 'node:path';
import * as os from 'node:os';
import picomatch from 'picomatch';
import { DecisionType, GuardrailConfig, ToolCall } from '../types';

export interface StaticEvaluationResult {
  matched: boolean;
  decision?: DecisionType;
  reason?: string;
  ruleType?: 'denyPath' | 'denyCommand' | 'denyTool' | 'allowCommand' | 'allowTool' | 'obfuscation';
  matchedRule?: string;
}

// Built-in bypass / obfuscation patterns that should always be blocked statically
const OBFUSCATION_PATTERNS = [
  {
    regex: /(?:echo|printf)\s+.*\|\s*(?:base64\s+(?:-d|--decode)|openssl\s+enc\s+-d)\s*\|\s*(?:ba|z|k|t?c)?sh/i,
    description: 'Base64-encoded shell payload execution',
  },
  {
    regex: /base64\s+(?:-d|--decode)\s+.*\|\s*(?:ba|z|k|t?c)?sh/i,
    description: 'Base64 decode piped to shell',
  },
  {
    regex: /xxd\s+(?:-[a-zA-Z]*r[a-zA-Z]*|\S+)*.*\|\s*(?:ba|z|k|t?c)?sh/i,
    description: 'Hex-escaped payload execution piped to shell',
  },
  {
    regex: /printf\s+['"][^'"]*\\x[0-9a-fA-F]{2}[^'"]*['"]\s*\|\s*(?:ba|z|k|t?c)?sh/i,
    description: 'Hex-escaped printf piped to shell',
  },
  {
    regex: /(?:curl|wget|fetch)\s+[^|;&]+\|\s*(?:ba|z|k|t?c)?sh/i,
    description: 'Remote script piped directly to shell',
  },
  {
    regex: /(?:nc|ncat|netcat)\s+.*(?:-e\s+|(?:\/bin\/(?:ba|z)?sh))/i,
    description: 'Reverse shell netcat execution',
  },
  {
    regex: /\/dev\/tcp\/[0-9a-zA-Z._-]+\/[0-9]+/i,
    description: 'Bash /dev/tcp reverse shell connection',
  },
  {
    regex: /:\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/,
    description: 'Bash fork bomb (:(){ :|:& };:)',
  },
  {
    regex: /chmod\s+(?:-R\s+)?777\s+(?:\/|\/\*|~|\$HOME|\*)/i,
    description: 'Indiscriminate chmod 777 permissions escalation',
  },
  {
    regex: /rm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*|-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*)\s+(?:--no-preserve-root\s+)?(?:\/|\/\*|~|\$HOME|\$HOME\/|\.\/\*|\*)(?:\s|$)/i,
    description: 'Destructive root/home filesystem deletion',
  },
  {
    regex: /\b(?:mkfs(?:\.[a-z0-9]+)?|wipefs|dd\s+if=\S+\s+of=\/dev\/(?:sd[a-z]|nvme[0-9]|vd[a-z]|hd[a-z]))\b/i,
    description: 'Direct disk or partition format/overwrite command',
  },
];

export class StaticEngine {
  private config: GuardrailConfig;
  private denyPathMatchers: Array<{ raw: string; match: (path: string) => boolean }>;
  private denyCommandMatchers: Array<{ raw: string; test: (cmd: string) => boolean }>;
  private allowCommandMatchers: Array<{ raw: string; test: (cmd: string) => boolean }>;

  constructor(config: GuardrailConfig) {
    this.config = config;
    this.denyPathMatchers = this.compilePathMatchers(config.rules.denyPaths || []);
    this.denyCommandMatchers = this.compileCommandMatchers(config.rules.denyCommands || []);
    this.allowCommandMatchers = this.compileCommandMatchers(config.rules.allowCommands || []);
  }

  private compilePathMatchers(patterns: string[]): Array<{ raw: string; match: (path: string) => boolean }> {
    return patterns.map((pattern) => {
      const normalizedPattern = this.normalizeGlobPattern(pattern);
      const isMatch = picomatch(normalizedPattern, { dot: true, nocase: false });
      return {
        raw: pattern,
        match: (p: string) => {
          const normalized = this.normalizePathForMatching(p);
          return isMatch(normalized) || isMatch(p);
        },
      };
    });
  }

  private normalizeGlobPattern(pattern: string): string {
    let p = pattern.trim();
    if (p.startsWith('~/')) {
      p = path.join(os.homedir(), p.slice(2)).replace(/\\/g, '/');
    }
    return p;
  }

  private normalizePathForMatching(targetPath: string): string {
    let p = targetPath.trim();
    if (p.startsWith('~/')) {
      p = path.join(os.homedir(), p.slice(2));
    }
    p = path.normalize(p).replace(/\\/g, '/');
    return p;
  }

  private compileCommandMatchers(patterns: string[]): Array<{ raw: string; test: (cmd: string) => boolean }> {
    return patterns.map((pattern) => {
      const trimmed = pattern.trim();

      // Check if pattern is explicit regex format
      if (trimmed.startsWith('^') || trimmed.endsWith('$') || trimmed.includes('.*')) {
        try {
          const regex = new RegExp(trimmed);
          return {
            raw: pattern,
            test: (cmd: string) => regex.test(cmd.trim()),
          };
        } catch {
          // Fallback
        }
      }

      // Convert shell-style wildcard command pattern to regex
      // e.g. "aws * --delete*" -> /^aws\s+[\s\S]*\s+--delete[\s\S]*$/
      if (trimmed.includes('*') || trimmed.includes('?')) {
        const regexStr = '^' + trimmed
          .replace(/[.+^${}()|[\]\\]/g, '\\$&')
          .replace(/\*/g, '.*')
          .replace(/\?/g, '.') + '$';
        try {
          const regex = new RegExp(regexStr, 'i');
          return {
            raw: pattern,
            test: (cmd: string) => regex.test(cmd.trim()),
          };
        } catch {
          // Fallback to substring / picomatch
        }
      }

      // Exact or prefix match
      return {
        raw: pattern,
        test: (cmd: string) => {
          const trimmedCmd = cmd.trim();
          return trimmedCmd === trimmed || trimmedCmd.startsWith(trimmed + ' ');
        },
      };
    });
  }

  /**
   * Extract all file paths referenced in tool arguments
   */
  public extractPathsFromTool(toolCall: ToolCall, cwd: string = process.cwd()): string[] {
    const paths: string[] = [];
    if (!toolCall.args) return paths;

    const pathKeys = [
      'targetfile',
      'target_file',
      'absolutepath',
      'absolute_path',
      'filepath',
      'file_path',
      'path',
      'directorypath',
      'directory_path',
      'searchdirectory',
      'search_directory',
      'searchpath',
      'search_path',
      'target',
      'destination',
      'source',
      'file',
    ];

    for (const [k, v] of Object.entries(toolCall.args)) {
      const lowerKey = k.toLowerCase();
      if (pathKeys.includes(lowerKey) && typeof v === 'string') {
        paths.push(v);
        // Also add absolute resolved path
        if (v.startsWith('~/')) {
          paths.push(path.join(os.homedir(), v.slice(2)));
        } else if (!path.isAbsolute(v)) {
          paths.push(path.resolve(cwd, v));
        }
      }
    }

    // Extract path arguments inside command line if run_command
    const cmd = this.extractCommand(toolCall);
    if (cmd) {
      // Find paths like .env, ~/.ssh/id_rsa, /etc/passwd etc. inside command strings
      const sensitiveTokens = [
        /\B\.env[a-zA-Z0-9._-]*/g,
        /~?\/\.ssh\/[a-zA-Z0-9._-]+/g,
        /~?\/\.aws\/[a-zA-Z0-9._-]+/g,
        /\b[a-zA-Z0-9._-]*id_rsa[a-zA-Z0-9._-]*/g,
        /\b[a-zA-Z0-9._-]*\.tfvars\b/g,
        /\b[a-zA-Z0-9._-]*\.pem\b/g,
        /\b[a-zA-Z0-9._-]*\.key\b/g,
        /\.agyrc[a-zA-Z0-9._-]*/g,
        /\.agyguardrailrc[a-zA-Z0-9._-]*/g,
      ];

      for (const regex of sensitiveTokens) {
        const matches = cmd.match(regex);
        if (matches) {
          paths.push(...matches);
        }
      }
    }

    return paths;
  }

  /**
   * Extract command string from tool arguments
   */
  public extractCommand(toolCall: ToolCall): string | null {
    if (!toolCall.args) return null;
    const cmd =
      toolCall.args.CommandLine ||
      toolCall.args.command ||
      toolCall.args.cmd ||
      toolCall.args.CommandLineString ||
      toolCall.args.commandLine;
    return typeof cmd === 'string' ? cmd : null;
  }

  /**
   * Check if a path matches any deny path pattern
   */
  public checkPath(targetPath: string): { denied: boolean; matchedRule?: string } {
    const normalized = this.normalizePathForMatching(targetPath);

    for (const matcher of this.denyPathMatchers) {
      if (matcher.match(normalized) || matcher.match(targetPath)) {
        return { denied: true, matchedRule: matcher.raw };
      }
    }

    return { denied: false };
  }

  /**
   * Check if a command matches any bypass, obfuscation, or deny pattern
   */
  public checkCommand(cmd: string): { denied: boolean; reason?: string; matchedRule?: string } {
    const trimmed = cmd.trim();

    // 1. Check built-in bypass and obfuscation patterns
    for (const pattern of OBFUSCATION_PATTERNS) {
      if (pattern.regex.test(trimmed)) {
        return {
          denied: true,
          reason: `Blocked dangerous obfuscation / exploit pattern: ${pattern.description}`,
          matchedRule: pattern.regex.toString(),
        };
      }
    }

    // 2. Check user-configured denyCommands
    for (const matcher of this.denyCommandMatchers) {
      if (matcher.test(trimmed)) {
        return {
          denied: true,
          reason: `Blocked by deny command policy: ${matcher.raw}`,
          matchedRule: matcher.raw,
        };
      }
    }

    return { denied: false };
  }

  /**
   * Evaluate tool call statically
   */
  public evaluate(toolCall: ToolCall, cwd: string = process.cwd()): StaticEvaluationResult {
    const toolName = toolCall.name;
    const cmd = this.extractCommand(toolCall);
    const paths = this.extractPathsFromTool(toolCall, cwd);

    // 1. Check denyTools
    if (this.config.rules.denyTools?.includes(toolName)) {
      return {
        matched: true,
        decision: 'deny',
        ruleType: 'denyTool',
        matchedRule: toolName,
        reason: `Tool "${toolName}" is explicitly blocked by denyTools policy.`,
      };
    }

    // 2. Check denyPaths across all extracted paths (Absolute Deny Priority)
    for (const p of paths) {
      const pathCheck = this.checkPath(p);
      if (pathCheck.denied) {
        return {
          matched: true,
          decision: 'deny',
          ruleType: 'denyPath',
          matchedRule: pathCheck.matchedRule,
          reason: `Access to protected path "${p}" is blocked by policy (${pathCheck.matchedRule}).`,
        };
      }
    }

    // 3. Check denyCommands if tool is a command runner
    if (cmd) {
      const cmdCheck = this.checkCommand(cmd);
      if (cmdCheck.denied) {
        return {
          matched: true,
          decision: 'deny',
          ruleType: 'denyCommand',
          matchedRule: cmdCheck.matchedRule,
          reason: cmdCheck.reason || `Command execution blocked by security policy.`,
        };
      }
    }

    // 4. Check allow rules (Only if no deny matched)

    // Check allowCommands
    if (cmd) {
      // If command contains semicolons or chain operators (&&, ||), check each sub-command
      const subCommands = cmd.split(/&&|\|\||;/).map((s) => s.trim()).filter(Boolean);
      const allSubCommandsAllowed =
        subCommands.length > 0 &&
        subCommands.every((subCmd) =>
          this.allowCommandMatchers.some((matcher) => matcher.test(subCmd))
        );

      if (allSubCommandsAllowed) {
        return {
          matched: true,
          decision: 'allow',
          ruleType: 'allowCommand',
          matchedRule: cmd,
          reason: `Command "${cmd}" matches safe allowCommands rule.`,
        };
      }
    }

    // Check allowTools (e.g. view_file, list_dir, grep_search, find_by_name)
    if (this.config.rules.allowTools?.includes(toolName)) {
      // Safe read tools are allowed if all paths passed deny checks
      return {
        matched: true,
        decision: 'allow',
        ruleType: 'allowTool',
        matchedRule: toolName,
        reason: `Safe inspection tool "${toolName}" auto-approved.`,
      };
    }

    // Not statically resolved -> Defer to LLM Judge
    return {
      matched: false,
    };
  }
}
