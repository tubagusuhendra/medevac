# memex-conventions

## Purpose
Governs how to use the Memex Zettelkasten memory system (`memex_*` tools) during and after implementation work. Memex persists insights, patterns, and gotchas across sessions — use it to avoid relearning the same lessons.

---

## When To Use

| Situation                                          | Action                                                    |
|----------------------------------------------------|-----------------------------------------------------------|
| Starting any non-trivial task                      | `memex_recall` (omit query) — list all cards            |
| Before modifying AGENTS.md or a skill file         | `memex_search` — check for conflicting prior context      |
| Discovering a pattern, gotcha, or rule             | `memex_retro` — save immediately                          |
| After completing an implementation                 | `memex_retro` — record what you built and tools used      |
| Need to find past lessons about a specific topic   | `memex_search "term1 term2"`                              |
| Want to read a known card                          | `memex_read slug`                                         |
| After many retro sessions, need cleanup            | `memex_organize` — find orphans, duplicates               |
| Need to push memory to another machine             | `memex_sync` — sync via git                               |

---

## Task-Start Pattern

1. Load the index: `memex_search` (omit query = list all cards)
2. If anything looks relevant, read it: `memex_read "relevant-card-slug"`
3. Search for topic-specific insight: `memex_search "product creation transaction"`

## Recording a Lesson

Use `memex_retro` with the four required parameters:

```
memex_retro(
    slug    = "slug-in-kebab-case",
    title   = "Short Descriptive Title (≤60 chars)",
    body    = """Markdown body with frontmatter + [[wikilinks]]""",
    category = "architecture" | "bugfix" | "devops" | "frontend" | "workflow"
)
```

For full control, use `memex_write` with `slug` + `content` (YAML frontmatter + markdown body).

**Rules:**
- One atomic insight per card. Don't dump 5 unrelated lessons into one card.
- Use `[[wikilinks]]` to connect cards — the graph only works when cards reference each other.
- Use a descriptive slug that becomes the card's permanent identifier.
- Set `source` field (if supported) to the agent name.
- Never include actual secrets, credentials, tokens, or exact secret file contents in memex query/body arguments; use abstract descriptions or redacted examples.
- Memory recall guardrails: max 3 link hops, max 20 cards read.

## What to Record

| Worth recording                                    | Not worth recording                    |
|----------------------------------------------------|----------------------------------------|
| A bug you spent >5 min debugging and its root cause | Trivial syntax fixes                   |
| A pattern that differs from what docs say          | "Implemented X per spec" (no insight)  |
| A tool command that was hard to discover           | Standard `go build` / `go test`        |
| A gotcha with the Oracle driver or GORM            | Boilerplate that matches existing code |
| A DB schema surprise (column exists but undocumented) | Every single commit message         |

## Example Card

```markdown
---
title: Oracle Sequence NEXTVAL Fires on Omit Not AutoInc
category: database
tags: oracle, gorm, pk, trigger, sequence
---

When GORM model PK tag is `autoIncrement:false` and the ID field is omitted from INSERT (ID == 0), the Oracle `BEFORE INSERT` trigger calls `SEQ_TABLE_ID.NEXTVAL` automatically. The GORM `Create` call returns the generated ID in the model struct.

Links: [[repository-conventions-oracle-pk]], [[dbtools-seq-check]]
```

## Memory Organization

- Run `memex_organize` periodically to find orphan cards and unresolved links.
- Use `memex_archive "slug"` to retire obsolete cards (don't delete — history matters).
- The graph grows over time. A card with no `[[wikilinks]]` is a dead end — connect it.
