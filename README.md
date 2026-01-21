# @elizaos/plugin-codebase-helper

A Discord bot plugin for ElizaOS that provides controlled, session-based codebase assistance.

**Status**: Ready for npm publishing

## What It Does

CodeHelper is a Discord bot that helps developers explore and understand codebases through natural conversation. Unlike typical bots that respond to everyone, CodeHelper uses a **session-based model** where administrators control who receives help and when.

### Key Features

- **Session-Based Help** - Users request help, admins can also start sessions for others
- **Self-Service Mode** - Users say "I need help" to start their own session
- **Ban System** - Admins can ban/unban abusive users
- **Persistent Sessions** - Sessions survive bot restarts (stored in database)
- **Codebase Search** - Search code, files, and documentation
- **File Reading** - Display file contents with line numbers
- **Conversation Tracking** - Log and analyze all interactions
- **Web Dashboard** - Monitor activity in real-time
- **Ticket System Ready** - Works with Discord ticket bots
- **Forwarded Questions** - Handle questions forwarded from other channels
- **Knowledge Research System** - Auto-triggers deep research when knowledge gaps are detected
- **Claude Code Integration** - Background research using Claude Code for comprehensive answers

---

## Knowledge Research System

The plugin includes an intelligent knowledge system that builds understanding over time.

```
┌─────────────────────────────────────────────────────────────┐
│                    KNOWLEDGE FLOW                            │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  1. User asks question                                      │
│     User: "How do plugins work?"                            │
│                                                              │
│  2. Knowledge provider searches facts                       │
│     → Similarity score: 45% (below 50% threshold)           │
│     → Knowledge gap detected                                │
│                                                              │
│  3. Agent queues research request                           │
│     Bot: "I need to research this more thoroughly..."       │
│                                                              │
│  4. ResearchService processes queue (background)            │
│     → Spawns Claude Code with research prompt               │
│     → Explores codebase, reads files, web search            │
│     → Returns two-part result                               │
│                                                              │
│  5. Results stored                                          │
│     → COMPREHENSIVE: Full findings → stored in facts        │
│     → ANSWER: Concise response → used for reply             │
│                                                              │
│  6. Next time same topic asked                              │
│     → Facts found with high similarity                      │
│     → Immediate answer from knowledge                       │
│                                                              │
└─────────────────────────────────────────────────────────────┘
```

### Research Triggers

| Trigger | Condition | Description |
|---------|-----------|-------------|
| `low_similarity` | Similarity < 50% | Auto-triggered when knowledge search returns poor matches |
| `explicit` | User/agent request | Agent explicitly calls RESEARCH_NEEDED action |
| `follow_up` | Previous research | Additional research on an existing topic |

### Research Configuration

The research system runs automatically. Configure via character settings:

```json
{
  "settings": {
    "codebase": {
      "rootPath": "/path/to/your/project"
    },
    "research": {
      "focus": "Your Project Name",
      "description": "Brief description of the project ecosystem",
      "githubOrg": "your-github-org",
      "relatedProjects": [
        {
          "name": "Project A",
          "description": "Main application",
          "repos": ["repo-name-a"]
        }
      ],
      "additionalContext": [
        "Related systems or integrations",
        "Key technical areas"
      ]
    }
  }
}
```

**CODEBASE_DIR Configuration:**

Research stores git clones persistently for reuse across sessions:

```bash
# Priority chain for codebase directory:
CODEBASE_DIR env var → PREFIX/data/codebase → ./data/codebase

# Examples:
export CODEBASE_DIR="/srv/research/repos"  # Explicit path
export PREFIX="/srv"                       # Uses /srv/data/codebase
# (no env vars)                            # Uses ./data/codebase
```

This ensures cloned repositories persist and can be reused in future research sessions.

**Requirements:**
- Claude Code CLI (`claude`) must be installed and in PATH
- Processes pending research requests at 1 second intervals
- 30 minute timeout per research request (allows deep exploration of multiple repos)
- Maximum 100 pending requests in queue
- Progress updates sent at 2, 5, 10, and 15 minutes during long research sessions

### Research Methodology

The research service follows a **validation-first approach** to ensure quality:

**Step 0: Validate Understanding** (CRITICAL)
- If the question mentions unfamiliar products or features, research stops first
- Uses WebSearch to understand concepts before diving into code
- Verifies repository names exist before attempting to clone
- Prevents wasting time on wrong repos or incorrect assumptions

**Why This Matters:**
- Example: "developer bonds" → Search "developer bonds documentation" first
- Discovers it's a separate product with its own repository
- Finds the correct repo name before cloning
- Avoids 30 minutes exploring the wrong codebase

