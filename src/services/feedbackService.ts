import { Service, type IAgentRuntime, logger } from '@elizaos/core';
import { ConversationLoggerService } from './conversationLogger';
import { FactsService } from './factsService';

const REACTION_TYPES: Record<string, string> = {
  up: '👍',
  dn: '👎',
  rk: '🚀',
  bm: '💣',
  bs: '💩',
  ok: '✅',
};

const SUBSTANTIVE_ACTIONS = ['REPLY', 'SEARCH_CODE', 'RESEARCH_NEEDED'];
const MIN_RESPONSE_LENGTH = 50;
const ADMIN_CACHE_TTL_MS = 60_000;

export class FeedbackService extends Service {
  static serviceType = 'feedback' as const;
  capabilityDescription = 'Reaction buttons and moderator fact saving';
  private bot: any = null;
  private handlerRegistered = false;
  // Cache: chatId → { admins: Set<number>, ts: number }
  private adminCache = new Map<number, { admins: Set<number>; ts: number }>();

  constructor(runtime?: IAgentRuntime) {
    super(runtime);
  }

  static async start(runtime: IAgentRuntime): Promise<Service> {
    const service = new FeedbackService(runtime);
    service.initBot();
    return service;
  }

  async stop(): Promise<void> {
    this.bot = null;
    this.adminCache.clear();
  }

  private initBot(): void {
    if (this.handlerRegistered) return;
    const telegramService = this.runtime?.getService('telegram') as any;
    if (!telegramService?.bot) {
      logger.debug('[feedback] telegram bot not available yet');
      return;
    }
    this.bot = telegramService.bot;
    this.registerCallbackHandler();
    this.handlerRegistered = true;
    logger.info('[feedback] registered callback_query handler');
  }

  private ensureBot(): boolean {
    if (this.bot) return true;
    this.initBot();
    return !!this.bot;
  }

  private registerCallbackHandler(): void {
    this.bot.on('callback_query', async (ctx: any) => {
      try {
        const data = ctx.callbackQuery?.data;
        if (!data || !data.startsWith('rx:')) return;

        const parts = data.split(':');
        if (parts.length !== 3) return;

        const [, type, entryId] = parts;
        if (!REACTION_TYPES[type]) return;

        if (type === 'ok') {
          await this.handleFactSave(ctx, entryId);
        } else {
          await this.handleReaction(ctx, type, entryId);
        }
      } catch (e) {
        logger.error({ error: e }, '[feedback] callback_query error');
        try { await ctx.answerCbQuery('Error'); } catch {}
      }
    });
  }

  private async handleReaction(
    ctx: any, type: string, entryId: string
  ): Promise<void> {
    const userId = String(ctx.from?.id || 'unknown');
    const convLogger = this.runtime?.getService<ConversationLoggerService>(
      'conversation_logger'
    );
    if (convLogger) {
      await convLogger.logFeedback(entryId, type, userId);
    }
    await ctx.answerCbQuery();
  }

  private async handleFactSave(ctx: any, entryId: string): Promise<void> {
    const userId = ctx.from?.id;
    const chatId = ctx.chat?.id;
    if (!userId || !chatId) {
      await ctx.answerCbQuery('Error');
      return;
    }

    const isAdmin = await this.isChatAdmin(chatId, userId);
    if (!isAdmin) {
      await ctx.answerCbQuery('Admin only');
      return;
    }

    const convLogger = this.runtime?.getService<ConversationLoggerService>(
      'conversation_logger'
    );
    if (!convLogger) {
      await ctx.answerCbQuery('Logger unavailable');
      return;
    }

    const entry = await convLogger.getById(entryId);
    if (!entry || !entry.response) {
      await ctx.answerCbQuery('Entry not found');
      return;
    }

    const factsService = this.runtime?.getService<FactsService>('facts');
    if (!factsService) {
      await ctx.answerCbQuery('Facts unavailable');
      return;
    }

    const topic = entry.query.slice(0, 50) || 'user-approved';
    await factsService.saveFact(topic, [entry.response]);
    await convLogger.logFeedback(entryId, 'ok', String(userId));

    await ctx.answerCbQuery('✅ Saved as fact');
    logger.info(
      { entryId, userId, topic },
      '[feedback] fact saved by moderator'
    );
  }

  private async isChatAdmin(
    chatId: number, userId: number
  ): Promise<boolean> {
    const cached = this.adminCache.get(chatId);
    if (cached && Date.now() - cached.ts < ADMIN_CACHE_TTL_MS) {
      return cached.admins.has(userId);
    }
    try {
      const members = await this.bot.telegram.getChatAdministrators(chatId);
      const admins = new Set<number>(members.map((a: any) => a.user.id));
      this.adminCache.set(chatId, { admins, ts: Date.now() });
      return admins.has(userId);
    } catch {
      return false;
    }
  }

  async sendButtons(chatId: number, entryId: string): Promise<void> {
    if (!this.ensureBot()) return;

    const buttons = Object.entries(REACTION_TYPES).map(([type, emoji]) => ({
      text: emoji,
      callback_data: `rx:${type}:${entryId}`,
    }));

    try {
      await this.bot.telegram.sendMessage(chatId, '\u200b', {
        reply_markup: { inline_keyboard: [buttons] },
      });
    } catch (e) {
      logger.debug({ error: e, chatId }, '[feedback] failed to send buttons');
    }
  }

  shouldSendButtons(
    action: string, response: string, source: string
  ): boolean {
    return source === 'telegram'
      && SUBSTANTIVE_ACTIONS.includes(action)
      && response.length >= MIN_RESPONSE_LENGTH;
  }
}
