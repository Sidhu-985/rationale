---
name: rationale
description: Find out why work in Jira and Confluence is the way it is — the decisions, rejected alternatives, open questions and who decided — using the Rationale MCP tools.
---

# Rationale skill

Use this skill when a user asks *why* something in their Atlassian workspace was built, changed or
decided a certain way, whether an option was ever considered, or who to talk to about a piece of work.

## Connect

1. A site admin enables the Rationale tools: **Atlassian Administration → Apps → Sites → your site →
   Connected apps → Rationale**, then turn on the tools to expose.
2. Add this remote MCP server to your agent (Claude, Cursor, VS Code, …):

   ```
   https://mcp.atlassian.com/forge/1460ff6d-eabc-4d1f-a748-53c178f5531a
   ```
3. Approve the OAuth prompt and pick your site. Tools run with your own Jira/Confluence permissions.

## Tools

| Tool | Use it when | Input |
| --- | --- | --- |
| `get-decision-trail` | "Why is PROJ-123 like this?", "What was decided here?" | `issueKey` (required outside Jira) |
| `search-decisions` | "Did we ever consider Kafka?", "What did we decide about caching?" | `topic` |
| `get-decision-owners` | "Who should I talk to about PROJ-123?" | `issueKey` |

## How to answer

- Call `search-decisions` first when the user names a topic, then `get-decision-trail` on the most relevant issue.
- Lead with a one-sentence answer to *why*, then list decisions chronologically with who, when and a link.
- If the trail has `conflictingDecisions`, raise them first: the newer decision may supersede the older one.
- List rejected alternatives with their stated reason, and any open questions.
- If `evidenceStrength` is `thin`, say so and suggest the decision owners instead of guessing.
- Never invent issue keys, page titles, people or dates. Refer to people by name, not pronouns.

## Example

> **User:** Why do payment webhooks only retry 5 times?
>
> 1. `search-decisions` with `topic: "webhook retries"` → finds PAY-3 and ADR-007.
> 2. `get-decision-trail` with `issueKey: "PAY-3"`.
> 3. Answer: the cap of 5 attempts with exponential backoff covers 99% of provider outages without hitting
>    the provider's rate limit (decided on PAY-3, recorded in ADR-007). Infinite retries and Kafka were
>    rejected. Open question: whether exhausted retries should page on-call.
