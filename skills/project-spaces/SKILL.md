---
name: project-spaces
description: Inspect Project Spaces groups, folders, and shared context when working across related BB projects.
---

# Project Spaces

Two scoped tools are available in a space: `project_spaces_workspace` for shared
ai-workspace materials, and `project_spaces_repowise` for code evidence across
all space folders on the actual host. A legacy project thread inherits a space
only when membership is unambiguous. When several spaces are listed, ask the
user which context to use and pass that `spaceId` to both tools; do not guess.

Start Repowise with `operation=context` for aliases and index readiness. Call
`prepare` when missing/stale and poll `context` until
`prepared=true,busy=false,stale=false`.
`busy=true` means preparation is already running: do not trigger it again.
Poll at reasonable intervals and work from source on independent checks. If idle
with an error, report its stage and use the saved overview when `prepared=true`.
Treat results marked `stale` as navigation hints and verify them against source.
Automatic retries wait until `retryAt` and run at the next eligible agent turn.
`list_tools` returns only a compact catalog. Request one full schema with
`operation=list_tools, tool=<name>` and then `call`; avoid bulk schema dumps.
`repo=all` federates supported operations and fans other tools out separately,
keeping repo-labelled evidence. Narrow a large result to one alias/target.
Honor upstream staleness, confidence, degraded and completeness fields. A new
worktree must use its own checkout index; never answer from its base index.
Use BB environment paths for the selected project and each additional worktree.
A folder with `replaces` points to the task copy for its original checkout.
The space context CLI shows configured paths. Check the thread environment
before editing. An extra BB working folder without a replacement can still
point to a shared checkout. Adding a working folder affects other chats.
Fast initial indexes contain structure and essential Git facts; a missing
semantic model or generated wiki is not proof that a symbol or decision is absent.
Check freshness again after edits/commits. BB turn-start/end lifecycle hooks
refresh already prepared indexes when enabled in space settings; they do not
initialize missing indexes. A `freshnessWarning` means the check was incomplete:
verify source files and disclose this limitation instead of claiming freshness.
BB supplies these tools and instructions to each provider. AGENTS.md by itself
does not register MCP servers, and external clients need separate MCP setup.

Run `bb project-spaces list --json` to inspect spaces. Resolve paths on the
selected machine with `bb project-spaces context <space-id> <project-id>
<host-id> --json`. A path map does not grant filesystem permissions.

The Project Spaces sidebar separates common workspace threads from project
threads. A launch records `spaceId` and `threadScope` (`space` or `project`) in
plugin metadata before the first turn. Old 0.1 bindings are project-scoped.
Use the explicit Project Spaces move/copy actions for user-requested
reorganization instead of ad hoc metadata edits. Moves keep project IDs and
history and include child threads. Copies use native idle forks and share the
working environment; they do not copy child agents. The saved space snapshot
can change on a transfer. Restart a session to load its new space instructions.

Rename a project from its `…` menu in the sidebar or space page. This uses
BB's native project name update (also available as
`bb project update <project-id> --name <name>`). It changes the display name
across spaces; folder paths, Git remotes and thread bindings stay the same.

Use the chat's actual environment for the primary project. Never substitute
the main checkout for a worktree. Other projects remain independent repositories.
Check AGENTS.md directly at known checkout roots and relevant ancestor directories;
never recursively scan the home directory/filesystem for instruction files. Do not
reread identical rules already supplied by the client. If an ai-workspace group is configured,
call `project_spaces_workspace` with `operation=context` before broad scans.
Use `operation=list_tools, tool=<name>` for one upstream schema, then `operation=call`,
`tool` and `arguments` for reads, searches, service graphs, events or CodeGraph.
The bridge uses this thread's host and the space's current group. A globally
connected ai-workspace MCP can have a different scope; do not substitute it.
Initialization and group/config updates are in the space settings per device.
Respect checkout identity and stale-index errors; synchronize Rust CodeGraph
explicitly when necessary instead of treating stale results as current. Report
unavailable projects or scopes instead of pretending context was loaded.

Keep artifacts and temporary files in BB thread storage. Do not export history
or create `.bb/chats`. Clean task-owned temporary build dependencies after
validation; preserve requested results.

For a ChatGPT Page, BB can render a compact card from
`::page-preview{page_id="<exact returned Page ID>" title="Page title"}` on its own
line. Use the full opaque `page_` ID returned by Pages without rewriting it.
The card opens the canonical ChatGPT Page in a new tab; it does not embed or
fetch private content, and viewing may require the user's ChatGPT sign-in.
