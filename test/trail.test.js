import test from 'node:test';
import assert from 'node:assert/strict';
import { classifySentence, extractSignals, adfToText, storageToText, keywords, quoteQuery, isIssueKey, quantities, issueKeysIn } from '../src/lib/text.js';
import { buildTrail, findConflicts } from '../src/lib/trail.js';

const adf = (...paras) => ({ type: 'doc', content: paras.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) });
const alice = { accountId: 'a1', displayName: 'Alice' };
const bob = { accountId: 'b2', displayName: 'Bob' };

test('classifies decisions, rejections and questions', () => {
  assert.equal(classifySentence('We decided to use Redis because Postgres locks were too slow.').kind, 'decision');
  assert.equal(classifySentence('We decided to use Redis because Postgres locks were too slow.').hasRationale, true);
  assert.equal(classifySentence('Kafka was ruled out due to ops cost.').kind, 'rejected');
  assert.equal(classifySentence('Should we support SAML in v1?').kind, 'question');
  assert.equal(classifySentence('Updated the screenshot in the description.'), null);
  assert.equal(classifySentence('Not sure yet.'), null);
  assert.equal(classifySentence('Still unclear which team owns the alert routing.').kind, 'question');
  assert.equal(classifySentence('Decision: ship behind a feature flag').kind, 'decision');
});

test('extracts ranked signals from mixed text', () => {
  const s = extractSignals('Thanks for the review. We agreed to keep the v1 API since mobile clients depend on it. Should we add rate limits?');
  assert.equal(s[0].kind, 'decision');
  assert.ok(s.some((x) => x.kind === 'question'));
});

test('flattens ADF and Confluence storage, including native decision items', () => {
  const doc = { type: 'doc', content: [{ type: 'decisionList', content: [{ type: 'decisionItem', content: [{ type: 'text', text: 'Use OAuth' }] }] }] };
  assert.match(adfToText(doc), /^Decision: Use OAuth/);
  assert.equal(storageToText('<p>We decided&nbsp;to <b>drop</b> IE11.</p><p>Next</p>'), 'We decided to drop IE11.\nNext');
});

test('helpers', () => {
  assert.deepEqual(keywords('Add retry policy for the payment webhook'), ['retry', 'policy', 'payment', 'webhook']);
  assert.equal(quoteQuery('say "hi"'), '"say \\"hi\\""');
  assert.ok(isIssueKey('PAY-42'));
  assert.ok(!isIssueKey('pay 42'));
});

