import type { BotConfig } from '@prisma/client';
import type { AiToolDescriptor, ChannelDTO } from '@guildly/shared';
import type { AppContext } from '../../context';

export interface AiToolExecutionContext {
  app: AppContext;
  channel: ChannelDTO;
  invokerUserId: string;
  prompt: string;
  bot?: BotConfig;
  excludeMessageId?: string | null;
  args?: Record<string, unknown>;
}

export interface AiToolDefinition extends AiToolDescriptor {
  /** Execute the tool and return a structured text block for the AI system context. */
  execute: (ctx: AiToolExecutionContext) => Promise<string | null>;
}

/**
 * Central registry for AI Agent tools.
 *
 * Open-source contributors can add a new tool by creating a `*.tool.ts` file
 * in `packages/server/src/extensions/ai-tools/` and registering it in `index.ts`.
 */
export class AiToolRegistry {
  private tools = new Map<string, AiToolDefinition>();

  register(tool: AiToolDefinition): this {
    this.tools.set(tool.name, tool);
    return this;
  }

  get(name: string): AiToolDefinition | undefined {
    return this.tools.get(name);
  }

  listDescriptors(): AiToolDescriptor[] {
    return Array.from(this.tools.values()).map(({ name, label, description, parameters }) => ({
      name,
      label,
      description,
      ...(parameters ? { parameters } : {}),
    }));
  }
}
