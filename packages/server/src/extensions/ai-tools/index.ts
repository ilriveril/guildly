import { AiToolRegistry } from './registry';
import { channelHistoryTool } from './channel-history.tool';
import { guildOverviewTool } from './guild-overview.tool';
import { fetchWebPageTool } from './fetch-web-page.tool';
import { guildMemoryTool } from './guild-memory.tool';
import { calendarEventsTool } from './calendar-events.tool';

export * from './registry';
export { fetchSafeWebPreview, isSafePublicUrl } from './fetch-web-page.tool';

/**
 * Default AI Tool Registry instance.
 * Register new contributor tools here.
 */
export const aiToolRegistry = new AiToolRegistry()
  .register(channelHistoryTool)
  .register(guildOverviewTool)
  .register(fetchWebPageTool)
  .register(guildMemoryTool)
  .register(calendarEventsTool);
