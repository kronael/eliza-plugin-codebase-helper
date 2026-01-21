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
    const questionLower = extractedQuestion.toLowerCase();

    let response = '';
    let searchResults: unknown = null;

    // Check if it's a "how to" question -> search docs first
    if (
      questionLower.includes('how') ||
      questionLower.includes('what is') ||
      questionLower.includes('explain')
    ) {
      const docResults = await service.searchDocs(extractedQuestion);
      if (docResults.length > 0) {
        const formatted = docResults
          .slice(0, 3)
          .map((r) => `**${r.file}:${r.line}**\n${r.content}`)
          .join('\n\n');
        response = `📚 **From documentation:**\n\n${formatted}`;
        searchResults = docResults;
      }
    }

    // Also search code
    const codeResults = await service.search(extractedQuestion, { maxResults: 5 });
    if (codeResults.length > 0) {
      const formatted = codeResults
        .slice(0, 3)
        .map((r) => `\`${r.file}:${r.line}\` - ${r.content.slice(0, 80)}...`)
        .join('\n');

      if (response) {
        response += `\n\n💻 **In code:**\n${formatted}`;
      } else {
        response = `💻 **Found in code:**\n${formatted}`;
      }
      searchResults = searchResults || codeResults;
    }

    if (!response) {
      // Try file search as fallback
      const keywords = extractedQuestion.split(/\s+/).filter((w) => w.length > 3);
      for (const keyword of keywords) {
        const files = await service.searchFiles(keyword);
        if (files.length > 0) {
          response = `🔍 I couldn't find an exact match, but these files might be relevant:\n\n${files
            .slice(0, 5)
            .map((f) => `- ${f}`)
            .join('\n')}`;
          searchResults = files;
          break;
        }
      }
    }

    if (!response) {
      response = `I searched for "${extractedQuestion}" but couldn't find specific information. Could you rephrase or provide more context?`;
    }

    await callback?.({
      text: `**Answering forwarded question:** "${extractedQuestion.slice(0, 60)}${extractedQuestion.length > 60 ? '...' : ''}"\n\n${response}\n\n*Want me to dig deeper into any of these?*`,
    });

    return {
      success: true,
      values: { originalQuestion: extractedQuestion, results: searchResults },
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

    let response = '';

    if (docResults.length > 0) {
      response += `📚 **Documentation:**\n${docResults
        .slice(0, 2)
        .map((r) => `- ${r.file}: ${r.content.slice(0, 100)}...`)
        .join('\n')}\n\n`;
    }

    if (codeResults.length > 0) {
      response += `💻 **Code references:**\n${codeResults
        .slice(0, 3)
        .map((r) => `- \`${r.file}:${r.line}\``)
        .join('\n')}`;
    }

    if (!response) {
      response =
        "I couldn't find specific information about that. Try asking about:\n- Specific files or functions\n- How to do something\n- Where something is defined";
    }

    await callback?.({ text: response.trim() });
    return { success: true, values: { docResults, codeResults } };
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
