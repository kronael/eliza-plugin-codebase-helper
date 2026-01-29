import type { Plugin, MessagePayload, PluginEvents } from '@elizaos/core';
import { EventType, logger } from '@elizaos/core';

import { CodebaseService } from './services/codebaseService';
import { ConversationLoggerService } from './services/conversationLogger';
import { HelpSessionManager } from './services/helpSessionManager';
import { ResearchService } from './services/researchService';
import { KnowledgeDiscoveryService } from './services/knowledgeDiscoveryService';
import { FactsService } from './services/factsService';
import { FeedbackService } from './services/feedbackService';

import { readFileAction } from './actions/readFile';
import { showStructureAction } from './actions/showStructure';
import { searchDocsAction } from './actions/searchDocs';

import { viewStatsAction } from './actions/viewStats';
import { viewRecentAction } from './actions/viewStats';

import { handleForwardAction } from './actions/handleForward';
import { askAboutAction } from './actions/handleForward';

import { researchNeededAction } from './actions/researchNeeded';

import { greetTicketAction } from './actions/ticketHelper';
import { summarizeTicketAction } from './actions/ticketHelper';
import { escalateAction } from './actions/ticketHelper';
import { quickLinksAction } from './actions/ticketHelper';

import { startHelpAction } from './actions/helpSession';
import { stopHelpAction } from './actions/helpSession';
import { resolvedAction } from './actions/helpSession';
import { listSessionsAction } from './actions/helpSession';
import { requestHelpAction } from './actions/helpSession';
import { banUserAction } from './actions/helpSession';
import { unbanUserAction } from './actions/helpSession';

import { conversationContextProvider } from './providers/conversationContext';
import { codebaseContextProvider } from './providers/codebaseContext';
import { sessionGuardProvider } from './providers/sessionGuard';
import { knowledgeContextProvider } from './providers/knowledgeContext';

import { conversationTrackerEvaluator } from './evaluators/conversationTracker';
import { responseCritiqueEvaluator } from './evaluators/responseCritique';

import { routes } from './routes';

const events: PluginEvents = {
  [EventType.MESSAGE_RECEIVED]: [
    async (payload: MessagePayload) => {
      const { runtime, message, callback } = payload;
      logger.info(
        { src: 'plugin:evangelist', text: message.content?.text?.slice(0, 50) },
        'MESSAGE_RECEIVED'
      );

      // Run context resolution before message handling (provider isn't called by default)
      try {
        const state = { values: {}, data: {}, text: '' };
        const result = await conversationContextProvider.get(runtime, message, state);
        if (result.data?.resolvedQuestion) {
          // Store in message content for action to access
          (message.content as any).resolvedContext = {
            originalMessage: message.content?.text,
            resolvedQuestion: result.data.resolvedQuestion,
            isConfirmation: true,
          };
        } else if (result.data?.resolutionFailed) {
          (message.content as any).resolvedContext = {
            originalMessage: message.content?.text,
            isConfirmation: true,
            resolutionFailed: true,
          };
        }
      } catch (error) {
        logger.warn({ error }, 'Context resolution failed');
      }

      try {
        await runtime.messageService?.handleMessage(runtime, message, callback);
      } catch (error) {
        logger.error({ error }, 'Error handling message');
      }
    },
  ],
  [EventType.VOICE_MESSAGE_RECEIVED]: [
    async (payload: MessagePayload) => {
      const { runtime, message, callback } = payload;
      logger.info({ src: 'plugin:evangelist' }, 'VOICE_MESSAGE_RECEIVED');

      try {
        await runtime.messageService?.handleMessage(runtime, message, callback);
      } catch (error) {
        logger.error({ error }, 'Error handling voice message');
      }
    },
  ],
};

export const evangelistPlugin: Plugin = {
  name: 'plugin-evangelist',
  description: 'AI code evangelist with deep research and knowledge building',

  actions: [
    startHelpAction,
    stopHelpAction,
    listSessionsAction,
    resolvedAction,
    requestHelpAction,
    banUserAction,
    unbanUserAction,

    readFileAction,
    showStructureAction,
    searchDocsAction,

    viewStatsAction,
    viewRecentAction,

    greetTicketAction,
    summarizeTicketAction,
    escalateAction,
    quickLinksAction,

    handleForwardAction,
    askAboutAction,

    researchNeededAction,
  ],

  services: [
    CodebaseService,
    ConversationLoggerService,
    HelpSessionManager,
    FactsService,
    ResearchService,
    KnowledgeDiscoveryService,
    FeedbackService,
  ],

  providers: [
    // conversationContextProvider called directly in MESSAGE_RECEIVED handler
    sessionGuardProvider,
    knowledgeContextProvider,
    codebaseContextProvider,
  ],

  evaluators: [conversationTrackerEvaluator, responseCritiqueEvaluator],

  events,

  routes,
};

export default evangelistPlugin;

export * from './services/codebaseService';
export * from './services/conversationLogger';
export * from './services/helpSessionManager';
export * from './services/researchService';
export * from './services/knowledgeDiscoveryService';
export * from './services/factsService';
export * from './services/feedbackService';
export * from './evaluators/responseCritique';
export * from './actions/readFile';
export * from './actions/showStructure';
export * from './actions/searchDocs';
export * from './actions/viewStats';
export * from './actions/handleForward';
export * from './actions/ticketHelper';
export * from './actions/helpSession';
export * from './providers/conversationContext';
export * from './providers/codebaseContext';
export * from './providers/sessionGuard';
export * from './providers/knowledgeContext';
export * from './evaluators/conversationTracker';
export * from './actions/researchNeeded';
export * from './types';
export * from './routes';
export { queueResearch, extractTopic } from './utils/research_utils';
