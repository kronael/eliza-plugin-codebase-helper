import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { CodebaseService } from '../services/codebaseService';

export const handleForwardAction: Action = {
  name: 'HANDLE_FORWARD',
  description: 'Handle forwarded messages or quoted questions from other channels',
  similes: [
    'someone asked',
    'this question came up',
    'can you help with this',
    'forwarded',
    'from #',
    'user asked',
    'they want to know',
  ],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    // Check for forwarding patterns
    const forwardPatterns = [
      'someone asked',
      'this question',
      'can you help with',
      'they asked',
      'user asked',
      'from #',
      'forwarded',
      'they want to know',
      'question from',
      '> ', // Quote marker
    ];
    return forwardPatterns.some((p) => text.includes(p));
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const service = runtime.getService<CodebaseService>('codebase');
    if (!service) {
      await callback?.({ text: 'Codebase service not available.' });
      return { success: false, error: 'Service not found' };
    }

    const text = message.content?.text || '';

    // Extract the actual question from forwarded message
    // Common patterns:
    // "Someone asked: how do I create a plugin?"
    // "> how do I create a plugin?" (quoted)
    // "From #general: where is the runtime?"
    // "User asked about database adapters"

    let extractedQuestion = text;

    // Remove common forwarding prefixes
    const prefixPatterns = [
      /^(?:someone|they|user|a user)\s+(?:asked|wants to know|is asking)[:\s]*/i,
      /^(?:this\s+)?question(?:\s+came up)?[:\s]*/i,
      /^(?:can you help with|help with)[:\s]*/i,
      /^(?:from\s+)?#[\w-]+[:\s]*/i,
      /^forwarded[:\s]*/i,
      /^>\s*/gm, // Remove quote markers
    ];

    for (const pattern of prefixPatterns) {
      extractedQuestion = extractedQuestion.replace(pattern, '');
    }

    extractedQuestion = extractedQuestion.trim();

    if (!extractedQuestion) {
      await callback?.({
        text: "I see you're forwarding a question. What would you like me to help with?",
      });
      return { success: false, error: 'No question extracted' };
    }

    // Determine the type of question and search accordingly
    // Search for both docs and code
    const docResults = await service.searchDocs(extractedQuestion);
    const codeResults = await service.search(extractedQuestion, { maxResults: 5 });

    // Try file search as fallback if no results
    let fileResults: string[] = [];
    if (docResults.length === 0 && codeResults.length === 0) {
      const keywords = extractedQuestion.split(/\s+/).filter((w) => w.length > 3);
      for (const keyword of keywords) {
        const files = await service.searchFiles(keyword);
        if (files.length > 0) {
          fileResults = files;
          break;
        }
      }
    }

    // Return results for LLM to process - don't send to user directly
    return {
      success: true,
      values: {
        originalQuestion: extractedQuestion,
        docResults,
        codeResults,
        fileResults,
        query: extractedQuestion,
      },
    };
  },

  examples: [
    [
      { name: 'user', content: { text: 'Someone asked: how do I create a new action?' } },
      {
        name: 'CodeHelper',
        content: {
          text: '**Answering forwarded question:** "how do I create a new action?"\n\n📚 From documentation...',
        },
      },
    ],
    [
      {
        name: 'user',
        content: { text: '> where is the database adapter defined?\nThis came up in #help' },
      },
      {
        name: 'CodeHelper',
        content: {
          text: '**Answering forwarded question:** "where is the database adapter defined?"\n\n💻 Found in code...',
        },
      },
    ],
  ],
};

export const askAboutAction: Action = {
  name: 'ASK_ABOUT',
  description: 'General question about the codebase that needs intelligent routing',
  similes: ['what', 'why', 'how does', 'can you explain', 'tell me about'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    // General questions that don't match specific actions
    const questionPatterns = [
      'what',
      'why',
      'how does',
      'can you explain',
      'tell me about',
      'i need to understand',
    ];
    return questionPatterns.some((p) => text.includes(p));
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const service = runtime.getService<CodebaseService>('codebase');
    if (!service) {
      await callback?.({ text: 'Codebase service not available.' });
      return { success: false, error: 'Service not found' };
    }

    const text = message.content?.text || '';

    // Search both docs and code
    const docResults = await service.searchDocs(text);
    const codeResults = await service.search(text, { maxResults: 5 });

    // Return results for LLM to process - don't send to user directly
    return { success: true, values: { docResults, codeResults, query: text } };
  },

  examples: [
    [
      { name: 'user', content: { text: 'How does the plugin system work?' } },
      {
        name: 'CodeHelper',
        content: { text: '📚 **Documentation:**\n- docs/PLUGIN_DEVELOPMENT.md...' },
      },
    ],
  ],
};
