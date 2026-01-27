# Changelog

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
