import Resolver from '@forge/resolver';
import {
  addComment, getComments, getIssue, getIssuesBrief, getLinkedWithComments, getPageBody, getRelatedPages,
  getSiteUrl, resolveUsers, searchTopic,
} from './lib/atlassian.js';
import { buildTrail } from './lib/trail.js';
import { buildPageTrail } from './lib/pageTrail.js';
import { decisionCommentBody, validateDecision } from './lib/record.js';
import { isIssueKey, issueKeysIn, truncate } from './lib/text.js';

/** Gather everything for one issue and build its trail. */
export async function loadTrail(issueKey) {
  const issue = await getIssue(issueKey);
  if (!issue) return null;
  const [comments, linked, pages, siteUrl] = await Promise.all([
    getComments(issueKey),
    getLinkedWithComments(issue),
    getRelatedPages(issue).catch(() => []),
    getSiteUrl(),
  ]);
  const names = await resolveUsers(pages.map((p) => p.author?.accountId));
  for (const p of pages) if (p.author) p.author.displayName = names.get(p.author.accountId) || 'Unknown';
  return buildTrail({ issue, comments, linked, pages, siteUrl });
}

/** Inputs are filled by the LLM, so prefer a valid explicit key and fall back to the viewed issue. */
function issueKeyFrom(payload) {
  const explicit = payload?.issueKey?.trim?.().toUpperCase();
  if (isIssueKey(explicit)) return explicit;
  return payload?.context?.jira?.issueKey || null;
}

const noIssue = {
  error: 'NO_ISSUE',
  message: 'No issue key was given and the user is not viewing an issue. Ask the user which issue they mean (for example PROJ-123).',
};

/** Compact shape for the agent: enough evidence to cite, small enough to keep the context tight. */
function forAgent(trail) {
  const ev = (e) => ({
    when: e.at?.slice(0, 10) || null,
    what: e.text,
    who: e.who?.displayName || null,
    where: e.source.label,
    link: e.source.url || null,
  });
  return {
    issue: trail.issue,
    evidenceStrength: trail.summary.confidence,
    decisions: trail.decisions.map(ev),
    rejectedAlternatives: trail.rejected.map(ev),
    openQuestions: trail.openQuestions.map(ev),
    conflictingDecisions: trail.conflicts.map((c) => ({ reason: c.reason, earlier: ev(c.earlier), later: ev(c.later) })),
    supersededDecisions: trail.superseded.map((c) => ({ change: c.reason, old: ev(c.earlier), current: ev(c.later), confirmedBy: ev(c.resolvedBy) })),
    scopeChanges: trail.timeline.filter((e) => e.kind === 'change' && e.score > 0).map(ev),
    relatedIssues: trail.related,
    confluencePages: trail.pages.map(({ title, url, via }) => ({ title, url, via })),
    decisionOwners: trail.owners.map(({ displayName, decisions, roles }) => ({ name: displayName, decisions, roles })),
    note: [
      trail.summary.confidence === 'thin'
        ? 'Little recorded reasoning was found. Say so, suggest asking the decision owners, and offer to record the decision once the user knows it.'
        : null,
      trail.conflicts.length
        ? 'Some decisions conflict. Point these out first: the later decision may supersede the earlier one, or someone may be working from outdated information.'
        : null,
    ].filter(Boolean).join(' ') || undefined,
  };
}

function failure(err) {
  console.error(err);
  return { error: 'FAILED', message: `Rationale could not read the data: ${truncate(err.message, 200)}` };
}

// ---- Rovo actions ---------------------------------------------------------

export async function getDecisionTrail(payload) {
  const key = issueKeyFrom(payload);
  if (!key) return noIssue;
  try {
    const trail = await loadTrail(key);
    if (!trail) return { error: 'NOT_FOUND', message: `Issue ${key} does not exist or you cannot see it.` };
    return forAgent(trail);
  } catch (err) {
    return failure(err);
  }
}

export async function getDecisionOwners(payload) {
  const key = issueKeyFrom(payload);
  if (!key) return noIssue;
  try {
    const trail = await loadTrail(key);
    if (!trail) return { error: 'NOT_FOUND', message: `Issue ${key} does not exist or you cannot see it.` };
    return {
      issue: trail.issue.key,
      owners: trail.owners.map((o) => ({ name: o.displayName, decisionsAuthored: o.decisions, roles: o.roles })),
      latestDecisionBy: trail.decisions.at(-1)?.who?.displayName || null,
    };
  } catch (err) {
    return failure(err);
  }
}