**Research Flow:**
1. **Validate** → Understand the question via web search if needed
2. **Search** → Use Glob/Grep to find relevant files in existing clones
3. **Clone** → Only clone new repos after confirming they exist
4. **Read** → Read 3-5 most relevant files completely
5. **Verify** → Cross-reference between files for accuracy
6. **Document** → Update repo's CLAUDE.md with findings

**Progress Updates:**
Long research sessions provide staged updates:
- 2 minutes: "Still researching, diving deep..."
- 5 minutes: "Deep dive in progress, reading documentation..."
- 10 minutes: "Comprehensive analysis, cross-referencing files..."
- 15 minutes: "Finalizing findings and compiling report..."

**Institutional Knowledge:**
Research can write to CLAUDE.md files in cloned repositories to maintain context across sessions. This builds cumulative knowledge over time.

### Research Cache Keys

| Cache Key | Data | Description |
|-----------|------|-------------|
| `research_queue` | `ResearchRequest[]` | Pending/completed research requests |

---

## How It Works

```
┌─────────────────────────────────────────────────────────────┐
│                    SELF-SERVICE WORKFLOW                     │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  1. User asks for help                                      │
│     User: "I need help with the plugin system"              │
│     Bot: ✅ Help session started! What can I help with?     │
│                                                              │
│  2. Bot responds to the user's questions                    │
│     User: "where are plugins defined?"                      │
│     Bot: Found in packages/core/src/types/plugin.ts...      │
│                                                              │
│  3. User resolves their issue                               │
│     User: "resolved, thanks!"                               │
│     Bot: ✅ Session ended. Glad I could help!               │
│                                                              │
│  4. Bot stops responding until user asks for help again     │
│                                                              │
└─────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────┐
│                    ADMIN-CONTROLLED WORKFLOW                 │
├─────────────────────────────────────────────────────────────┤
│                                                              │
│  1. Admin starts session for a user                         │
│     Admin: "help @user with plugins"                        │
│     Bot: ✅ Help session started for @user                  │
│                                                              │
│  2. Admin can ban abusive users                             │
│     Admin: "ban @spammer"                                   │
│     Bot: 🚫 User banned                                     │
│                                                              │
│  3. Admin can unban users                                   │
│     Admin: "unban @user"                                    │
│     Bot: ✅ User unbanned                                   │
│                                                              │
└─────────────────────────────────────────────────────────────┘
```

---

## Installation

### 1. Add to your ElizaOS project

```bash
# The plugin is part of the eliza monorepo
cd packages/plugin-codebase-helper
bun install
bun run build
```

### 2. Create a Discord Bot

