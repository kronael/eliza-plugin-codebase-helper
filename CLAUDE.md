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
- Research timeout is 30min (TIMEOUT constant)
- HelpSessionManager serviceType is `help_session_manager`
- Routes use `/evangelist/` prefix
- POLL_INTERVAL is 1s - uses `processing` flag to prevent overlap
- Admin cache for Telegram is per-chat, TTL 60s

## Build

```bash
bun run build    # tsup
bun run dev      # tsup --watch
bun run lint     # prettier --check
```

## NEVER

- NEVER allow Edit/Write tools in research (only Read/Glob/Grep + limited Bash)
- NEVER send raw research output to users (always rewrite via generateText)
- NEVER store facts in database (file-based YAML only, git-trackable)
