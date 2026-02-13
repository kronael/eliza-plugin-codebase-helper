# Plugin Evangelist

## Project Layout

- `src/` - TypeScript source (services, actions, providers, evaluators)
- `facts/` - YAML knowledge store (git-tracked, loaded at startup)
- `logs/conversations/` - daily JSONL files (not git-tracked)
- `characters/` - example character config
- `public/` - dashboard HTML served by routes
- `dist/` - build output (tsup)

## Gotchas

- Research uses `Bun.spawn` not `child_process` - Bun runtime required
- FactsService reads from `process.cwd()/facts/` not character rootPath
- ConversationLogger writes to `process.cwd()/logs/conversations/`
- Research saves to `facts/research/<topic>.yml` overwriting per-topic
- FeedbackService only works with Telegram (registers on telegraf bot)
- npm/bun intentionally removed from allowed Claude Code tools (RCE risk)
- Write only allowed to `*/CLAUDE.md` for institutional knowledge
- Research timeout is 18min (TIMEOUT constant), verification batch timeout 120s
- Two-phase verification: Opus researches, Sonnet cross-checks (disproval + assessment)
- Rejected findings are dropped entirely, only stats saved in YAML headers
- Auto-triggered GENERAL topic follow-ups are silently dropped
- isFollowUpRelevant uses originalMessageId tracking + keyword overlap
- HelpSessionManager serviceType is `help_session_manager`
- Routes use `/evangelist/` prefix
- POLL_INTERVAL is 5s - uses `processing` flag to prevent overlap
- Admin cache for Telegram is per-chat, TTL 60s

## Build

```bash
bun run build    # tsup
bun run dev      # tsup --watch
bun run lint     # prettier --check
npm publish      # Publish to npm
```

## Standalone Build

This package builds standalone (not requiring monorepo context):
- tsconfig.json is self-contained (no parent extends)
- @elizaos/core and @elizaos/plugin-claude-code as peerDependencies
- Dev deps include @types/bun and @types/node for type checking
- For local dev, link plugin-claude-code: `bun link @elizaos/plugin-claude-code`

## NEVER

- NEVER allow Edit/Write tools in research (only Read/Glob/Grep + limited Bash)
- NEVER send raw research output to users (always rewrite via generateText)
- NEVER store facts in database (file-based YAML only, git-trackable)
