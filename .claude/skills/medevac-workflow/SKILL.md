---
name: medevac-workflow
description: How work is done in this repo (spec gate, thin slices, verify, commit). Read only when starting a new ticket or a change that spans several files; small edits do not need it.
---

# Medevac workflow

Merged from spec-driven-development, incremental-implementation, git-workflow-and-versioning and
source-driven-development. Only what this project uses; CLAUDE.md wins on any conflict.

## 1. Spec gate (new ticket or unclear requirement)
- Sources of truth: `docs/REQUIREMENTS.md`, `docs/design/HANDOFF_FRONTEND.md`, `docs/Rancangan_Teknis_MEDSA_Kapal_Pertamina.md`, `docs/TECHNICAL.md`. Read only the section the ticket touches.
- If the request is ambiguous or changes the DB schema, write a short spec (objective, assumptions, API, acceptance) and **stop for approval**. Clear requests skip this.
- Several independently testable parts: list them with a build order first, then build one at a time.

## 2. Thin vertical slices
- One slice = smallest piece that works end to end (migration -> model -> service -> router -> test, then FE).
- Run the checks after each slice, commit, then the next. Never pile up a large uncommitted change.
- New non-trivial logic gets a test. A bug fix gets a test that fails without the fix.

## 3. Library APIs
- Check the installed version (`package.json`, `uv.lock`) and the official docs page before using an API you are not sure of. Do not write framework code from memory when correctness depends on the version.

## 4. Verify before saying done
- Backend: `uv run ruff check . && uv run ruff format --check . && uv run mypy app tests migrations seed.py && uv run pytest -q`
- Frontend: `npm run lint && npm run test && npm run build`
- UI change: open it in a real browser at phone and desktop width, check no horizontal overflow and axe 0 (see `medevac-frontend` notes in memory).
- A flaky test: prove it on a clean `git worktree` of HEAD before blaming or "fixing" it.

## 5. Commit
- One logical change per commit, Conventional Commits with the backlog id: `feat(cases): ... [P0.02]`. Body says why.
- `make gen-client` after an API schema change, commit the result with it.
- Check the staged diff for secrets; never commit `.env`, keys, build output.
- Force-push or history rewrite of a shared branch only with the user's OK.
