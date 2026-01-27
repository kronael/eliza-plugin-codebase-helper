# TASK.md - Research Flow Improvements

## Priority: HIGH - Research Context Issues

### Problem Summary

The research flow loses context when passing questions to Claude Code:

1. **Raw messages become research questions**
   - User: "How do I use staking rewards?"
   - Bot: "Let me research that!"
   - User: "yes"
   - Research question: `"yes"` ← BROKEN

2. **Topic extraction is naive**
   - `extractTopic()` in `research_utils.ts` just does keyword matching
   - Returns "general" for 90% of questions
   - Doesn't use conversation context

3. **LLM decides to research but doesn't formulate the question**
   - The LLM that outputs `RESEARCH_NEEDED` understands what to research
   - But the action handler uses raw message text instead

### Proposed Solutions

#### Option A: LLM Formulates Research Question (Recommended) - IMPLEMENTED

Add `<research_question>` XML field to LLM output format:

```xml
<response>
    <thought>User wants to know about staking rewards...</thought>
    <actions>REPLY,RESEARCH_NEEDED</actions>
    <research_question>How does Marinade's staking rewards calculation work and how can users generate rewards reports?</research_question>
    <text>Let me dig into that!</text>
</response>
```

**Code changes (DONE):**
- ✅ `researchNeededAction.handler` now reads `research_question` from LLM response
- ✅ Falls back to improved context resolution if field missing
- ✅ Context resolution now includes user messages (not just bot)

**Prompt changes (TODO):**
Add to character's system prompt or messageTemplate:

```
When using RESEARCH_NEEDED action, include a <research_question> tag with a specific, focused question:
- Transform vague user requests into concrete research questions
- Include relevant context from the conversation
- Focus on what information is actually needed

Example:
User: "yes, research that"
<research_question>How does the validator selection algorithm in Marinade's liquid staking program determine stake distribution?</research_question>
```

#### Option B: Synthesize Question from Context

Before research, use TEXT_SMALL to reformulate:

```typescript
const synthesized = await runtime.generateText(
  `Given this conversation:\n${conversationHistory}\n\n` +
  `User's latest message: "${rawMessage}"\n\n` +
  `Formulate a specific, focused research question. Output ONLY the question.`,
  { modelType: 'TEXT_SMALL' }
);
```

Pros: Works without changing LLM output format
Cons: Adds ~2s latency, uses extra tokens

#### Option C: Pass Full Context to Claude Code

Skip question extraction entirely. Pass conversation transcript to Claude Code and let it figure out what to research.

```typescript
const prompt = `
Context from chat:
${conversationTranscript}

Research what the user is asking about. Be thorough.
`;
```

Pros: Most robust, Claude Code is smart
Cons: Uses more tokens, less control over scope

### Implementation Priority

1. **Quick win**: Improve short message resolution (Option B lite)
   - Current code already tries this but is broken
   - Fix: Include user's previous messages, not just bot messages

2. **Medium term**: Add `<research_question>` to LLM format (Option A)
   - Requires prompt engineering
   - Most elegant long-term solution

3. **Evaluate**: Consider passing more context to Claude Code (Option C)
   - May already be doing this via `conversationContext` in prompt
   - Check if Claude Code is actually using it

---

## Future: Token Optimization Tools

### qmd - Query Markdown

Tool from @tobi: https://github.com/tobi/qmd

Converts markdown to LLM-optimized format. Could help:
- Compress CLAUDE.md files before sending as context
- Reduce token usage for large docs

### Other Tools to Evaluate

- `gpt-tokenizer` - Count tokens before sending
- `tiktoken` - OpenAI's tokenizer (works for estimating)
- Custom summarization - Compress conversation history
- Semantic caching - Cache similar queries

---

## Metrics to Track

- Research success rate (completed vs failed/timeout)
- Question quality (manual review of logged questions)
- Token usage per research session
- Time to first useful result
