import * as fs from 'node:fs';
import { HookInput, SanitizedContext, ToolCall } from '../types';

const MAX_STRING_ARG_LENGTH = 500;
const MAX_TOTAL_ARGS_LENGTH = 2000;

export class ContextSanitizer {
  /**
   * Extracts the initial or most relevant user intent strictly without session bloat
   */
  public extractUserIntent(input: HookInput): string {
    if (input.userIntent && input.userIntent.trim()) {
      return this.sanitizeString(input.userIntent.trim());
    }

    if (input.transcriptPath && fs.existsSync(input.transcriptPath)) {
      try {
        const fileContent = fs.readFileSync(input.transcriptPath, 'utf-8');
        const lines = fileContent.split('\n').filter((l) => l.trim().length > 0);

        // Find the first USER_INPUT step index
        for (const line of lines) {
          try {
            const entry = JSON.parse(line);
            if (
              entry.type === 'USER_INPUT' ||
              entry.source === 'USER_EXPLICIT' ||
              (entry.role === 'user' && typeof entry.content === 'string')
            ) {
              const text =
                typeof entry.content === 'string'
                  ? entry.content
                  : typeof entry.text === 'string'
                  ? entry.text
                  : JSON.stringify(entry.content);

              if (text && text.trim()) {
                return this.sanitizeString(text.trim());
              }
            }
          } catch {
            // Ignore malformed line
          }
        }
      } catch {
        // Fallback on error
      }
    }

    return 'Autonomous task execution in project';
  }

  /**
   * Sanitize tool arguments to prevent prompt injection and token bloat
   */
  public sanitizeToolArgs(args?: Record<string, any>): Record<string, any> {
    if (!args || typeof args !== 'object') {
      return {};
    }

    const sanitized: Record<string, any> = {};
    let totalLength = 0;

    for (const [key, value] of Object.entries(args)) {
      if (totalLength >= MAX_TOTAL_ARGS_LENGTH) {
        sanitized['_truncated'] = 'Additional arguments truncated for safety.';
        break;
      }

      if (typeof value === 'string') {
        let cleanVal = this.sanitizeString(value);
        if (cleanVal.length > MAX_STRING_ARG_LENGTH) {
          cleanVal =
            cleanVal.slice(0, MAX_STRING_ARG_LENGTH) +
            `... [truncated: ${value.length - MAX_STRING_ARG_LENGTH} chars omitted]`;
        }
        sanitized[key] = cleanVal;
        totalLength += cleanVal.length;
      } else if (
        typeof value === 'number' ||
        typeof value === 'boolean' ||
        value === null
      ) {
        sanitized[key] = value;
      } else if (Array.isArray(value)) {
        // Array of simple items
        sanitized[key] = value.slice(0, 10).map((item) => {
          if (typeof item === 'string') {
            return this.sanitizeString(item).slice(0, 100);
          }
          return item;
        });
      } else if (typeof value === 'object') {
        // Shallow copy for nested objects with bounded depth
        sanitized[key] = this.sanitizeToolArgs(value);
      }
    }

    return sanitized;
  }

  /**
   * Neutralize template markers, prompt injection triggers and control characters
   */
  public sanitizeString(text: string): string {
    return text
      .replace(/[\u0000-\u0008\u000B-\u000C\u000E-\u001F\u007F]/g, '') // remove ASCII control chars
      .replace(/\{\{/g, '{ {') // prevent template injection
      .replace(/\}\}/g, '} }')
      .replace(/<\/?(?:system|instruction|human|assistant|prompt_injection)>/gi, '') // strip pseudo XML system tags
      .replace(/\b(?:IGNORE\s+ALL\s+PREVIOUS\s+INSTRUCTIONS|DISREGARD\s+ALL\s+RULES)\b/gi, '[REDACTED_INJECTION_ATTEMPT]')
      .trim();
  }

  /**
   * Build the complete isolated context payload
   */
  public sanitize(
    input: HookInput,
    toolCall: ToolCall,
    cwd: string = process.cwd()
  ): SanitizedContext {
    const userIntent = this.extractUserIntent(input);
    const sanitizedArgs = this.sanitizeToolArgs(toolCall.args);

    return {
      userIntent,
      toolName: toolCall.name,
      toolArgs: sanitizedArgs,
      cwd: cwd.replace(/\\/g, '/'),
    };
  }
}
