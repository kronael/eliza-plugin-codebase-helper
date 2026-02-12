# Changelog

## [0.5.0] - 2025-02-12

### Added
- Meta-question detection (`isMetaQuestion`) skips research on reflexive
  questions like "are you sure?" or "how do you know?"
- Vague query detection (`isVagueQuery`) blocks auto-research on pronoun-only
  queries like "tell me about it"
- Stale follow-up filtering: tracks `originalMessageId` through research
  pipeline, checks keyword overlap before sending follow-up responses
- Embedding health tracking in `FactsService` with `getEmbeddingHealth()`
- Knowledge context provider surfaces embedding model status
- `auto_knowledge_gap` added as valid research trigger type

### Changed
- Research timeout increased from 10min to 18min
- Progress updates now at ~7min and ~15min (was 2min, 5min, 8min)
- Auto-triggered GENERAL topic follow-ups are dropped silently

### Fixed
- Bot no longer researches when user questions its own answers
- Bot no longer sends stale research results after user moved on
- Embedding errors now rate-limited to one warning per 60s

## [0.3.0] - 2025-01-27

### Changed
- Renamed package from `@elizaos/plugin-evangelist` to `eliza-plugin-evangelist`
- `ResearchService` now uses `ClaudeCodeService` from eliza-plugin-claude-code for unified auth handling
- `eliza-plugin-claude-code` is now an optional peerDependency (fallback to direct CLI if unavailable)
- Auth errors show clear message: "auth expired — need to run `claude login`"
- Build uses `bun build` instead of `tsup` for simpler standalone builds
- tsconfig.json was already self-contained

### Fixed
- Auth failure notifications now properly tag admins with specific message