1. Go to [Discord Developer Portal](https://discord.com/developers/applications)
2. Create a new application
3. Go to **Bot** section → **Add Bot**
4. Enable **Message Content Intent** (required)
5. Copy the **Bot Token** and **Application ID**

### 3. Configure Environment

```bash
# .env
DISCORD_APPLICATION_ID=your_application_id
DISCORD_API_TOKEN=your_bot_token

# Optional: Model provider
OPENAI_API_KEY=your_openai_key
```

### 4. Configure Character

Create a character file with the plugin enabled:

```json
{
  "name": "CodeHelper",
  "plugins": ["plugin-codebase-helper"],
  "settings": {
    "codebase": {
      "rootPath": "/path/to/your/project"
    },
    "restrictToSessions": true,
    "masterRoles": ["admin", "moderator"]
  }
}
```

```bash
bun start --character your-character.json
```

### 5. Invite Bot to Server

```
https://discord.com/api/oauth2/authorize?client_id=YOUR_APP_ID&permissions=68608&scope=bot
```

Required permissions:
- Read Messages/View Channels
- Send Messages
- Read Message History

---

## Configuration

### Character Settings

```json
{
  "settings": {
    "codebase": {
      "rootPath": "/path/to/your/project",
      "docsPath": "/path/to/your/project/docs",
      "includePatterns": ["**/*.ts", "**/*.tsx", "**/*.md", "**/*.json"],
      "excludePatterns": ["**/node_modules/**", "**/dist/**", "**/.git/**"]
    },
    "restrictToSessions": true,
    "masterRoles": ["admin", "moderator", "developer"],
    "masterUsers": ["specific-user-id"]
  }
}
```

| Setting | Type | Default | Description |
|---------|------|---------|-------------|
| `codebase.rootPath` | string | `process.cwd()` | Root directory to search |
| `codebase.docsPath` | string | `<rootPath>/docs` | Documentation directory |
| `codebase.includePatterns` | string[] | `["**/*.ts", "**/*.tsx", "**/*.md", "**/*.json"]` | File patterns to include |
| `codebase.excludePatterns` | string[] | `["**/node_modules/**", "**/dist/**", "**/.git/**"]` | Glob patterns to ignore |
| `restrictToSessions` | boolean | `false` | If true, only help users with active sessions |
| `masterRoles` | string[] | `["admin", "moderator", "developer", "maintainer"]` | Discord roles that can control the bot |
| `masterUsers` | string[] | `[]` | User IDs that can control the bot |

### Modes

**Restricted Mode** (`restrictToSessions: true`)
- Bot only responds to users with active help sessions
- Admins must explicitly start sessions
- Best for: Shared channels, controlled support

**Open Mode** (`restrictToSessions: false`)
- Bot responds to everyone
- No session management needed
- Best for: Private channels, small teams

---

## Commands

### Starting a Session (Any User)

| Command | Description | Example |
|---------|-------------|---------|
| `I need help` | Start a help session | `I need help with plugins` |
| `help me` | Start a help session | `help me please` |
| `can you help` | Start a help session | `can you help with the runtime?` |

### Admin Commands

| Command | Description | Example |
|---------|-------------|---------|
| `help @user` | Start helping a user | `help @newdev` |
| `help @user with X` | Start session with topic | `help @newdev with database setup` |
| `stop helping` / `end session` | End all sessions in channel | `stop helping` |
| `list sessions` / `active sessions` | Show active sessions | `list sessions` |
| `ban @user` | Ban user from bot | `ban @spammer` |
| `unban @user` | Restore user access | `unban @user` |
| `show stats` / `analytics` | View conversation analytics | `show stats` |
| `recent conversations` | View recent activity | `show recent questions` |

### User Commands (during active session)

| Command | Description | Example |
|---------|-------------|---------|
| `search for X` / `find X` / `where is X` | Search codebase | `search for handleMessage` |
| `show FILE` / `read FILE` | Read a file | `show packages/core/src/runtime.ts` |
| `show FILE lines N-M` | Read specific lines | `show runtime.ts lines 1-50` |
| `show structure` / `tree` | Directory tree | `show structure of packages/core` |
| `search docs for X` / `how to X` | Search documentation | `search docs for plugin development` |
| `resolved` / `fixed` / `solved` | Mark issue as fixed | `resolved, thanks!` |
| `links` / `resources` | Show quick links | `show me the documentation links` |
| `summarize` / `recap` | Summarize discussion | `can you summarize what we discussed?` |
| `need a human` / `escalate` | Request human help | `I need to talk to a developer` |

### Forwarded Questions

The bot can handle forwarded questions from other channels:

| Pattern | Description |
|---------|-------------|
| `someone asked: X` | Forward a question from another user |
| `> quoted text` | Handle quoted messages |
| `from #channel: X` | Forward from specific channel |

### Natural Language

The bot understands natural questions:

```
"How does the plugin system work?"
"Where are actions defined?"
"Can you explain the runtime?"
"What files are in the core package?"
```

---

## Architecture

```
plugin-codebase-helper/
├── src/
│   ├── index.ts                    # Plugin entry point
│   ├── routes.ts                   # Dashboard API endpoints
│   │
│   ├── services/
│   │   ├── codebaseService.ts      # File search, read, structure
│   │   ├── conversationLogger.ts   # Conversation tracking & stats
│   │   ├── helpSessionManager.ts   # Session lifecycle management
│   │   └── researchService.ts      # Claude Code research integration
│   │
│   ├── actions/
│   │   ├── searchCode.ts           # SEARCH_CODE action
│   │   ├── readFile.ts             # READ_FILE action
│   │   ├── showStructure.ts        # SHOW_STRUCTURE action
│   │   ├── searchDocs.ts           # SEARCH_DOCS action
│   │   ├── helpSession.ts          # START_HELP, STOP_HELP, RESOLVED, LIST_SESSIONS,
│   │   │                           # REQUEST_HELP, BAN_USER, UNBAN_USER
│   │   ├── viewStats.ts            # VIEW_STATS, VIEW_RECENT
│   │   ├── ticketHelper.ts         # GREET_TICKET, SUMMARIZE_TICKET, ESCALATE, QUICK_LINKS
│   │   ├── handleForward.ts        # HANDLE_FORWARD, ASK_ABOUT
│   │   └── researchNeeded.ts       # RESEARCH_NEEDED action
│   │
│   ├── providers/
│   │   ├── codebaseContext.ts      # Provides capability context
│   │   ├── sessionGuard.ts         # Controls response behavior
│   │   └── knowledgeContext.ts     # Injects knowledge from facts
│   │
│   ├── evaluators/
│   │   └── conversationTracker.ts  # Logs all conversations
│   │
│   ├── types/
│   │   ├── index.ts                # Type exports
│   │   └── research.ts             # Research types and guards
│   │
│   └── utils/
│       └── research_utils.ts       # Research queue utilities
│
├── public/
│   └── dashboard.html              # Web monitoring UI
│
└── README.md
```

### Component Roles

| Component | Service Type | Purpose |
|-----------|--------------|---------|
| `CodebaseService` | `codebase` | File operations (search, read, structure) |
| `ConversationLoggerService` | `conversation_logger` | Track and analyze conversations |
| `HelpSessionManager` | `help_session_manager` | Manage help session lifecycle |
| `ResearchService` | `research_processor` | Process research queue with Claude Code |
| `sessionGuardProvider` | Provider | Control who receives responses |
| `knowledgeContextProvider` | Provider | Inject relevant knowledge from facts |
| `conversationTrackerEvaluator` | Evaluator | Log every interaction |

---

## Monitoring

### Web Dashboard

Access the dashboard at:
```
http://localhost:3000/codebase-helper/dashboard
```

Features:
- Total queries and unique users
- Success rate and response times
- Action breakdown (which commands are used most)
- Top queries
- Recent activity feed

### API Endpoints

| Endpoint | Method | Parameters | Description |
|----------|--------|------------|-------------|
| `/codebase-helper/stats` | GET | - | Conversation statistics |
| `/codebase-helper/recent` | GET | `limit` (default: 50) | Recent conversations |
| `/codebase-helper/search` | GET | `q` (query string) | Search conversation history |
| `/codebase-helper/dashboard` | GET | - | Web dashboard (public HTML) |

Note: The server may add an `/api` prefix depending on configuration.

### Data Persistence

Sessions, history, and bans are persisted to the ElizaOS database cache:

| Cache Key | Data | Description |
|-----------|------|-------------|
| `help_sessions` | `HelpSession[]` | Active sessions (restored on restart) |
| `help_session_history` | `HelpSession[]` | Completed sessions (full history) |
| `banned_users` | `string[]` | Banned user IDs |

Sessions older than 24 hours are filtered out on startup.

### Log Files

Conversations are logged to:
```
logs/conversations/conversations-YYYY-MM-DD.jsonl
```

Each line is a JSON object:
```json
{
  "id": "uuid",
  "timestamp": "2025-01-09T10:30:00Z",
  "userId": "discord-user-id",
  "userName": "username",
  "channel": "channel-id",
  "query": "where is the runtime?",
  "action": "SEARCH_CODE",
  "response": "Found in packages/core/src/runtime.ts...",
  "success": true,
  "duration": 245
}
```

---

## Use Cases

### 1. Developer Support Channel

```
Settings: restrictToSessions: true, masterRoles: ["support", "developer"]

Flow:
- New developer asks question in #dev-help
- Support team member: "help @newdev"
- Bot assists until "resolved" or "stop helping"
```

### 2. Ticket System Integration

```
Settings: restrictToSessions: true

Flow:
- User creates ticket (new channel created)
- Moderator invites bot: "help @user"
- Bot assists throughout ticket lifecycle
- When resolved, moderator: "stop helping"
```

### 3. Open Documentation Bot

```
Settings: restrictToSessions: false

Flow:
- Bot responds to everyone in #docs-help
- No session management needed
- Good for small, trusted communities
```

### 4. Onboarding Assistant

```
Settings: restrictToSessions: true, masterRoles: ["hr", "team-lead"]

Flow:
- New hire joins
- Team lead: "help @newhire with onboarding"
- Bot guides through codebase
- After onboarding: "stop helping"
```

---

## Extending

### Custom Actions

```typescript
import type { Action, ActionResult } from '@elizaos/core';
import { CodebaseService } from './services/codebaseService';

export const myAction: Action = {
  name: 'MY_ACTION',
  description: 'Custom action',
  similes: ['my command', 'custom search'],

  validate: async (runtime, message) => {
    const text = (message.content?.text || '').toLowerCase();
    return text.includes('my keyword');
  },

  handler: async (runtime, message, state, options, callback): Promise<ActionResult> => {
    const codebase = runtime.getService<CodebaseService>('codebase');
    if (!codebase) {
      await callback?.({ text: 'Codebase service not available.' });
      return { success: false, error: 'Service not found' };
    }

    const results = await codebase.search('something');
    await callback?.({ text: `Found ${results.length} results` });
    return { success: true, values: { results } };
  }
};
```

### Custom Master Check

```typescript
import { HelpSessionManager } from './services/helpSessionManager';

// Add specific user as master at runtime
const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');
sessionManager.addMaster('user-id-123');

// Remove a master
sessionManager.removeMaster('user-id-123');

// Check if user is a master
const isMaster = sessionManager.isMaster('user-id', ['admin', 'moderator']);
```

### Ban/Unban Users Programmatically

```typescript
const sessionManager = runtime.getService<HelpSessionManager>('help_session_manager');

// Ban a user
sessionManager.banUser('user-id-123');

// Unban a user
sessionManager.unbanUser('user-id-123');

// Check if banned
const isBanned = sessionManager.isBanned('user-id-123');

// Get all banned users
const bannedList = sessionManager.getBannedUsers();
```

### Using the Research Service

```typescript
import { ResearchService } from 'plugin-codebase-helper';

// Get the research service
const research = runtime.getService<ResearchService>('research_processor');

// Queue a research request
const request = await research.queueRequest(
  'How does the plugin system work?',
  'explicit', // trigger type
  undefined,  // similarity score (optional)
  { roomId: message.roomId, entityId: message.entityId }
);

// Check for completed research
const result = await research.getCompletedResearch('How does the plugin system work?');
if (result) {
  console.log('Answer:', result.answer);
  console.log('Sources:', result.sources);
}

// Get pending count
const pending = await research.getPendingCount();
```

### Using the Plugin in Another Plugin

```typescript
import {
  CodebaseService,
  HelpSessionManager,
  ConversationLoggerService,
  ResearchService
} from 'plugin-codebase-helper';

// In your action handler
const codebase = runtime.getService<CodebaseService>('codebase');
const sessions = runtime.getService<HelpSessionManager>('help_session_manager');
const logger = runtime.getService<ConversationLoggerService>('conversation_logger');
const research = runtime.getService<ResearchService>('research_processor');
```

---

## Troubleshooting

### Bot doesn't respond

1. Check `restrictToSessions` setting - if `true`, admin must start a session first
2. Verify admin has started a session: `help @user`
3. Check bot has Message Content Intent enabled in Discord Developer Portal
4. Verify bot has Read Messages, Send Messages, and Read Message History permissions
5. Confirm the user sending commands has a master role (admin, moderator, developer, maintainer)

### Search returns no results

1. Check `codebase.rootPath` is correct and accessible
2. Verify `excludePatterns` isn't excluding your target files
3. Check `includePatterns` includes the file types you're searching
4. Try broader search terms or partial matches
5. Use `show structure` to verify the bot can see your files

### Dashboard not loading

1. Ensure the plugin is loaded (check server logs for "ConversationLogger started")
2. Check server is running on expected port
3. Verify `/codebase-helper/stats` returns JSON data
4. Check browser console for errors

### Session not starting

1. Verify the user running `help @user` has a master role
2. Check `masterRoles` in settings matches your Discord role names (case-insensitive)
3. Add user ID to `masterUsers` array as fallback
4. Check server logs for permission errors

### Files not readable

1. Verify the file path is relative to `rootPath`
2. Check file extension is in `includePatterns`
3. Ensure file isn't in an excluded directory
4. Files over 10KB are truncated - use line ranges for large files

### Research not working

1. Verify `claude` CLI is installed: `which claude`
2. Check `codebase.rootPath` is set correctly in character settings
3. Look for errors in logs: "Research failed" or "Claude Code exited"
4. Research has 30 minute timeout - allows deep exploration but complex questions still may timeout
5. Check queue isn't full (max 100 pending requests)
6. Verify research service started: look for "research service started" in logs
7. Check CODEBASE_DIR is accessible and writable
8. If research completes but answer is poor, check research.focus settings in character file
9. Watch for progress updates during long research sessions (2, 5, 10, 15 min marks)

### Knowledge not being used

1. Research must complete before knowledge is available
2. Check `research_queue` cache for completed requests
3. Facts require embedding model - ensure TEXT_EMBEDDING model is configured
4. Similarity threshold is 50% - knowledge must match well to be used

---

## License

MIT

---

## Credits

Built with [ElizaOS](https://elizaos.ai) - The Open-Source Framework for Multi-Agent AI Development
