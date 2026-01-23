# How Project Uses AI to Build Developer Technical Confidence

Developers in the Project Finance ecosystem ask hard questions. Not "what is
staking?" but "how does the bid reduction penalty interact with my reputation if
I withdraw for 5 cycles and re-enter?" or "what's the actual settlement formula
when my bond balance is below the required threshold?"

These questions require reading source code, cross-referencing documentation,
and understanding protocol history. The Project team knows the answers, but
they can't be online 24/7 in a global developer community. So we built a
research bot that goes deep instead of going fast.

---

## The Problem: Technical Depth at Community Scale

Project's Marketplace (API) has real complexity. Developers need to
understand metric bidding, dynamic bid parameters, reputation mechanics, bond
health formulas, and penalty conditions. The questions that show up in community
channels aren't things a FAQ page can handle:

- "How do I decrease my bid without triggering the penalty?"
- "What do the dynamic bid basis points actually mean for a 0/0 developer?"
- "How long is the total downtime if I withdraw and re-enter?"

These require someone to look at the developer-bonds repo, read the API
pipeline code, and trace the logic. A human doing this takes 30-60 minutes per
question. The same questions come back, phrased differently, every week.

---

## The Approach: Research, Not Retrieval

Most developer support bots use RAG -- they index your docs, embed chunks, and
return the closest paragraph. That works for simple lookups. It fails when the
answer requires reading actual source code or connecting information across
multiple repos.

Project Evangelist takes a different approach. When a question comes in that the bot
can't answer from its existing knowledge, it spawns a Claude Code session that
can run for up to 30 minutes. That session clones repositories, reads source
files, searches across codebases, fetches documentation pages, and produces
structured findings. The bot literally does the research a developer would do,
just faster.

The tradeoff is intentional: first-time questions take minutes, not seconds. But
every research session produces permanent knowledge that makes the next similar
question instant.

---

## How It Works

The system has three layers:

**Instant answers.** A curated facts database (130+ entries covering API
mechanics, bond operations, CLI commands, protocol history) gets searched on
every message. Facts above 70% similarity match get served immediately. These
are the "known knowns" -- questions the community has already asked and
validated.

**Deep research.** When fact similarity drops below 40%, the bot automatically
triggers a research session. It clones the relevant repos from
`project-finance/`, reads the code, and returns a comprehensive answer with
source citations. Findings get saved as new facts for next time.

**Community feedback.** Every substantive response gets reaction buttons. Thumbs
up/down tell us what's working. The checkmark button is admin-only -- moderators
can promote any good answer to a permanent fact with one click. This closes the
loop: the community teaches the bot what's accurate.

Here's what an interaction looks like in practice:

```
Developer: "How does the bid reduction penalty work exactly?"

Evangelist: The penalty triggers when your new bid drops below the minimum
effective bid from the last 3 cycles. Formula in API docs under
"bid-reduction-penalty". The CLI doesn't validate this -- check manually.

Alternative: withdraw bond completely, exit API, rejoin with lower bid.
Warning: this resets reputation to 0 and total downtime is 7-10 cycles.

Source: developer-bonds repo, ds-sam-pipeline/auctions
```

The bot cites where it found the information. No hedging, no "probably."

---

## What Changes for Developers

**Faster unblocking.** A developer stuck on bond funding at 2am doesn't wait for
business hours. The bot either knows the answer or researches it live.

**Growing accuracy.** Each approved answer becomes permanent knowledge. The
facts database now covers common CLI gotchas (the float bug in fund-bond-sol),
penalty edge cases, and dynamic bid parameter explanations that aren't in any
docs page.

**Honest uncertainty.** The bot is configured to never guess. Empty search
results get admitted, not papered over. This builds trust -- developers know
that when the bot says something, it has evidence.

---

## What's Next

The bot captures every interaction but doesn't yet surface patterns. Next steps:

- **Gap detection.** Which questions keep coming back with no good fact match?
  That's missing documentation.
- **Staleness tracking.** Protocol changes make old facts wrong. Flag facts that
  reference cycles or dates more than 3 months old.
- **Discord expansion.** Same knowledge base, new channel. Many developers use
  both platforms.
- **Onboarding flows.** Guided sequences for new developers: bond created?
  funded? API enrolled? reputation building?

---

## For Other Protocol Teams

If your community asks questions that require reading code to answer, a FAQ bot
won't cut it. The pattern that works: curated facts for known questions, deep
research for unknowns, and a feedback loop that turns good answers into
permanent knowledge. The expensive part (research) only happens once per topic.
After that, it's instant.

The code is open source, built as an ElizaOS plugin. The architecture is
general: swap the repos and facts for your protocol, and you have a
domain-specific technical support bot that actually reads your code.

Source: [github.com/project-finance](https://github.com/project-finance) |
Built on [ElizaOS](https://github.com/elizaos/eliza)
