# @elizaos/plugin-evangelist

ElizaOS plugin that turns a bot into a code evangelist. Researches codebases
via Claude Code, builds institutional knowledge as YAML facts, and answers
questions from accumulated knowledge. Learns from community feedback.

## Installation

```bash
bun add @elizaos/plugin-evangelist

# Requires Claude Code CLI for research
bun install -g @anthropic-ai/claude-code
```

## Prerequisites

- Node.js 23+ and [Bun](https://bun.sh)
- Claude Code CLI in PATH
- `ANTHROPIC_API_KEY` in environment

## Usage

Add to your character file:

```json
{
  "plugins": ["@elizaos/plugin-evangelist"],
  "settings": {
    "codebase": {
      "rootPath": "/srv/data/mybot/codebase",
      "includePatterns": ["**/*.ts", "**/*.md", "**/*.json"],
      "excludePatterns": ["**/node_modules/**", "**/dist/**"]
    },
    "research": {
      "focus": "My Project",
      "githubOrg": "my-org",
      "relatedProjects": [
        {"name": "Core", "repos": ["core", "sdk"]}
      ],
      "websites": [
        {"url": "https://docs.example.com", "description": "Docs"}
      ]
    },
    "restrictToSessions": false
  }
}
```

## Running

```bash
bun run build
bun run packages/cli/src/index.ts --character cfg/mybot.character.json
```

## Configuration

| Setting | Purpose |
|---------|---------|
| `codebase.rootPath` | Directory to search locally |
| `codebase.includePatterns` | Glob patterns to include |
| `codebase.excludePatterns` | Glob patterns to exclude |
| `codebase.docsPath` | Documentation directory for SEARCH_DOCS |
| `research.focus` | Context label for research prompts |
| `research.githubOrg` | GitHub org for cloning repos |
| `research.relatedProjects` | Projects with name/repos/description |
| `research.websites` | Authoritative URLs for research |
| `research.externalKeywords` | Terms that indicate external systems |
| `restrictToSessions` | Require "I need help" to respond |
| `masterRoles` | Roles with admin access |

## Seed Facts

Add YAML files to `facts/` directory:

```yaml
# facts/basics.yaml
- finding: "The SDK provides createClient() in src/client.ts"
  topic: sdk
  source: manual
```

## Environment Variables

| Variable | Default | Purpose |
|----------|---------|---------|
| `ANTHROPIC_API_KEY` | required | Claude Code authentication |
| `CODEBASE_DIR` | `./data/codebase` | Persistent git clones for research |
| `PREFIX` | none | Base path prefix (CODEBASE_DIR fallback) |

## HTTP Routes

| Route | Method | Auth | Description |
|-------|--------|------|-------------|
| `/evangelist/stats` | GET | key | Conversation stats |
| `/evangelist/recent` | GET | key | Recent conversations (?limit=N) |
| `/evangelist/search` | GET | key | Search conversations (?q=term) |
| `/evangelist/dashboard` | GET | public | HTML dashboard |

## Troubleshooting

| Issue | Check |
|-------|-------|
| Bot not responding | `restrictToSessions` - say "I need help" |
| Research not triggering | `which claude`, check `codebase.rootPath` |
| Research timeout | 30min limit, check CODEBASE_DIR writable |
| No search results | Check includePatterns/excludePatterns |
| No reaction buttons | Telegram only, needs 50+ char response |

See ARCHITECTURE.md for system design.

## License

MIT
