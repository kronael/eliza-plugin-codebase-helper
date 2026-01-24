# Architecture

## Overview

```
User Message
     |
     v
+------------------+     +-------------------+     +-----------------+
| sessionGuard     |---->| knowledgeContext   |---->| Action Router   |
| (provider)       |     | (provider)        |     | (LLM decides)   |
+------------------+     +-------------------+     +-----------------+
                                |                         |
                          FactsService              SEARCH_CODE
                          (semantic search)         SEARCH_DOCS
                                |                   SHOW_STRUCTURE
                                v                   READ_FILE
                     +--------------------+         RESEARCH_NEEDED
                     | Two-tier results   |              |
                     | Primary (>70%)     |              v
                     | Context (40-70%)   |    +------------------+
                     +--------------------+    | ResearchService  |
                                               | (Claude Code)    |
                                               +------------------+
                                                        |
                                                        v
                                               +------------------+
                                               | FactsService     |
                                               | (save YAML)      |
                                               +------------------+
```

## Components

### Services

| Service | Key | Purpose |
|---------|-----|---------|
| CodebaseService | `codebase` | File search/read in rootPath |
| ResearchService | `research_processor` | Claude Code research queue |
| FactsService | `facts` | YAML-based knowledge store with embeddings |
| ConversationLoggerService | `conversation_logger` | JSONL interaction logs |
| FeedbackService | `feedback` | Telegram reaction buttons |
| HelpSessionManager | `help_session_manager` | Session lifecycle + bans |
| KnowledgeDiscoveryService | `knowledge_discovery` | Background repo/URL indexing |

### Actions

| Action | Trigger | Description |
|--------|---------|-------------|
| SEARCH_CODE | "find", "where", "grep" | Grep search in rootPath |
| READ_FILE | "show", "read" | Read specific file with line range |
| SHOW_STRUCTURE | "structure", "tree" | Directory tree (3 levels) |
| SEARCH_DOCS | "docs", "how to" | Search docsPath markdown files |
| RESEARCH_NEEDED | Auto (<70% facts) or explicit | Spawn Claude Code |
| REQUEST_HELP | "I need help" | Start self-service session |
| VIEW_STATS | admin command | Show conversation analytics |

### Providers

| Provider | Purpose |
|----------|---------|
| sessionGuard | Controls response based on session state |
| knowledgeContext | Injects relevant facts into LLM prompt |
| codebaseContext | Adds capability description |

### Evaluators

| Evaluator | Purpose |
|-----------|---------|
| conversationTracker | Logs all interactions, sends feedback buttons |

## Data Flow

### Question -> Answer (Facts Hit)

```
1. sessionGuard checks access (banned? session? restricted mode?)
2. knowledgeContext searches FactsService:
   - Generate query embedding
   - Cosine similarity against all facts
   - Split: primary (>70%) and context (40-70%)
3. LLM generates answer using injected facts
4. conversationTracker logs entry to JSONL
5. FeedbackService attaches reaction buttons (Telegram only)
```

### Question -> Answer (Knowledge Gap)

```
1. knowledgeContext returns "Knowledge Gap" status
2. researchNeeded.validate() returns true (best fact <70%)
3. ResearchService.queueRequest() adds to queue
4. LLM sends "researching..." message to user
5. Poll loop picks up request (every 1s):
   a. Build prompt with conversation context
   b. Spawn: claude -p <prompt> --allowedTools <tools>
   c. Parse structured output (COMPREHENSIVE/ANSWER/SOURCES)
   d. Extract findings, save via FactsService.saveFact()
   e. Hot-reload facts into memory
6. generateAndSendResponse() rewrites findings in bot personality
7. Send response to original room via client service
```

### Feedback -> Fact Save

```
1. User clicks reaction button on Telegram message
2. FeedbackService receives callback_query
3. Regular reaction: log feedback entry via ConversationLogger
4. Admin clicks checkmark:
   a. Verify admin via getChatAdministrators (cached 60s)
   b. Retrieve original entry by UUID
   c. Save response text as fact via FactsService
```

## State Management

### Research Request Lifecycle

```
pending -> in_progress -> completed
                       -> failed
```

- Queue stored in runtime cache (`research_queue`)
- Completed/failed requests cleaned after 24h
- Max 100 pending requests
- 30 minute timeout per research
- Deduplication by normalized question text

### Help Session Lifecycle

```
(no session) -> active -> resolved
                       -> stopped
```

- Keyed by `channelId:userId`
- Persisted to runtime cache
- Auto-expired after 24h on restart
- Masters can start/stop sessions for others

### Facts Loading

