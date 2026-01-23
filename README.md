# @elizaos/plugin-codebase-helper

ElizaOS plugin that turns your bot into a codebase assistant. Searches local
files, auto-researches knowledge gaps, and builds institutional memory.

## Features

- **Local Search** - Fast grep across files with configurable patterns
- **Auto-Research** - Claude Code explores repos when answers aren't found
- **Facts Memory** - Saves discoveries for instant future answers
- **Feedback** - Reaction buttons for rating responses; moderators save facts
- **Session Control** - Optional access control via "I need help" flow
- **Conversation Logging** - Per-entry tracking with feedback and stats
- **Multi-Platform** - Works with Discord and Telegram

## How It Works

```
User Question --> Facts Search --> Answer or Auto-Research
                      |
         High match (>70%) --> Direct answer from facts
         Low match (<50%)  --> Claude Code researches
                                    |
                              LLM rewrites findings --> Sends response
                                    |
                              Saves to facts for next time
```

Research results are never sent raw. The service generates a single
LLM-rewritten response in the bot's personality before delivering to the user.

## Installation

```bash
# Add to your ElizaOS project
bun add @elizaos/plugin-codebase-helper

# Requires Claude Code CLI for research
bun install -g @anthropic-ai/claude-code
```

## Configuration

Add to your `character.json`:

```json
{
  "plugins": ["@elizaos/plugin-codebase-helper"],
  "settings": {
    "codebase": {
      "rootPath": "/path/to/your/project",
      "includePatterns": ["**/*.ts", "**/*.md", "**/*.json"],
      "excludePatterns": ["**/node_modules/**", "**/dist/**"]
    },
    "research": {
      "focus": "Your Project",
      "githubOrg": "your-org",
      "relatedProjects": [
        {"name": "Main App", "repos": ["app", "sdk"]}
      ],
      "websites": [
        {"url": "https://docs.example.com", "description": "Docs"}
      ]
    },
    "restrictToSessions": false
  }
}
```

### Settings Reference

| Setting | Purpose |
|---------|---------|
| `codebase.rootPath` | Directory to search |
| `codebase.includePatterns` | Glob patterns to include |
| `codebase.excludePatterns` | Glob patterns to exclude |
| `research.focus` | Context label for research prompts |
| `research.githubOrg` | GitHub org for cloning repos |
| `research.websites` | Authoritative URLs for research |
| `restrictToSessions` | Require "I need help" to respond |

## Actions

The plugin provides these actions to the agent:

| Action | Trigger | Description |
|--------|---------|-------------|
| `SEARCH_CODE` | "where is", "find", "search" | Grep search in rootPath |
| `READ_FILE` | "show", "read", "display" | Read specific file |
| `RESEARCH_NEEDED` | Auto when facts <50% | Deep research via Claude Code |

## Services

| Service | Type Key | Description |
|---------|----------|-------------|
| `CodebaseService` | `codebase` | File search and read |
| `ResearchService` | `research_processor` | Claude Code research queue |
| `ConversationLoggerService` | `conversation_logger` | Per-entry logging with feedback |
| `FeedbackService` | `feedback` | Telegram reaction buttons |
| `FactsService` | `facts` | Persistent knowledge store |
| `HelpSessionManager` | `help_session` | Session lifecycle |
| `KnowledgeDiscoveryService` | `knowledge_discovery` | Background knowledge building |

### FeedbackService

Attaches inline reaction buttons to substantive Telegram responses (REPLY,
SEARCH_CODE, RESEARCH_NEEDED actions with 50+ chars).

Buttons: 👍 👎 🚀 💣 💩 ✅

- Regular reactions (👍👎🚀💣💩) log feedback entries via ConversationLogger
- The ✅ button is admin-only: saves the response as a fact (via FactsService)
- Admin status is checked via Telegram getChatAdministrators (cached 60s)

### ConversationLoggerService

Logs each bot interaction as a `ConversationEntry` to daily JSONL files.

Key methods:
- `log(entry)` - append entry, returns generated UUID
- `getById(id)` - retrieve entry by UUID (used by FeedbackService for fact saving)
- `logFeedback(entryId, reaction, userId)` - record a reaction as a FEEDBACK entry
- `getReactionCounts()` - aggregate reaction counts per entry ID
- `getRecent(limit)` - last N entries (default 50)
- `getStats()` - action breakdown, success rate, top queries
- `search(query)` - full-text search across query/response/userName

## Research System

When the bot doesn't know the answer, it spawns Claude Code to research:

**Available tools:**
- Read, Glob, Grep - local file search
- WebSearch, WebFetch - online research
- Bash (git clone, ls, find) - exploration
- Write (CLAUDE.md only) - save institutional knowledge

**Environment:**
```bash
CODEBASE_DIR="/srv/data/codebase"  # Persistent git clones
```

**Limits:**
- 30 minute timeout per research
- Max 100 pending requests

**Response delivery:**
Research results are passed through `runtime.generateText()` with the bot's
character context to produce a natural, personality-consistent response. The
raw findings are never sent directly to the user.

## Session Control

When `restrictToSessions: true`:

| Command | Who | Description |
|---------|-----|-------------|
| `I need help` | Anyone | Start self-service session |
| `help @user` | Admin | Start session for user |
| `resolved` | Anyone | End current session |
| `ban @user` | Admin | Ban user |

## Architecture

```
src/
├── services/
│   ├── codebaseService.ts        # File search, read
│   ├── researchService.ts        # Claude Code research queue + LLM response
│   ├── conversationLogger.ts     # Per-entry logging, feedback, stats
│   ├── feedbackService.ts        # Telegram reaction buttons
│   ├── factsService.ts           # Persistent knowledge store
│   ├── helpSessionManager.ts     # Session lifecycle
│   └── knowledgeDiscoveryService.ts  # Background knowledge
├── actions/
│   ├── searchCode.ts             # SEARCH_CODE
│   ├── readFile.ts               # READ_FILE
│   ├── researchNeeded.ts         # RESEARCH_NEEDED
│   ├── handleForward.ts          # Message forwarding
│   ├── helpSession.ts            # Session actions
│   ├── ticketHelper.ts           # Ticket actions
│   └── viewStats.ts              # Stats + recent
├── providers/
│   ├── codebaseContext.ts        # Capability context
│   ├── knowledgeContext.ts       # Facts injection
│   └── sessionGuard.ts          # Session access control
├── evaluators/
│   └── conversationTracker.ts    # Post-interaction tracking
└── routes.ts                     # HTTP API routes
```

## Troubleshooting

| Issue | Check |
|-------|-------|
| Bot not responding | `restrictToSessions` - say "I need help" |
| Research not triggering | `which claude`, check `codebase.rootPath` |
| Research timeout | 30min default, check CODEBASE_DIR writable |
| No search results | Check `includePatterns`, `excludePatterns` |
| No reaction buttons | Telegram only, needs 50+ char response |
| Admin-only button rejected | Check bot can call getChatAdministrators |

## License

MIT
