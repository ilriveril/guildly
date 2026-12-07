import type { MessageWidget } from '@guildly/shared';
import type { AppContext } from '../../context';

export interface WidgetActionContext<W extends MessageWidget = MessageWidget> {
  app: AppContext;
  userId: string;
  userPermissions: bigint;
  widget: W;
  action: string;
  payload: Record<string, unknown>;
}

export interface WidgetActionHandler<W extends MessageWidget = MessageWidget> {
  type: W['type'];
  handleAction: (ctx: WidgetActionContext<W>) => Promise<W | null> | W | null;
}

/**
 * Central registry for interactive in-chat widget actions.
 *
 * Contributors can add a new interactive widget type by defining its payload in
 * `@guildly/shared`, adding a `*.widget.ts` handler here, and adding a React
 * renderer in `packages/client/src/components/widgets/widget-registry.tsx`.
 */
export class WidgetActionRegistry {
  private handlers = new Map<string, WidgetActionHandler<MessageWidget>>();

  register<W extends MessageWidget>(handler: WidgetActionHandler<W>): this {
    this.handlers.set(handler.type, handler as unknown as WidgetActionHandler<MessageWidget>);
    return this;
  }

  get(type: string): WidgetActionHandler | undefined {
    return this.handlers.get(type);
  }
}
