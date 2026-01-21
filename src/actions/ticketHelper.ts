import type {
  Action,
  ActionResult,
  HandlerCallback,
  IAgentRuntime,
  Memory,
  State,
} from '@elizaos/core';
import { CodebaseService } from '../services/codebaseService';

export const greetTicketAction: Action = {
  name: 'GREET_TICKET',
  description: 'Greet users when joining a new ticket channel and offer help',
  similes: ['hello', 'hi', 'hey', 'help', 'i need help', 'anyone there'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    const greetings = ['hello', 'hi', 'hey', 'help', 'anyone', 'need help', 'can someone'];
    // Check if it's a greeting or help request
    return greetings.some((g) => text.includes(g)) || text.length < 20;
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    const name = runtime.character?.name || 'Evangelist';
    const greeting = `👋 **Hi! I'm ${name}.**

I can help you explore and understand the codebase. Here's what I can do:

🔍 **Search code** - "search for handleMessage"
📄 **Read files** - "show packages/core/src/runtime.ts"
📁 **Browse structure** - "show project structure"
📚 **Search docs** - "how do I create a plugin?"

**Just ask your question in plain English!**

Examples:
- "Where is the database adapter defined?"
- "How does the action system work?"
- "Show me the types for Memory"

What can I help you with?`;

    await callback?.({ text: greeting });
    return { success: true };
  },

  examples: [
    [
      { name: 'user', content: { text: 'hi' } },
      { name: 'CodeHelper', content: { text: "👋 **Hi! I'm CodeHelper.**..." } },
    ],
  ],
};

export const summarizeTicketAction: Action = {
  name: 'SUMMARIZE_TICKET',
  description: 'Summarize what was discussed in this ticket for handoff',
  similes: ['summarize', 'summary', 'what did we discuss', 'recap', 'handoff'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return ['summarize', 'summary', 'recap', 'handoff', 'what did we'].some((t) =>
      text.includes(t)
    );
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    // Get conversation history from state if available
    const recentMessages =
      (state?.recentMessages as Array<{ content: string; role: string }>) || [];

    if (recentMessages.length === 0) {
      await callback?.({
        text: "I don't have conversation history to summarize. You can use `/stats` to see recent activity across all channels.",
      });
      return { success: true, values: { summary: null } };
    }

    // Extract key topics discussed
    const userMessages = recentMessages
      .filter((m) => m.role === 'user')
      .map((m) => m.content)
      .slice(-10);

    const topics = userMessages.join(' ').toLowerCase();

    // Identify what was searched/discussed
    const searchTerms: string[] = [];
    const mentionedFiles: string[] = [];

    // Extract search terms
    const searchMatches = topics.match(
      /(?:search|find|where|look for)\s+(?:for\s+)?["']?(\w+)["']?/gi
    );
    if (searchMatches) {
      searchTerms.push(
        ...searchMatches.map((m) => m.replace(/search|find|where|look for|for/gi, '').trim())
      );
    }

    // Extract file paths
    const fileMatches = topics.match(/packages\/[\w\-./]+|src\/[\w\-./]+/g);
    if (fileMatches) {
      mentionedFiles.push(...fileMatches);
    }

    const summary = `📋 **Ticket Summary**

**Questions asked:** ${userMessages.length}
${searchTerms.length > 0 ? `**Searched for:** ${searchTerms.slice(0, 5).join(', ')}` : ''}
${
  mentionedFiles.length > 0
    ? `**Files discussed:** \n${mentionedFiles
        .slice(0, 5)
        .map((f) => `- ${f}`)
        .join('\n')}`
    : ''
}

**Recent questions:**
${userMessages
  .slice(-5)
  .map((q, i) => `${i + 1}. ${q.slice(0, 60)}${q.length > 60 ? '...' : ''}`)
  .join('\n')}

*Use this summary for handoff or documentation.*`;

    await callback?.({ text: summary });
    return {
      success: true,
      values: { searchTerms, mentionedFiles, questionCount: userMessages.length },
    };
  },

  examples: [
    [
      { name: 'user', content: { text: 'can you summarize what we discussed?' } },
      {
        name: 'CodeHelper',
        content: { text: '📋 **Ticket Summary**\n\n**Questions asked:** 5...' },
      },
    ],
  ],
};

export const escalateAction: Action = {
  name: 'ESCALATE',
  description: 'Acknowledge when a question is beyond the bot capabilities and needs human help',
  similes: ['i dont know', 'not sure', 'need a human', 'escalate', 'talk to someone'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return ['human', 'person', 'escalate', 'real person', 'talk to', 'developer'].some((t) =>
      text.includes(t)
    );
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    await callback?.({
      text: `🙋 **Need human help?**

I'm a code browsing assistant - I can search and read the codebase, but I can't:
- Make code changes
- Debug runtime issues
- Access private/production systems
- Make decisions about implementation

**To get human help:**
1. Mention @developer or @maintainer in this channel
2. Describe what you've already found/tried
3. Include any error messages or specific files

I'll stay here to help search for more info if needed!`,
    });
    return { success: true };
  },

  examples: [
    [
      { name: 'user', content: { text: 'I need to talk to a real person' } },
      {
        name: 'CodeHelper',
        content: { text: "🙋 **Need human help?**\n\nI'm a code browsing assistant..." },
      },
    ],
  ],
};

export const quickLinksAction: Action = {
  name: 'QUICK_LINKS',
  description: 'Provide quick links to common resources',
  similes: ['links', 'resources', 'documentation', 'docs', 'readme', 'getting started'],

  validate: async (runtime: IAgentRuntime, message: Memory): Promise<boolean> => {
    const text = (message.content?.text || '').toLowerCase();
    return [
      'links',
      'resources',
      'readme',
      'getting started',
      'docs link',
      'documentation link',
    ].some((t) => text.includes(t));
  },

  handler: async (
    runtime: IAgentRuntime,
    message: Memory,
    state?: State,
    options?: Record<string, unknown>,
    callback?: HandlerCallback
  ): Promise<ActionResult> => {
    await callback?.({
      text: `📌 **Quick Links**

**Documentation:**
- [ElizaOS Docs](https://docs.elizaos.ai)
- README.md - Project overview
- CONTRIBUTING.md - How to contribute
- ARCHITECTURE.md - System design

**Key Files:**
- \`packages/core/src/runtime.ts\` - Main runtime
- \`packages/core/src/types/\` - Type definitions
- \`packages/plugin-bootstrap/\` - Default actions

**This Project:**
- \`docs/PLUGIN_DEVELOPMENT.md\` - Plugin guide
- \`docs/CLI.md\` - CLI reference
- \`docs/API.md\` - API reference

Want me to show any of these files?`,
    });
    return { success: true };
  },

  examples: [
    [
      { name: 'user', content: { text: 'show me the documentation links' } },
      { name: 'CodeHelper', content: { text: '📌 **Quick Links**...' } },
    ],
  ],
};