```
Startup:
  facts/*.yml -> parse YAML -> extract findings -> memory cache

First query:
  Generate embeddings in batches of 10

Research completion:
  Save to facts/research/<topic>.yml -> hot-reload into cache
```

## External Systems

### Claude Code CLI

Spawned as subprocess for research. Sandboxed with restricted tools:

**Allowed:** Read, Glob, Grep, WebSearch, WebFetch,
Write(*/CLAUDE.md), Bash(ls,find,tree,head,tail,wc,cat,file,stat,git,curl,wget)

**Denied:** Edit, NotebookEdit

Writes only to `*/CLAUDE.md` for institutional knowledge. Cannot modify
source files or execute arbitrary code (npm/bun removed from allowed tools).

### Telegram Bot API

- FeedbackService registers `callback_query` handler on Telegram bot
- Uses `getChatAdministrators` for admin checks (cached 60s)
- Sends inline keyboard buttons for reactions

### ElizaOS Runtime

- `runtime.getCache/setCache` - queue and session persistence
- `runtime.useModel(TEXT_EMBEDDING)` - fact embeddings
- `runtime.generateText()` - research response rewriting
- `runtime.getMemories()` - conversation context for research
- `runtime.createMemory()` - knowledge discovery storage
- `runtime.registerTaskWorker()` - periodic discovery refresh

## File Layout

```
src/
  index.ts                        # Plugin registration
  routes.ts                       # HTTP API (4 routes)
  types/
    index.ts                      # Codebase, Session, Logger types
    research.ts                   # Research request/result types
  services/
    codebaseService.ts            # File walk, grep, read, structure
    researchService.ts            # Claude Code spawn, queue, response
    factsService.ts               # YAML load, embed, search, save
    conversationLogger.ts         # JSONL logging, stats, search
    feedbackService.ts            # Telegram reactions, admin check
    helpSessionManager.ts         # Session CRUD, bans, roles
    knowledgeDiscoveryService.ts  # Background repo/URL discovery
  actions/
    searchCode.ts                 # SEARCH_CODE
    readFile.ts                   # READ_FILE
    showStructure.ts              # SHOW_STRUCTURE
    searchDocs.ts                 # SEARCH_DOCS
    researchNeeded.ts             # RESEARCH_NEEDED (auto-trigger)
    handleForward.ts              # Message forwarding, ASK_ABOUT
    helpSession.ts                # Session commands (7 actions)
    ticketHelper.ts               # Ticket greet/summarize/escalate
    viewStats.ts                  # VIEW_STATS, VIEW_RECENT
  providers/
    codebaseContext.ts            # Capability context injection
    knowledgeContext.ts           # Two-tier facts injection
    sessionGuard.ts               # Access control provider
  evaluators/
    conversationTracker.ts        # Post-interaction logging
  utils/
    research_utils.ts             # Queue helper, topic extraction

facts/                            # Knowledge store (git-tracked)
  research/                       # Auto-generated by research
logs/conversations/               # Daily JSONL files
characters/                       # Example character config
public/                           # Dashboard HTML
```

## Constants

### Research

| Constant | Value | Location |
|----------|-------|----------|
| POLL_INTERVAL | 1000ms | researchService |
| TIMEOUT | 1800000ms (30min) | researchService |
| MAX_QUEUE | 100 | researchService |
| MAX_QUESTION | 5000 chars | researchService |
| MIN_FINDING_LENGTH | 20 chars | researchService |

### Facts

| Constant | Value | Location |
|----------|-------|----------|
| MIN_FACT_LENGTH | 10 | factsService |
| MAX_FACT_LENGTH | 2000 | factsService |
| EMBEDDING_BATCH_SIZE | 10 | factsService |
| HIGH_SIMILARITY | 0.7 | knowledgeContext |
| LOW_SIMILARITY | 0.4 | knowledgeContext |
| MAX_PRIMARY | 3 | knowledgeContext |
| MAX_CONTEXT | 5 | knowledgeContext |

### Feedback

| Constant | Value | Location |
|----------|-------|----------|
| MIN_RESPONSE_LENGTH | 50 | feedbackService |
| ADMIN_CACHE_TTL_MS | 60000 | feedbackService |
| SUBSTANTIVE_ACTIONS | REPLY, SEARCH_CODE, RESEARCH_NEEDED | feedbackService |

## Log Prefixes

| Prefix | Component |
|--------|-----------|
| `[facts]` | FactsService |
| `[knowledge]` | knowledgeContext provider |
| `[research]` | ResearchService + researchNeeded |
| `[feedback]` | FeedbackService |
| `plugin:evangelist` | Message event handler |
