# X Thread: AI Codebase Institutional Memory

1. Every dev community has the same problem: tribal knowledge lives in heads. Senior devs burn out answering the same questions. New contributors dig through stale docs. When someone leaves, knowledge leaves too. Your search returns noise. Your wiki is 6 months outdated.

2. What if a bot could do DEEP research -- not keyword search, not RAG -- but actually clone repos, read source, trace execution paths, and synthesize answers? And what if every answer it gave made it permanently smarter?

3. I built this. It spawns Claude Code with a 30-min timeout and read-only permissions. Git clone, grep thousands of files, fetch docs, cross-reference implementations. Ask "how does X handle Y?" and it reads the actual code, traces the path, explains the logic.

4. The key insight: answers become facts. Research output gets parsed into structured YAML and saved to a knowledge base. Next time someone asks a similar question, instant answer from curated facts. No research session needed. Each question only costs compute once.

5. Community feedback closes the loop. After every answer, reaction buttons appear. Moderators promote good answers to permanent facts with one click. Bad answers get flagged. The knowledge base is human-curated, not auto-generated. Accuracy over volume.

6. The compound effect is real. Week one: every question triggers a 30-min research session. Week four: 80% get instant answers from accumulated knowledge. The bot gets faster and cheaper as it learns. Knowledge accumulates instead of evaporating.

7. This is not ChatGPT with your repo pasted in. Not Copilot autocomplete. It is a researcher that builds institutional memory. Difference between "found a paragraph mentioning this" and "traced the code path across 4 files, here is how it works."

8. Tiered confidence: 70%+ similarity gets instant answers. 40-70% provides context. Below 40% auto-triggers deep research. No manual escalation. The bot knows what it knows and what it does not.

9. Built as an ElizaOS plugin. Claude Code CLI as the research engine. YAML files as knowledge store. ~3000 lines of TypeScript. The whole thing is a feedback loop: question, research, facts, faster answers, repeat.

10. The unlock: your codebase helper gets smarter every day without manual documentation effort. Developers just ask questions naturally. The system does the rest. Institutional knowledge that compounds instead of decays.
