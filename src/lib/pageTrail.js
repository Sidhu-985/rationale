// Decision summary for a Confluence page: what the page decides, the Jira work that implements it,
// and whether newer decisions in that Jira work have made the page out of date.
import { adfToText, extractSignals, issueKeysIn, toTime } from './text.js';
import { findConflicts } from './trail.js';

/** Decision signals from the comments of the Jira issues a page mentions. */
export function jiraDecisionEvents(issueComments = [], siteUrl = '') {
  const events = [];
  for (const { key, comments } of issueComments) {
    for (const c of comments || []) {
      for (const s of extractSignals(adfToText(c.body))) {
        if (s.kind !== 'decision') continue;
        events.push({
          at: c.created,
          kind: s.kind,
          score: s.score,
          hasRationale: s.hasRationale,
          text: s.text,
          who: c.author ? { accountId: c.author.accountId, displayName: c.author.displayName } : null,
          source: { type: 'comment', key, label: `Comment on ${key}`, url: siteUrl ? `${siteUrl}/browse/${key}?focusedCommentId=${c.id}` : undefined },
        });
      }
    }
  }
  return events;
}

/**
 * @param {object} page          { id, title, url, text, lastModified, author }
 * @param {object[]} issues      Jira issues mentioned on the page (summary, status, assignee, resolution)
 * @param {object[]} issueComments [{ key, comments }] for those issues, to detect an out-of-date page
 * @param {string} siteUrl       https://your-site.atlassian.net
 */
export function buildPageTrail({ page, issues = [], issueComments = [], siteUrl = '' }) {
  const events = extractSignals(page.text, { max: 30 }).map((s) => ({
    at: page.lastModified,
    kind: s.kind,
    score: s.score,
    hasRationale: s.hasRationale,
    text: s.text,
    who: page.author || null,
    source: { type: 'page', label: page.title, url: page.url },
  }));
  const decisions = events.filter((e) => e.kind === 'decision');
  const rejected = events.filter((e) => e.kind === 'rejected');
  const questions = events.filter((e) => e.kind === 'question');

  // The page is out of date when a later Jira decision changes or replaces one of the page's decisions.
  // Resolved conflicts count too: Jira confirmed the change, but nobody updated the page.
  const combined = [...events, ...jiraDecisionEvents(issueComments, siteUrl)]
    .sort((a, b) => toTime(a.at) - toTime(b.at));
  const all = findConflicts(combined);
  const outdated = all
    .filter((c) => c.earlier.source.type === 'page' && c.later.source.type !== 'page')
    // Report each page decision once, against the newest Jira decision that changes it.
    .reduce((acc, c) => {
      const i = acc.findIndex((x) => x.earlier.text === c.earlier.text);
      if (i === -1) acc.push(c);
      else if (toTime(c.later.at) > toTime(acc[i].later.at)) acc[i] = c;
      return acc;
    }, []);
  const conflicts = all.filter((c) => !c.resolved && c.earlier.source.type === 'page' && c.later.source.type === 'page');

  const mentioned = issueKeysIn(page.text);
  const work = issues
    .map((i) => ({
      key: i.key,
      summary: i.fields?.summary || '',
      status: i.fields?.status?.name || '',
      statusCategory: i.fields?.status?.statusCategory?.key || '',
      resolution: i.fields?.resolution?.name || null,
      assignee: i.fields?.assignee ? { accountId: i.fields.assignee.accountId, displayName: i.fields.assignee.displayName } : null,
      url: siteUrl ? `${siteUrl}/browse/${i.key}` : `/browse/${i.key}`,
    }))
    .sort((a, b) => mentioned.indexOf(a.key) - mentioned.indexOf(b.key));

  const done = work.filter((w) => w.statusCategory === 'done').length;
  return {
    page: { id: page.id, title: page.title, url: page.url },
    summary: {
      decisions: decisions.length,
      rejected: rejected.length,
      openQuestions: questions.length,
      issues: work.length,
      issuesDone: done,
      outdated: outdated.length,
      // A page full of decisions with no linked work is the classic "decided but never done" smell.
      unimplemented: decisions.length > 0 && work.length === 0,
    },
    decisions,
    rejected,
    openQuestions: questions,
    conflicts,
    outdated,
    work,
  };
}
