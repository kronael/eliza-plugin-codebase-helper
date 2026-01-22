# Plan: Internal Dashboard

## Goal

Expose research docs, analytics, and operational data through the plugin's
HTTP routes. Research files (`docs/research/`) are internal-only, never shown
to bot users.

## Existing Routes

- `GET /codebase-helper/stats` - conversation stats
- `GET /codebase-helper/recent` - recent conversations
- `GET /codebase-helper/search` - search conversations
- `GET /codebase-helper/dashboard` - (TBD)

## Planned Routes

### Research

- `GET /codebase-helper/research` - list research docs (filename, date, size)
- `GET /codebase-helper/research/:slug` - render research doc as HTML/JSON

### Analytics (from Kapa.ai pattern)

- `GET /codebase-helper/analytics/gaps` - unanswered questions, failed searches
- `GET /codebase-helper/analytics/topics` - most-asked topics, trending
- `GET /codebase-helper/analytics/facts` - fact citation frequency, staleness

### Operations

- `GET /codebase-helper/ops/research-queue` - pending/active research sessions
- `GET /codebase-helper/ops/repos` - cloned repos, last updated, size
- `GET /codebase-helper/ops/facts` - all facts, categories, source files

## Implementation

1. Research route: read `docs/research/*.md`, parse frontmatter, serve
2. Analytics: track in ConversationLogger (question text, search terms,
   found/not-found, fact IDs cited, user reactions)
3. Ops: query ResearchService and FactsService for live state
4. Frontend: minimal HTML dashboard served from `/codebase-helper/dashboard`
   (Preact or plain HTML + fetch, bundled in dist/)

## Access Control

- All routes behind `public: false` (requires API key)
- Research docs never injected into bot prompts
- Dashboard is for Project team only

## Priority Order

1. Research listing route (serves existing docs)
2. Ops routes (repos, facts, research queue)
3. Analytics tracking (log questions + outcomes)
4. Analytics routes (gaps, topics, facts)
5. Dashboard HTML frontend