export async function searchDecisions(payload) {
  const topic = String(payload?.topic || '').trim().slice(0, 120);
  if (topic.length < 2) return { error: 'NO_TOPIC', message: 'Ask the user what topic to search for.' };
  try {
    const [{ pages, issues }, base] = await Promise.all([searchTopic(topic), getSiteUrl()]);
    return {
      topic,
      confluencePages: pages.map((p) => ({ title: p.title, url: p.url, excerpt: truncate(p.excerpt.replace(/@@@\w*@@@/g, ''), 240), lastModified: p.lastModified })),
      jiraIssues: issues.map((i) => ({
        key: i.key,
        summary: i.fields?.summary,
        status: i.fields?.status?.name,
        resolution: i.fields?.resolution?.name || null,
        url: base ? `${base}/browse/${i.key}` : null,
      })),
      hint: 'Call get-decision-trail on the most relevant issue to see the full reasoning.',
    };
  } catch (err) {
    return failure(err);
  }
}

/** Shared by the Rovo action and the issue panel form. */
async function recordDecisionOn(key, input) {
  const v = validateDecision(input || {});
  if (v.error) return { error: 'INVALID', message: v.error };
  const created = await addComment(key, decisionCommentBody(v));
  const siteUrl = await getSiteUrl();
  return {
    recorded: true,
    issueKey: key,
    decision: v.decision,
    commentUrl: siteUrl && created?.id ? `${siteUrl}/browse/${key}?focusedCommentId=${created.id}` : null,
  };
}

export async function recordDecision(payload) {
  const key = issueKeyFrom(payload);
  if (!key) return noIssue;
  try {
    return await recordDecisionOn(key, payload);
  } catch (err) {
    return failure(err);
  }
}

/** Decisions written on a Confluence page and the state of the Jira work it mentions. */
export async function loadPageTrail(pageId) {
  const page = await getPageBody(pageId);
  if (!page) return null;
  const keys = issueKeysIn(page.text);
  const [issues, siteUrl, names, issueComments] = await Promise.all([
    getIssuesBrief(keys),
    getSiteUrl(),
    resolveUsers([page.authorId]),
    // Comments on the first few mentioned issues, to spot newer decisions that make the page stale.
    Promise.all(keys.slice(0, 5).map(async (key) => ({ key, comments: await getComments(key, 50).catch(() => []) }))),
  ]);
  return buildPageTrail({
    issueComments,
    page: {
      ...page,
      url: page.base + page.webui,
      author: page.authorId ? { accountId: page.authorId, displayName: names.get(page.authorId) || 'Unknown' } : null,
    },
    issues,
    siteUrl,
  });
}

// ---- UI resolvers (Jira issue panel + Confluence byline) ------------------ -------------------------------------------------

const resolver = new Resolver();

resolver.define('getTrail', async ({ context }) => {
  const key = context?.extension?.issue?.key;
  if (!key) return { error: 'This panel only works on a Jira issue.' };
  try {
    const trail = await loadTrail(key);
    return trail || { error: `Issue ${key} could not be read.` };
  } catch (err) {
    console.error(err);
    return { error: truncate(err.message, 200) };
  }
});

resolver.define('recordDecision', async ({ payload, context }) => {
  const key = context?.extension?.issue?.key;
  if (!key) return { error: 'This form only works on a Jira issue.' };
  try {
    const res = await recordDecisionOn(key, payload);
    return res.error ? { error: res.message } : res;
  } catch (err) {
    console.error(err);
    return { error: truncate(err.message, 200) };
  }
});

resolver.define('getPageTrail', async ({ context }) => {
  const id = context?.extension?.content?.id;
  if (!id) return { error: 'This view only works on a Confluence page.' };
  try {
    return (await loadPageTrail(id)) || { error: 'This page could not be read.' };
  } catch (err) {
    console.error(err);
    return { error: truncate(err.message, 200) };
  }
});

export const panelHandler = resolver.getDefinitions();
