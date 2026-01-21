# @elizaos/plugin-codebase-helper

Discord/Telegram bot plugin for ElizaOS that provides session-based codebase assistance with auto-research.

## How It Works

```
User Question → Facts Search → Answer or Auto-Research
                    ↓
         High match (>70%) → Direct answer from facts
         Low match (<50%) → Claude Code researches → Saves findings
```

## Quick Start

```bash
bun install && bun run build
bun start --character characters/codebase-helper.character.json
```

## Configuration

```json
{
  "settings": {
    "codebase": {
      "rootPath": "/path/to/your/project"
    },
    "research": {
      "focus": "Your Project",
      "githubOrg": "your-org",
      "relatedProjects": [{"name": "...", "repos": ["..."]}],
      "websites": [{"url": "https://...", "description": "..."}],
      "documentation": [{"url": "https://docs...", "description": "..."}],
      "externalKeywords": ["keyword1", "keyword2"]
    },
    "prompts": {
      "botName": "CodeHelper",
      "botGreeting": "You are a codebase explorer"
    },
    "restrictToSessions": true,
    "masterRoles": ["admin", "moderator"]
  }
}
```

| Setting | Purpose |
|---------|---------|
| `codebase.rootPath` | Directory to search/research |
| `research.focus` | Context label for research prompts |
| `research.githubOrg` | GitHub org for cloning repos |
| `research.websites` | Authoritative websites for research |
| `research.documentation` | Official docs URLs |
| `research.externalKeywords` | Keywords that trigger external research |
| `restrictToSessions` | Require "I need help" to start |

## Research System

Auto-triggers when knowledge gaps detected (similarity <50%).

**Tools available to Claude Code:**
- Read, Glob, Grep - local file search
- WebSearch, WebFetch - online research
- Bash (git, ls, find, tree, cat, head, tail, curl, wget) - exploration
- Write (CLAUDE.md only) - institutional knowledge

**Requirements:**
- `claude` CLI installed and in PATH
- 30 minute timeout per research
- Max 100 pending requests

**Environment:**
```bash
CODEBASE_DIR="/srv/data/codebase"  # Persistent git clones
```

## Commands

### Session Control
| Command | Description |
|---------|-------------|
| `I need help` | Start self-service session |
| `help @user` | Admin starts session for user |
| `resolved` | End session |
| `ban/unban @user` | Admin ban control |

### Code Search
| Command | Description |
|---------|-------------|
| `search for X` | Search codebase |
| `show FILE` | Read file |
| `show structure` | Directory tree |
| `search docs for X` | Search documentation |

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
    ├── sessionGuard.ts         # Response control
    └── knowledgeContext.ts     # Facts injection
```

## Monitoring

**Dashboard:** `http://localhost:3000/codebase-helper/dashboard`

**Logs:**
- `[research]` - research queue activity
- `[facts]` - facts loading/search
- `logs/conversations/` - chat logs (JSONL)

## Troubleshooting

| Issue | Check |
|-------|-------|
| Bot not responding | `restrictToSessions` - say "I need help" |
| Research not triggering | `which claude`, check `codebase.rootPath` |
| Research timeout | Default 30min, check CODEBASE_DIR writable |
| No search results | Check `includePatterns`, `excludePatterns` |

## License

MIT
