# GitHub Changelog Canvas

A light-mode reader for the [GitHub Changelog](https://github.blog/changelog/),
[GitHub Next](https://githubnext.com/), and selected developer news from Microsoft,
GitHub, Azure DevOps, and VS Code, built as a
[GitHub Copilot CLI](https://github.com/github/copilot-cli) **canvas extension**.

It turns the changelog into a focused reading experience inside Copilot:

- 📰 **Header navigator** — move between updates with Prev / Next (or ← / → arrow keys) and return directly to the summary.
- 📄 **One article at a time** — full content rendered in a clean, forced **light theme**, with its source clearly labeled.
- 🌐 **External links stay external** — article titles and links in article content open in your default web browser instead of replacing the reader canvas.
- ✨ **AI summary page** — page 0 includes every unread GitHub Changelog and GitHub Next update, all official Azure DevOps product updates, and relevant news about GitHub, Copilot, AI and agentic development, VS Code, and code/SDLC security. Each summary bullet links directly to its article page inside the canvas.
- 🗓️ **Last-read tracking** — remembers the date you last caught up, so "unread" actually means unread. One click to **Mark all read**.
- 💬 **Discuss with Copilot** — on any article, get a concise, plain-language explanation of what changed, who would use it, and why it matters; the article's text is injected as context for that handoff only, in that conversation.

## How it works

The extension source lives in [`.github/extensions/changelog-reader/`](.github/extensions/changelog-reader/), so it is loaded as a project-scoped extension only in sessions for this repository. It declares a canvas to the Copilot runtime via the `@github/copilot-sdk`. Each open canvas instance runs a tiny loopback HTTP server that serves the reading UI and JSON state endpoints. A few agent-callable actions, explicit chat handoffs, and a narrowly scoped `onUserPromptSubmitted` hook connect the reader to the chat:

| File | Responsibility |
|------|----------------|
| `extension.mjs` | Wiring: HTTP server per instance, canvas + actions, `session.send` endpoints (`/api/discuss`, `/api/summarize`), the handoff-only context hook. |
| `context.mjs` | Session-local, in-memory state: the article selected for discussion and pending reader handoffs, keyed by runtime session ID. |
| `feed.mjs` | Fetch + parse RSS/Atom sources, the GitHub Changelog archive fallback, and Microsoft Learn release notes; deduplicate, sanitize HTML, extract plain text, and cache. |
| `store.mjs` | Durable per-user state shared by all sessions (last-read date, generated summary, relevant external article IDs) in `$COPILOT_HOME/changelog-reader/state.json`, independent of install location (state from older installs in `extensions/changelog-reader/artifacts/` is copied forward on first load). |
| `ui.mjs` | The light-mode reading pane: header navigator, single-article view, summary page, and a tiny Markdown renderer. |

### Agent actions

- `list_changelog_entries` — recent entries, newest first (optionally only unread).
- `get_changelog_article` — full readable text by id/url (or the selected article).
- `get_selected_article` — the article the user picked via "Discuss with Copilot" in the current conversation.
- `get_unread_for_summary` — full text of unread candidates plus the relevance profile. Optional `after` (inclusive) and `before` (exclusive) ISO timestamps with explicit timezones restrict the publication range.
- `set_unread_summary` — store the Markdown summary and selected relevant external article IDs, passing the returned `scope` and `candidateIds` unchanged. Validation requires all GitHub Changelog and GitHub Next entries **within that scope**, rejects out-of-scope links, and detects candidate changes.
- `mark_changelog_read` / `changelog_status` — read-state management.

Summary requests preserve date constraints from the conversation. Relative dates
must be resolved using the current date and user's timezone before fetching.
For a date-bounded request, the assistant states the exact local-time collection
window before fetching and saves the scoped summary before opening the canvas.
On a first visit with no saved summary, article browsing stays disabled so the
unfiltered unread backlog is not exposed while a requested range is pending.
Omitting both bounds retains the all-unread summary behavior. A scoped summary
displays its local-time range and article count without the overall unread
backlog count; it does not mark older articles read. While a date-scoped summary
is valid, navigation contains only its included articles and positions use the
actual queue size (`1/23`). Status counts (including unread, relevance-review,
source, and total counts) also use the saved publication range, not the backlog.
A stale date-scoped summary has no article queue until regenerated and keeps
its date-range label instead of exposing backlog totals. An empty scoped summary has no reading queue. Existing
summaries without a stored date scope retain the original backlog browsing
behavior.

Feed pagination follows the requested or saved summary start, so busy weeks are
not limited to three pages. Requests time out after 20 seconds. An unavailable
source no longer blocks healthy feeds: the reader and status actions disclose
source and later-page errors under **Coverage incomplete**, a collapsed
disclosure in the canvas header. It closes when you change articles. If every source fails,
the reader displays an explicit error and Retry control. Read markers are not
changed by feed failures.

GitHub Blog articles, including AI & ML and Security, come from the canonical
blog RSS feed. The old category RSS URLs redirect there and drop pagination
parameters, so requesting them separately repeats the first page.

If GitHub Changelog pagination repeats the first page, fails, ends early, or
hits its page limit before covering the requested start, the reader automatically
uses the official yearly Changelog archives, including previous years when needed.
It fetches missing articles' full content and original publication timestamps,
deduplicates them against the feed, and includes them in the **same canvas**,
summary, article navigation, and discussion workflow. Existing article IDs and
read markers are preserved. Successful recovery clears the Changelog pagination
warning; archive or article failures remain visible as incomplete coverage and
do not discard healthy articles. Without a requested start, recovery targets the
usual three pages' worth of articles. Historical recovery is bounded to 50 feed
pages' worth of articles and 50 calendar years, with at most four article requests
in flight; a bound that prevents covering the requested range is disclosed.

Azure DevOps sprint release notes come directly from
[Microsoft Learn's published index](https://learn.microsoft.com/en-us/azure/devops/release-notes/toc.json),
not the unavailable GitHub commit feed. The reader discovers canonical sprint
articles, loads their full content, and uses the publication date rather than
the last-modified date. Sprint IDs remain stable across the source change.
It loads at least three recent releases by default and continues back to the
requested start, up to 50 releases; article failures and range limits remain
visible as incomplete coverage.
Shared user state is re-read for each operation so other reader sessions and
extension reinstalls cannot leave stale read markers or summaries in memory.
Unreadable or malformed state is reported rather than silently reset.

### Conversation scoping

Developer News context never leaks into unrelated conversations or repositories:

- Feed caches, read markers, and saved summaries are global; the article being
  discussed is **session-local** (keyed by the SDK-supplied `sessionId`) and is
  kept only in memory. A legacy `selectedId` in `state.json` is ignored and left
  untouched.
- The prompt hook injects nothing for ordinary prompts. It adds article content
  only to the exact prompt sent by **Discuss with Copilot** in the same
  conversation, once. Follow-ups rely on conversation history or
  `get_selected_article`.
- **Generate summary** sends a self-contained prompt that carries the date-range
  rules; the same rules are in the `get_unread_for_summary` description, so
  chat-requested digests follow them without global prompt injection.
- An installed extension, an open canvas, or a selection made in another
  conversation does not activate news context. A reader opened for one
  conversation cannot send prompts into another.

Run regression tests with `node --test` from `.github/extensions/changelog-reader/`.

## Install

This is a Copilot CLI canvas extension. It is **project-scoped**: the code lives in
`.github/extensions/changelog-reader/`, so Copilot loads the **Developer News**
canvas only in sessions whose working directory is this repository (or one of its
worktrees). Clone the repo and open a Copilot session in it:

```sh
git clone https://github.com/Jfhelin/github-changelog-canvas.git
```

Then reload extensions in Copilot CLI (or restart it) and open the **Developer News** canvas.

To make it available everywhere instead, copy `.github/extensions/changelog-reader/`
to `$COPILOT_HOME/extensions/changelog-reader/` (defaults to `~/.copilot/extensions/`).
Do not install both copies at once.

### Updating an existing install

Extensions are loaded per session and keep running old code until restarted.
After pulling new changes, reload extensions or restart Copilot, and start new
conversations (`/clear` also reloads extensions) so every session runs the new
version. `$COPILOT_HOME/changelog-reader/state.json` (read markers and summaries)
is kept as-is.

> The `@github/copilot-sdk` import is resolved automatically by the Copilot CLI — no `package.json` or `node_modules` required.

## Notes

- The entry file **must** be named `extension.mjs` and live in an immediate subdirectory of a discovered extensions folder.
- Personal read-state lives outside the repository in `$COPILOT_HOME/changelog-reader/` and is never committed.
- `stdout` is reserved for JSON-RPC; the extension never uses `console.log` (it uses `session.log`).

## License

[MIT](./LICENSE)
