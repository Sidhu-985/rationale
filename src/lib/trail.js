// Builds a decision trail from raw Jira/Confluence API responses.
// Pure: no network calls, so the logic can be unit tested with fixtures.
import { adfToText, extractSignals, keywords, quantities, stem, toTime, topicOverlap, truncate } from './text.js';

const NOTABLE_FIELDS = new Map([
  ['resolution', 'Resolution'],
  ['Fix Version', 'Fix version'],
  ['fixVersions', 'Fix version'],
  ['summary', 'Summary'],
  ['priority', 'Priority'],
  ['issuetype', 'Issue type'],
  ['status', 'Status'],
  ['Component', 'Component'],
]);
const REJECTING_RESOLUTIONS = /won'?t|duplicate|declined|cannot reproduce|obsolete|not a bug|rejected/i;
const MAX_EVENTS = 40;

export function baseUrlFrom(issue) {
  try {
    return new URL(issue.self).origin;
  } catch {
    return '';
  }
}

function person(user) {
  if (!user) return null;
  return { accountId: user.accountId || null, displayName: user.displayName || 'Unknown' };
}

function issueSummary(issue, base) {
  const f = issue.fields || {};
  return {
    key: issue.key,
    summary: f.summary || '',
    status: f.status?.name || '',
    statusCategory: f.status?.statusCategory?.key || '',
    type: f.issuetype?.name || '',
    resolution: f.resolution?.name || null,
    assignee: person(f.assignee),
    reporter: person(f.reporter),
    created: f.created || null,
    updated: f.updated || null,
    url: base ? `${base}/browse/${issue.key}` : `/browse/${issue.key}`,
  };
}

function signalsToEvents(text, { at, who, source }) {
  return extractSignals(text).map((s) => ({
    at,
    kind: s.kind,
    score: s.score,
    hasRationale: s.hasRationale,
    text: s.text,
    who,
    source,
  }));
}

function commentEvents(issueKey, comments, base, sourceLabel) {
  const events = [];
  for (const c of comments || []) {
    const url = base ? `${base}/browse/${issueKey}?focusedCommentId=${c.id}` : undefined;
    events.push(...signalsToEvents(adfToText(c.body), {
      at: c.created,
      who: person(c.author),
      source: { type: 'comment', key: issueKey, label: sourceLabel || `Comment on ${issueKey}`, url },
    }));
  }
  return events;
}

function historyEvents(issue, base) {
  const events = [];
  const histories = issue.changelog?.histories || [];
  for (const h of histories) {
    for (const item of h.items || []) {
      const label = NOTABLE_FIELDS.get(item.field) || NOTABLE_FIELDS.get(item.fieldId);
      if (!label) continue;
      const from = item.fromString || '—';
      const to = item.toString || '—';
      let kind = 'change';
      let score = label === 'Status' ? 0 : 1;
      if (label === 'Resolution' && item.toString && REJECTING_RESOLUTIONS.test(item.toString)) {
        kind = 'rejected';
        score = 3;
      } else if (label === 'Fix version' || label === 'Summary' || label === 'Issue type') {
        score = 2; // scope changes are usually the visible result of a decision
      }
      events.push({
        at: h.created,
        kind,
        score,
        hasRationale: false,
        text: `${label}: ${truncate(from, 80)} → ${truncate(to, 80)}`,
        who: person(h.author),
        source: { type: 'history', key: issue.key, label: `History of ${issue.key}`, url: base ? `${base}/browse/${issue.key}` : undefined },
      });
    }
  }
  return events;
}

function relationLabel(link, selfKey) {
  if (link.outwardIssue) return { relation: link.type?.outward || 'relates to', other: link.outwardIssue };
  if (link.inwardIssue) return { relation: link.type?.inward || 'relates to', other: link.inwardIssue };
  return { relation: 'relates to', other: null, selfKey };
}

/**
 * @param {object} input
 * @param {object} input.issue          Jira issue with fields + changelog
 * @param {object[]} input.comments     comments on the issue
 * @param {object[]} input.linked       [{ issue, comments }] for linked/parent issues
 * @param {object[]} input.pages        [{ id, title, url, text, lastModified, author, via }]
 */
