<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->

## Guidelines

- Commits: Conventional (`feat`,`fix`,`refactor`,...)
- Report: failures/blockers/recommendation-changing results only
- `use cache`: remove `use cache` directive is ALMOST NEVER the solution
- `suspense`: avoid it when possible, we don't wanna loading screens when js is disabled

## Before Writing useEffect

Every time you are about to write a useEffect, stop and answer:
**Is this syncing with an external system?**

External systems: WebSocket, browser APIs (IntersectionObserver,
navigator.onLine), third-party libraries, DOM measurements, timers.

NOT external systems: props, state, derived values, user events.

### Check each case before writing the effect:

- **Transforming data?** → Compute inline, or useMemo if expensive
- **Responding to a user event?** → Put logic in the event handler
- **Resetting state on prop change?** → Use the key prop
- **Fetching data?** → Use TanStack Query; if useEffect, add cleanup
- **Notifying a parent?** → Call callback in the event handler
- **Chaining effects?** → Move cascade into one event handler
- **Subscribing to external store?** → useSyncExternalStore

If none apply and the answer is genuinely "yes, external system," choose the
appropriate effect hook: use useEffect for synchronization that can happen after
paint, and use useLayoutEffect when a DOM measurement must be applied before
paint to avoid flicker.

### Rules

- NEVER write useEffect(() => setSomething(derived), [dep])
- NEVER use useEffect for click/submit/change events
- NEVER use useEffect to reset state without considering key prop
- ALWAYS add cleanup when subscribing to external systems
- ALWAYS name effect functions for readability

## Agent Browser + next-dev-loop

Only use they when user explicity require.
