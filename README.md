# Rationale: why is it like this?

A Forge app for Jira and Confluence that rebuilds the reasoning behind any piece of work. It reads the
issue, its parent and linked issues, comments, change history and related Confluence pages, then pulls
out the **decisions**, **rejected alternatives**, **open questions** and **the people who made them**.

Codegeist 2026 entry. Category: **Apps for Software Teams**. Bonus: **Best Agents (Rovo)**.

## What's in the app

| Module | What it does |
| --- | --- |
| `rovo:agent` **Rationale** | Answers "why is this issue the way it is?" in Rovo chat, with links to the evidence |
| `action` **get-decision-trail** | Builds the full decision trail for an issue (reusable by other agents) |
| `action` **search-decisions** | Finds past decisions on a topic across Confluence decision pages/ADRs and Jira |
| `action` **get-decision-owners** | Ranks the people who made decisions on the work |
| `action` **record-decision** | Saves a confirmed decision (with reason and rejected options) as a Jira comment |
| `jira:issuePanel` | UI Kit panel: overview, timeline, rejected options, **conflicts**, people, sources, and a "Record a decision" form |
| `confluence:contentBylineItem` | "Decisions" byline on any Confluence page: what the page decides, and the status of the Jira work it mentions |
| `rovo:mcp` | Exposes the three read actions as MCP tools for Claude, Cursor and other agents. See [skill.md](skill.md) |

**Conflict detection:** Rationale flags when a later decision contradicts an earlier one on the same
subject, such as "5 attempts" later becoming "10 attempts", or an explicit "we're reversing…". The
issue panel, the Confluence byline and the agent all show these conflicts.

How it finds decisions (`src/lib/text.js`, `src/lib/trail.js`):
- It classifies sentences in descriptions, comments and pages as decision, rejection or question, and boosts the ones that give a reason ("because", "due to", "trade-off").
- It reads native Confluence and Jira decision items (`Decision:`).
- It counts "Won't Do" or "Duplicate" resolutions on linked issues as rejected alternatives.
- It records Fix version, summary and issue type changes as scope changes.
- A question stays open until a later decision appears on the same issue or page.
- Every API call runs `asUser()`, so people only see evidence they already have access to.

## Setup (once)

1. Create a free developer site at <https://developer.atlassian.com/cloud/>. Include Jira, Confluence and Rovo.
2. Create an API token at <https://id.atlassian.com/manage/api-tokens>, then log in. The CLI prompts you for the token, so keep it out of chat and out of files:
   ```powershell
   forge login
   ```
3. Register the app. This writes the real app id into `manifest.yml`:
   ```powershell
   forge register
   ```
4. Deploy and install:
   ```powershell
   npm install
   forge deploy
   forge install --product jira
   forge install --product confluence
   ```
   Use your site URL, for example `your-site.atlassian.net`, when the CLI asks.
5. While developing, `forge tunnel` hot-reloads your changes.

## Try it

1. Open an issue. Click **Rationale – why is it like this?** in the issue's app panel buttons.
2. Open Rovo chat, pick the **Rationale** agent, and ask "Why is this issue the way it is?"

For a convincing demo, seed realistic data:
- An epic with 3–4 stories.
- Comments like "We decided to … because …" and "Should we …?"
- A linked issue closed as **Won't Do**.
- A Confluence page labelled `decision` or `adr` that mentions the issue key.

## Tests

```powershell
npm test
```

## Submission checklist (deadline Dec 22, 2026, 12:00 PT)
- [ ] `forge deploy -e production` + distribution "share" installation link
- [ ] Judge setup instructions (this README's "Setup" and "Try it", plus seeded data steps)
- [ ] Public YouTube demo under 5 minutes, no copyrighted music
- [ ] Devpost form: category, Best Agents bonus write-up, tech explanation