export function buildTrail({ issue, comments = [], linked = [], pages = [], siteUrl = '' }) {
  const base = siteUrl || baseUrlFrom(issue);
  const root = issueSummary(issue, base);
  const f = issue.fields || {};

  const events = [
    ...signalsToEvents(adfToText(f.description), {
      at: f.created,
      who: person(f.reporter),
      source: { type: 'description', key: issue.key, label: `Description of ${issue.key}`, url: root.url },
    }),
    ...commentEvents(issue.key, comments, base),
    ...historyEvents(issue, base),
  ];

  // Related work: issue links + parent.
  const related = [];
  for (const link of f.issuelinks || []) {
    const { relation, other } = relationLabel(link, issue.key);
    if (!other) continue;
    related.push({
      key: other.key,
      summary: other.fields?.summary || '',
      status: other.fields?.status?.name || '',
      relation,
      url: base ? `${base}/browse/${other.key}` : `/browse/${other.key}`,
    });
  }
  if (f.parent) {
    related.unshift({
      key: f.parent.key,
      summary: f.parent.fields?.summary || '',
      status: f.parent.fields?.status?.name || '',
      relation: 'parent',
      url: base ? `${base}/browse/${f.parent.key}` : `/browse/${f.parent.key}`,
    });
  }

  for (const { issue: li, comments: lc } of linked) {
    const rel = related.find((r) => r.key === li.key);
    const label = `Comment on ${li.key}${rel ? ` (${rel.relation})` : ''}`;
    events.push(...commentEvents(li.key, lc, base, label));
    if (li.fields?.resolution?.name && REJECTING_RESOLUTIONS.test(li.fields.resolution.name)) {
      events.push({
        at: li.fields.resolutiondate || li.fields.updated,
        kind: 'rejected',
        score: 2,
        hasRationale: false,
        text: `${li.key} "${truncate(li.fields.summary, 100)}" was closed as ${li.fields.resolution.name}`,
        who: person(li.fields.assignee),
        source: { type: 'issue', key: li.key, label: li.key, url: base ? `${base}/browse/${li.key}` : undefined },
      });
    }
  }

  const pageRefs = [];
  for (const p of pages) {
    pageRefs.push({ id: p.id, title: p.title, url: p.url, via: p.via, lastModified: p.lastModified });
    events.push(...signalsToEvents(p.text, {
      at: p.lastModified,
      who: p.author ? person(p.author) : null,
      source: { type: 'page', label: p.title, url: p.url },
    }));
  }

  const ranked = dedupe(events)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_EVENTS)
    .sort((a, b) => toTime(a.at) - toTime(b.at));

  const decisions = ranked.filter((e) => e.kind === 'decision');
  const rejected = ranked.filter((e) => e.kind === 'rejected');
  const openQuestions = unresolvedQuestions(ranked);
  const owners = rankOwners(ranked, root);
  const allConflicts = findConflicts(ranked);
  const conflicts = allConflicts.filter((c) => !c.resolved);
  const superseded = allConflicts.filter((c) => c.resolved);

  return {
    issue: root,
    summary: {
      decisions: decisions.length,
      rejected: rejected.length,
      openQuestions: openQuestions.length,
      conflicts: conflicts.length,
      relatedIssues: related.length,
      pages: pageRefs.length,
      confidence: confidence(decisions, rejected, pageRefs),
    },
    timeline: ranked,
    decisions,
    rejected,
    openQuestions,
    conflicts,
    superseded,
    related,
    pages: pageRefs,
    owners,
  };
}

const REVERSAL = /\b(revers\w*|revisit\w*|changed our minds?|no longer|supersed\w*|overrid\w*|scrap\w*|roll(?:ed)? back|walk(?:ed)? back|undo|replac\w*)\b/i;

/**
 * Pairs of decisions about the same subject where the later one contradicts the earlier one:
 * either it states a different value for the same quantity ("5 attempts" → "10 attempts"),
 * or it explicitly reverses/supersedes an earlier choice.
 * Expects events sorted chronologically.
 */
