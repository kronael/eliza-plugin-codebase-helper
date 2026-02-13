# eliza-plugin-evangelist

ElizaOS plugin for AI code evangelism. Runs deep research sessions via Claude
Code CLI, builds institutional knowledge as YAML facts, and answers questions
from accumulated knowledge.

## Installation

```bash
bun add github:kronael/eliza-plugin-evangelist
```

Requires Claude Code CLI:
```bash
bun install -g @anthropic-ai/claude-code
claude login
```

## Prerequisites

- Bun runtime (uses `Bun.spawn`, not `child_process`)
- Claude Code CLI authenticated (`claude login`)
- `ANTHROPIC_API_KEY` in environment

## Usage

Add to character file:

```json
{
  "plugins": ["eliza-plugin-evangelist"],
  "settings": {
    "codebase": {
      "rootPath": "/srv/data/mybot/codebase"
    },
    "research": {
      "focus": "Marinade Finance",
      "githubOrg": "marinade-finance",
      "relatedProjects": [
        {"name": "Liquid Staking", "repos": ["liquid-staking-program"]}
      ],
      "websites": ["https://docs.marinade.finance"],
      "documentation": ["https://docs.marinade.finance/developers"]
    }
  }
}
```

## How Research Works

1. **Trigger**: LLM outputs `RESEARCH_NEEDED` action when knowledge gap detected
2. **Queue**: Request added to in-memory queue with conversation context
3. **Poll**: ResearchService polls queue every 5s, processes pending requests
4. **Execute**: Claude Code CLI (Opus) invoked with read-only tools + web search
5. **Parse**: Output parsed into findings, answer, sources
6. **Verify**: Two-phase fact verification via Sonnet:
   - Phase 1 (disproval): gather counter-evidence for each finding
   - Phase 2 (assessment): evaluate findings against disproval evidence
   - Rejected findings are dropped; only stats saved in YAML headers
7. **Store**: Verified findings saved to `facts/research/<topic>.yml`
8. **Respond**: Bot generates response from findings and sends to user

Research runs in background. User gets progress updates at ~7min and ~15min.
18 minute timeout per request, 120s per verification batch.

### Research Question Extraction

The LLM that decides to research also formulates the question via
`<research_question>` XML field. This prevents "yes" becoming the research
query when user confirms a suggestion.

When no structured `research_question` is returned, the plugin performs a
single LLM rewrite step that outputs either:
- `QUESTION: ...` (queue research)
- `NEEDS_CLARIFICATION: ...` (ask user for missing detail)

This replaces fragile string-only detectors for meta/vague follow-ups.

### Allowed Tools

Research has restricted tool access (security):
- Read, Glob, Grep, WebSearch, WebFetch
- Write only to `*/CLAUDE.md` (institutional knowledge)
- Bash limited to: ls, find, tree, head, tail, wc, cat, file, stat, git, curl, wget
- NO Edit, npm, bun (prevents code execution)

## Facts System

YAML-based knowledge store in `facts/` directory. Git-trackable, loaded at
startup, searchable via embeddings. Facts are verified via two-phase
disproval/assessment before saving. Three-tier confidence when loading:
primary (>=90%), context (70-90%), weak (40-70%).

### Structure

```yaml
# facts/research/liquid-staking.yml
topic: liquid staking
researched_at: 2024-01-15T10:30:00Z
verification:
  verified_at: 2024-01-15T10:32:15Z
  model: sonnet
  status: verified
  confidence: high
  verified_count: 8
  rejected_count: 2
  notes: |-
    Verified 8/10 findings against codebase.
    Rejected 2 claims (no supporting code found).
findings:
  - "mSOL is the liquid staking token representing staked SOL"
  - "Stake accounts are delegated to validators selected by the algorithm"
```

Facts are loaded as summaries (~8-12 lines per fact) for efficiency.
The bot reads full facts on demand using the path reference in summaries.

### Seed Facts

Add manual facts to `facts/` before research:

```yaml
# facts/basics.yml
- finding: "The SDK provides createClient() in src/client.ts"
  topic: sdk
  source: manual
```

### API Facts

For projects with public APIs, create fact files documenting endpoints:

```yaml
# facts/api-reference.yml
topic: API endpoints
content: |
  Base URL: https://api.example.com

  GET /users - List users with pagination
  GET /users/{id} - Get user by ID

  Query params: limit, offset, sort
```

The bot can then answer questions about API usage, parameters, and responses.

## Configuration

| Setting | Purpose |
|---------|---------|
| `codebase.rootPath` | Local search directory |
| `research.focus` | Context label for prompts |
| `research.githubOrg` | GitHub org for cloning |
| `research.relatedProjects` | Projects with name/repos/description |
| `research.websites` | URLs for web research |
| `research.documentation` | Documentation URLs |
| `research.externalKeywords` | Terms triggering research |
| `research.conversationHistoryCount` | Messages to include (default: 15) |
| `research.conversationHistoryMaxChars` | Context char limit (default: 2000) |
| `research.enableFactVerification` | Verify facts before saving (default: true) |
| `research.verificationBatchSize` | Facts per verification batch (default: 10) |
| `research.knowledgeGapThreshold` | Primary tier threshold (default: 0.9) |
| `research.contextSimilarityThreshold` | Context tier threshold (default: 0.7) |
| `restrictToSessions` | Require "I need help" to respond |
| `masterUsers` | Usernames for admin notifications |

## Environment Variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `ANTHROPIC_API_KEY` | required | Claude Code authentication |
| `CODEBASE_DIR` | `${PREFIX}/data/codebase` | Persistent git clones |
| `PREFIX` | none | Base path prefix |

## Services

| Service | Type | Purpose |
|---------|------|---------|
| ResearchService | `research_processor` | Background Claude Code research |
| FactsService | `facts` | YAML knowledge with semantic search |
| CodebaseService | `codebase` | Local ripgrep code search |
| ConversationLoggerService | `conversation_logger` | JSONL chat logs |
| FeedbackService | `feedback` | Telegram reaction buttons |
| HelpSessionManager | `help_session_manager` | Session-gated responses |

## HTTP Routes

| Route | Method | Description |
|-------|--------|-------------|
| `/evangelist/stats` | GET | Conversation stats |
| `/evangelist/recent` | GET | Recent conversations (?limit=N) |
| `/evangelist/search` | GET | Search conversations (?q=term) |
| `/evangelist/dashboard` | GET | HTML dashboard |

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Research not starting | Check `which claude`, run `claude login` |
| Auth errors | Run `claude login` to refresh OAuth |
| "yes" becomes research question | Add `<research_question>` to character prompt |
| No facts found | Check `facts/` directory, run research first |
| Timeout (18min) | Question too broad, be more specific |

## License

MIT