test('builds a trail with timeline, rejections, open questions and owners', () => {
  const issue = {
    key: 'PAY-42',
    self: 'https://acme.atlassian.net/rest/api/3/issue/10042',
    fields: {
      summary: 'Retry policy for payment webhook',
      status: { name: 'In Progress' },
      issuetype: { name: 'Story' },
      assignee: bob,
      reporter: alice,
      created: '2026-10-01T10:00:00.000Z',
      description: adf('Webhooks fail during provider outages.'),
      parent: { key: 'PAY-1', fields: { summary: 'Payments reliability', status: { name: 'In Progress' } } },
      issuelinks: [{ type: { outward: 'blocks', inward: 'is blocked by' }, inwardIssue: { key: 'PAY-40', fields: { summary: 'Use Kafka for webhooks', status: { name: 'Closed' } } } }],
    },
    changelog: {
      histories: [
        { created: '2026-10-05T09:00:00.000Z', author: alice, items: [{ field: 'Fix Version', fromString: null, toString: '2.4' }] },
        { created: '2026-10-06T09:00:00.000Z', author: alice, items: [{ field: 'status', fromString: 'To Do', toString: 'In Progress' }] },
      ],
    },
  };
  const comments = [
    { id: '1', created: '2026-10-02T10:00:00.000Z', author: bob, body: adf('Should we retry forever or cap attempts?') },
    { id: '2', created: '2026-10-03T10:00:00.000Z', author: alice, body: adf('We decided to cap at 5 attempts with exponential backoff because the provider rate-limits us.') },
    { id: '3', created: '2026-10-04T10:00:00.000Z', author: bob, body: adf('Do we alert on-call after the last retry?') },
  ];
  const linked = [{
    issue: { key: 'PAY-40', fields: { summary: 'Use Kafka for webhooks', resolution: { name: "Won't Do" }, resolutiondate: '2026-09-20T00:00:00.000Z', assignee: alice } },
    comments: [],
  }];
  const pages = [{ id: '99', title: 'ADR-7 Webhook delivery', url: 'https://acme.atlassian.net/wiki/x', text: 'Decision: deliver webhooks from the existing job queue. Kafka was rejected due to ops cost.', lastModified: '2026-09-25T00:00:00.000Z', author: alice, via: 'linked from issue' }];

  const t = buildTrail({ issue, comments, linked, pages });

  assert.equal(t.issue.url, 'https://acme.atlassian.net/browse/PAY-42');
  assert.equal(t.related[0].relation, 'parent');
  assert.ok(t.decisions.some((d) => /cap at 5/.test(d.text)));
  assert.ok(t.rejected.some((d) => /Won't Do/.test(d.text)));
  assert.ok(t.rejected.some((d) => /Kafka was rejected/.test(d.text)));
  // First question was answered by a later decision on the same issue; the second was not.
  assert.equal(t.openQuestions.length, 1);
  assert.match(t.openQuestions[0].text, /alert on-call/);
  assert.equal(t.owners[0].displayName, 'Alice');
  assert.equal(t.summary.confidence, 'strong');
  assert.equal(t.conflicts.length, 0, JSON.stringify(t.conflicts.map((c) => c.reason)));
  // Timeline is chronological.
  const dates = t.timeline.map((e) => e.at);
  assert.deepEqual(dates, [...dates].sort());
  assert.ok(t.timeline[0].source.url.includes('/wiki/') || t.timeline[0].source.key === 'PAY-40');
});

test('quantities and issue keys', () => {
  assert.deepEqual(quantities('cap at 5 attempts, 100 requests per minute, 99% of outages'), { attempt: ['5'], request: ['100'], '%': ['99'] });
  assert.deepEqual(quantities('backoff 1m, 5m, 15m'), {});
  assert.deepEqual(issueKeysIn('Tracked in PAY-3, see PAY-2 and PAY-3.'), ['PAY-3', 'PAY-2']);
});

const ev = (at, kind, text) => ({ at, kind, text, score: 3, who: alice, source: { key: 'P-1', label: 'x' } });

test('flags a later decision that changes a value', () => {
  const c = findConflicts([
    ev('2026-10-01', 'decision', 'We agreed to cap webhook retries at 5 attempts with exponential backoff.'),
    ev('2026-11-01', 'decision', 'We agreed to raise the webhook retry cap to 10 attempts after the long outage.'),
  ]);
  assert.equal(c.length, 1);
  assert.match(c[0].reason, /5 attempts to 10 attempts/);
});

test('flags an explicit reversal but ignores unrelated decisions', () => {
  const c = findConflicts([
    ev('2026-10-01', 'decision', 'We decided to deliver payment webhooks from the job queue.'),
    ev('2026-10-02', 'decision', 'We decided to use dark mode for the admin dashboard.'),
    ev('2026-11-01', 'decision', 'We decided to reverse the job queue choice and deliver payment webhooks from Kafka.'),
  ]);
  assert.equal(c.length, 1);
  assert.match(c[0].earlier.text, /job queue/);
  assert.equal(c[0].resolved, true); // an explicit reversal is a deliberate change, not an open conflict
});

test('a conflict is resolved once someone records that the new decision replaces the old one', () => {
  const base = [
    ev('2026-10-01', 'decision', 'We agreed to cap webhook retries at 5 attempts with exponential backoff.'),
    ev('2026-11-01', 'decision', 'We agreed to raise the webhook retry cap to 10 attempts after the long outage.'),
  ];
  assert.equal(findConflicts(base)[0].resolved, false);
  const fixed = findConflicts([...base, ev('2026-11-02', 'decision', 'Decision: Raise the webhook retry cap to 10 attempts, replacing the previously agreed cap of 5.')]);
  assert.ok(fixed.length >= 1);
  assert.ok(fixed.every((c) => c.resolved));
});

test('a rejected option naming another value is not a conflict', () => {
  const c = findConflicts([
    ev('2026-11-01', 'decision', 'Decision: raise the webhook retry cap to 10 attempts.'),
    ev('2026-11-01T01:00', 'rejected', 'Rejected alternatives: keeping the webhook retry cap at 5 attempts.'),
  ]);
  assert.equal(c.length, 0);
});

test('questions stay open unless a later decision is about the same thing', async () => {
  const { unresolvedQuestions } = await import('../src/lib/trail.js');
  const q = (at, text) => ({ ...ev(at, 'question', text), source: { key: 'P-1' } });
  const d = (at, text) => ({ ...ev(at, 'decision', text), source: { key: 'P-1' } });
  const open = unresolvedQuestions([
    q('1', 'Should we retry forever, or cap the number of attempts?'),
    q('2', 'Do we alert on-call after the last retry fails, or only show it on the dashboard?'),
    d('3', 'We agreed to cap at 5 attempts with exponential backoff.'),
  ]);
  assert.equal(open.length, 1);
  assert.match(open[0].text, /on-call/);
});

test('consistent decisions are not conflicts', () => {
  const c = findConflicts([
    ev('2026-10-01', 'decision', 'We agreed to cap at 5 attempts with exponential backoff because that covers 99% of outages.'),
    ev('2026-10-02', 'decision', 'Decision: use capped retries (5 attempts, exponential backoff) on the existing job queue.'),
  ]);
  assert.equal(c.length, 0);
});

test('thin trail when nothing was written down', () => {
  const t = buildTrail({ issue: { key: 'X-1', self: 'https://a.atlassian.net/rest/api/3/issue/1', fields: { summary: 'Thing', reporter: alice } } });
  assert.equal(t.summary.confidence, 'thin');
  // Inside Forge, `self` points at api.atlassian.com; the real site URL must win.
  const forge = buildTrail({ siteUrl: 'https://acme.atlassian.net', issue: { key: 'X-1', self: 'https://api.atlassian.com/ex/jira/abc/rest/api/3/issue/1', fields: {} } });
  assert.equal(forge.issue.url, 'https://acme.atlassian.net/browse/X-1');
  assert.equal(t.owners[0].displayName, 'Alice');
});
