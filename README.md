# @elizaos/plugin-codebase-helper

ElizaOS plugin that turns your bot into a codebase assistant. Searches local
files, auto-researches knowledge gaps, and builds institutional memory.

## Features

- **Local Search** - Fast grep across files with configurable patterns
- **Auto-Research** - Claude Code explores repos when answers aren't found
- **Facts Memory** - Saves discoveries for instant future answers
- **Session Control** - Optional access control via "I need help" flow
- **Multi-Platform** - Works with Discord and Telegram

## How It Works

```
User Question → Facts Search → Answer or Auto-Research
                    ↓
         High match (>70%) → Direct answer from facts
         Low match (<50%) → Claude Code researches → Saves findings
```

## Installation

```bash
# Add to your ElizaOS project
bun add @elizaos/plugin-codebase-helper

# Requires Claude Code CLI for research
npm install -g @anthropic-ai/claude-code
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
│   ├── codebaseService.ts      # File search, read
│   ├── researchService.ts      # Claude Code research
│   └── helpSessionManager.ts   # Session lifecycle
├── actions/
│   ├── searchCode.ts           # SEARCH_CODE
│   ├── readFile.ts             # READ_FILE
│   └── researchNeeded.ts       # RESEARCH_NEEDED
└── providers/
    ├── codebaseContext.ts      # Capability context
    └── knowledgeContext.ts     # Facts injection
```

## Troubleshooting

| Issue | Check |
|-------|-------|
| Bot not responding | `restrictToSessions` - say "I need help" |
| Research not triggering | `which claude`, check `codebase.rootPath` |
| Research timeout | 30min default, check CODEBASE_DIR writable |
| No search results | Check `includePatterns`, `excludePatterns` |

## License

MIT
