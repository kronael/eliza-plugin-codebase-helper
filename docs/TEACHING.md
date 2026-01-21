# Teaching System Plan

Bot should be teachable by authorized users at runtime, without code changes.

## Concept

Authorized "teacher" users can add knowledge directly through chat:
- `teach: [fact]` - add a new fact
- `correct: [wrong] -> [right]` - correct existing knowledge
- `forget: [topic]` - remove outdated knowledge

Knowledge goes into the `facts` table, searchable via embeddings.

## Authorization

Reuse existing role system from `settings`:
```json
"teacherRoles": ["admin", "maintainer", "teacher"],
"teacherUsers": ["user-id-1", "user-id-2"]
```

Check against `masterRoles` or add separate `teacherRoles`.

## Commands

| Command | Example | Effect |
|---------|---------|--------|
| `teach:` | `teach: Services must validate input before calling external APIs` | Stores as fact |
| `teach topic:` | `teach plugins: Plugins export actions, services, and providers` | Stores with topic tag |
| `correct:` | `correct: "npm install" -> "bun install"` | Finds and updates fact |
| `forget:` | `forget: old API endpoint` | Marks fact as deprecated |
| `list knowledge:` | `list knowledge: plugins` | Shows stored facts on topic |

## Storage

Facts stored via existing system:
```typescript
await runtime.createMemory({
  content: {
    text: factText,
    metadata: {
      source: 'teaching',
      taughtBy: entityId,
      taughtAt: timestamp,
      topic: topic || 'general'
    }
  },
  entityId,
  roomId,
}, 'facts');
```

## Validation

Before storing:
1. Check user has teacher role/permission
2. Deduplicate - check if similar fact exists (embedding similarity > 0.9)
3. Optionally require confirmation for corrections/deletions

## Implementation Steps

1. **TeachingAction** - new action to handle teach/correct/forget commands
2. **Permission check** - verify user is authorized teacher
3. **Fact CRUD** - create, update, soft-delete facts
4. **Feedback** - confirm what was learned/corrected
5. **Audit log** - track who taught what when

## Integration

- Works with existing `knowledgeContext` provider (no changes needed)
- Facts immediately searchable after teaching
- Research results and taught facts coexist in same table

## Future Enhancements

- **Bulk import**: `teach file: KNOWLEDGE.md` - import from attached file
- **Export**: `export knowledge: plugins` - dump facts to markdown
- **Confidence scoring**: track which facts are frequently useful
- **Source attribution**: "I learned this from @user on date"
- **Approval workflow**: teachings queue for admin approval before going live

## Security Considerations

- Rate limit teachings per user
- Max fact length (prevent context stuffing)
- Audit trail for accountability
- No teaching of system prompts or role overrides