export function findConflicts(events) {
  const decided = events.filter((e) => e.kind === 'decision' || e.kind === 'rejected');
  const out = [];
  const seen = new Set();
  for (let j = 0; j < decided.length; j += 1) {
    const later = decided[j];
    const qLater = quantities(later.text);
    for (let i = 0; i < j; i += 1) {
      const earlier = decided[i];
      if (earlier.at && later.at && toTime(earlier.at) > toTime(later.at)) continue;
      const shared = topicOverlap(earlier.text, later.text);
      if (shared.length < 2) continue;

      let reason = null;
      const qEarlier = quantities(earlier.text);
      // Only two decisions can contradict on a value. A rejected option naming a different value
      // ("rejected: keeping 5 attempts") agrees with a decision for 10, it does not contradict it.
      const bothDecisions = earlier.kind === 'decision' && later.kind === 'decision';
      for (const unit of bothDecisions ? Object.keys(qLater) : []) {
        if (!qEarlier[unit]) continue;
        const a = qEarlier[unit][0];
        const b = qLater[unit][0];
        if (a !== b) {
          reason = `Changes ${a} ${unit}${a === '1' ? '' : 's'} to ${b} ${unit}${b === '1' ? '' : 's'}`.replace(/%s/g, '%');
          break;
        }
      }
      // "Replacing"/"reversing" alone is weak evidence, so the two decisions must clearly share a subject.
      if (!reason && bothDecisions && shared.length >= 3 && REVERSAL.test(later.text)) {
        reason = 'A later decision appears to reverse this one';
      }
      if (!reason) continue;

      const k = `${earlier.text}|${later.text}`;
      if (seen.has(k)) continue;
      seen.add(k);
      // Resolved when someone explicitly said the old decision is replaced/reversed, in the later
      // decision itself or in any decision after it on the same subject.
      const resolvedBy = decided.slice(j).find((r) => r.kind === 'decision' && REVERSAL.test(r.text)
        && toTime(r.at) >= toTime(later.at) && topicOverlap(earlier.text, r.text).length >= 1);
      out.push({ earlier, later, reason, topic: shared.slice(0, 3).join(', '), resolved: Boolean(resolvedBy), resolvedBy: resolvedBy || null });
    }
  }
  return out;
}

function dedupe(events) {
  const seen = new Set();
  return events.filter((e) => {
    const k = `${e.kind}|${e.text.toLowerCase().slice(0, 120)}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * A question counts as open until a later decision on the same issue/page answers it,
 * i.e. covers at least half of what the question is about (a decision about something else does not count).
 */
function answers(decisionText, questionText) {
  const shared = topicOverlap(questionText, decisionText).length;
  const asked = new Set(keywords(questionText, 25).map(stem)).size;
  return shared >= 2 && shared >= Math.ceil(asked / 2);
}

export function unresolvedQuestions(events) {
  return events.filter((q, i) => {
    if (q.kind !== 'question') return false;
    return !events.slice(i + 1).some((e) =>
      (e.kind === 'decision' || e.kind === 'rejected') &&
      (e.source.key ? e.source.key === q.source.key : e.source.url === q.source.url) &&
      answers(e.text, q.text));
  });
}

function rankOwners(events, root) {
  const byId = new Map();
  const touch = (p, role, weight) => {
    if (!p) return;
    const id = p.accountId || p.displayName;
    const cur = byId.get(id) || { ...p, decisions: 0, roles: new Set(), weight: 0 };
    if (role) cur.roles.add(role);
    if (role === 'decided') cur.decisions += 1;
    cur.weight += weight;
    byId.set(id, cur);
  };
  for (const e of events) {
    if (e.kind === 'decision' || e.kind === 'rejected') touch(e.who, 'decided', 3);
    else if (e.kind === 'change') touch(e.who, 'changed scope', 1);
    else if (e.kind === 'question') touch(e.who, 'asked', 0.5);
  }
  touch(root.assignee, 'assignee', 1);
  touch(root.reporter, 'reporter', 1);
  return [...byId.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 8)
    .map(({ weight, roles, ...rest }) => ({ ...rest, roles: [...roles] }));
}

function confidence(decisions, rejected, pages) {
  // A decision or rejection that states its reason is the strongest kind of evidence.
  const strong = [...decisions, ...rejected].filter((d) => d.hasRationale).length;
  if (strong >= 2 || (decisions.length >= 3 && pages.length > 0)) return 'strong';
  if (decisions.length + rejected.length >= 1) return 'partial';
  return 'thin';
}
