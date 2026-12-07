import { WidgetActionRegistry } from './registry';
import { linkPreviewWidgetHandler } from './link-preview.widget';

export * from './registry';

export const widgetActionRegistry = new WidgetActionRegistry().register(linkPreviewWidgetHandler);
