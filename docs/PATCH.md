# Local Patches

Patches applied to node_modules. Reapply after `bun install`.

## @elizaos/plugin-telegram - Typing Indicator Fix

**Problem:** Typing indicator only shows after LLM generates (too late).

**File:** `node_modules/@elizaos/plugin-telegram/dist/index.js`

**Location:** Line 448-477 (replace callback closing through emitEvent calls)

**Full patch (lines 448-477):**
```javascript
      };
      // [EVANGELIST PATCH] Send typing immediately and repeat every 4s
      let _typingInterval = null;
      if (ctx.chat) {
        ctx.telegram.sendChatAction(ctx.chat.id, "typing");
        _typingInterval = setInterval(() => {
          ctx.telegram.sendChatAction(ctx.chat.id, "typing").catch(() => {});
        }, 4000);
        // Failsafe: clear after 2 minutes
        setTimeout(() => { if (_typingInterval) clearInterval(_typingInterval); }, 120000);
      }
      const _origCallback = callback;
      const callback2 = async (content, files) => {
        if (_typingInterval) { clearInterval(_typingInterval); _typingInterval = null; }
        return _origCallback(content, files);
      };
      this.runtime.emitEvent(EventType.MESSAGE_RECEIVED, {
        runtime: this.runtime,
        message: memory,
        callback: callback2,
        source: "telegram"
      });
      this.runtime.emitEvent("TELEGRAM_MESSAGE_RECEIVED" /* MESSAGE_RECEIVED */, {
        runtime: this.runtime,
        message: memory,
        callback: callback2,
        source: "telegram",
        ctx,
        originalMessage: message
      });
```

**What it does:**
- Sends typing immediately on message receive
- Repeats every 4s (Telegram expires at 5s)
- Clears interval when response is sent
- Failsafe clears after 2 minutes

**Upstream PR:** Pending submission to elizaos/eliza

---

## Upstream PR Draft

### PR Title
`fix(plugin-telegram): Send typing indicator immediately on message receive`

### PR Description
```markdown
## Summary
- Send typing indicator immediately when a message is received, not after LLM generates
- Repeat typing every 4s (Telegram expires at 5s)
- Clear interval when response is sent via callback

## Problem
Currently, the typing indicator only shows after the LLM generates content because
`sendChatAction("typing")` is called inside `sendMessageInChunks()`, which is only
invoked from the callback after text generation completes.

If the LLM is slow (processing large context, using a slower model), users see no
feedback that their message was received.

## Solution
Send `sendChatAction("typing")` immediately before emitting `MESSAGE_RECEIVED`,
and repeat it every 4 seconds to keep the indicator active during generation.

## Test plan
- Send message to Telegram bot
- Verify typing indicator appears immediately (within 1s)
- Verify typing persists during LLM generation
- Verify typing stops when response is sent
```

### Source Code Change

**File:** `packages/plugin-telegram/src/messageManager.ts`

**Location:** In `handleMessage()`, before emitting events (around line 450)

**Add this code before the `this.runtime.emitEvent(...)` calls:**

```typescript
// Send typing indicator immediately and repeat every 4s
let typingInterval: NodeJS.Timeout | null = null;
if (ctx.chat) {
  ctx.telegram.sendChatAction(ctx.chat.id, 'typing').catch(() => {});
  typingInterval = setInterval(() => {
    ctx.telegram.sendChatAction(ctx.chat.id, 'typing').catch(() => {});
  }, 4000);
  // Failsafe: clear after 2 minutes
  setTimeout(() => {
    if (typingInterval) {
      clearInterval(typingInterval);
      typingInterval = null;
    }
  }, 120000);
}

// Wrap callback to clear typing interval when response is sent
const originalCallback = callback;
const wrappedCallback: typeof callback = async (content, files) => {
  if (typingInterval) {
    clearInterval(typingInterval);
    typingInterval = null;
  }
  return originalCallback(content, files);
};

// Use wrappedCallback in event emissions below
this.runtime.emitEvent(EventType.MESSAGE_RECEIVED, {
  runtime: this.runtime,
  message: memory,
  callback: wrappedCallback,  // Changed from callback
  source: 'telegram',
});

this.runtime.emitEvent(TELEGRAM_MESSAGE_RECEIVED, {
  runtime: this.runtime,
  message: memory,
  callback: wrappedCallback,  // Changed from callback
  source: 'telegram',
  ctx,
  originalMessage: message,
});
```

---

## Model Performance Notes

phi4/phi4-mini is slow with large contexts (facts + history). Consider:

| Model | Context Speed | Quality |
|-------|--------------|---------|
| phi4-mini | 30-60s | Best |
| llama3.2:3b | 5-15s | Good |
| qwen2.5:3b | 5-15s | Good |
| phi3:mini | 10-20s | Good |

**To switch model**, edit `characters/codebase-helper.character.json`:
```json
"ollama": {
  "model": "llama3.2:3b"  // faster
}
```

**Pull model if needed:**
```bash
ollama pull llama3.2:3b
```
