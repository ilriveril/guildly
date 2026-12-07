import { Permissions, hasPermission, type LinkPreviewWidgetPayload } from '@guildly/shared';
import { HttpError } from '../../http/auth';
import type { WidgetActionHandler } from './registry';

export const linkPreviewWidgetHandler: WidgetActionHandler<LinkPreviewWidgetPayload> = {
  type: 'link-preview',
  handleAction({ userId, userPermissions, widget, action }) {
    if (action === 'dismiss') {
      const isAuthor = Boolean(widget.authorId && widget.authorId === userId);
      const isMod = hasPermission(userPermissions, Permissions.MANAGE_MESSAGES);
      if (!isAuthor && !isMod) {
        throw new HttpError(403, 'Only the message author or a moderator can dismiss this preview');
      }
      // Returning null removes the widget from the message metadata
      return null;
    }

    throw new HttpError(400, `Unsupported link preview action: ${action}`);
  },
};
