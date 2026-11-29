import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDecision, decisionCommentBody } from '../src/lib/record.js';
import { buildPageTrail } from '../src/lib/pageTrail.js';
import { adfToText, extractSignals } from '../src/lib/text.js';

test('recorded decisions are read back as a decision with a reason, plus rejections', () => {
  const v = validateDecision({ decision: '  Use Postgres advisory locks for the scheduler. ', reason: 'Redis adds a service to run', rejected: 'Redis locks, ZooKeeper' });
  assert.equal(v.decision, 'Use Postgres advisory locks for the scheduler');
  const signals = extractSignals(adfToText(decisionCommentBody(v)));
  assert.ok(signals.some((s) => s.kind === 'decision' && s.hasRationale));
  assert.ok(signals.some((s) => s.kind === 'rejected'));
});

test('rejects empty decisions', () => {
  assert.ok(validateDecision({ decision: 'ok' }).error);
  assert.ok(validateDecision({}).error);
});

test('page trail finds decisions, linked work and unimplemented decisions', () => {
  const page = {
    id: '1', title: 'ADR-7', url: 'https://acme.atlassian.net/wiki/x', lastModified: '2026-10-01',
    text: 'Decision: use capped retries on the existing job queue. Kafka was rejected due to ops cost. Tracked in PAY-3 and PAY-2.',
  };
  const issues = [
    { key: 'PAY-2', fields: { summary: 'Kafka spike', status: { name: 'Done', statusCategory: { key: 'done' } }, resolution: { name: "Won't Do" } } },
    { key: 'PAY-3', fields: { summary: 'Retry policy', status: { name: 'In Progress', statusCategory: { key: 'indeterminate' } } } },
  ];
  const t = buildPageTrail({ page, issues, siteUrl: 'https://acme.atlassian.net' });
  assert.equal(t.summary.decisions, 1);
  assert.equal(t.summary.rejected, 1);
  assert.equal(t.summary.issues, 2);
  assert.equal(t.summary.issuesDone, 1);
  assert.equal(t.summary.unimplemented, false);
  assert.deepEqual(t.work.map((w) => w.key), ['PAY-3', 'PAY-2']); // page order
  assert.equal(t.work[0].url, 'https://acme.atlassian.net/browse/PAY-3');

  const lonely = buildPageTrail({ page: { ...page, text: 'Decision: we will move to weekly releases.' } });
  assert.equal(lonely.summary.unimplemented, true);
});

test('timestamps compare correctly across Jira and Confluence time zones', async () => {
  const { toTime } = await import('../src/lib/text.js');
  // 19:05 in India (+0530) is 13:35 UTC, which is after 13:28 UTC.
  assert.ok(toTime('2026-11-29T19:05:00.000+0530') > toTime('2026-11-29T13:28:00.000Z'));
  assert.equal(toTime(null), 0);
});

test('rejections keep their subject from the previous sentence', () => {
  const s = extractSignals('Kafka topic with consumer retries. Rejected due to the ops cost of running a new cluster.');
  assert.equal(s[0].kind, 'rejected');
  assert.match(s[0].text, /^Kafka topic with consumer retries: Rejected due to/);
});

test('a page is out of date when a later Jira decision changes it', () => {
  const page = {
    id: '1', title: 'ADR-7', url: 'u', lastModified: '2026-11-29T13:28:00.000Z',
    text: 'Decision: use capped retries (5 attempts, exponential backoff) on the existing job queue. Decision: every webhook carries an idempotency key so retries can never double-charge. Tracked in PAY-3.',
  };
  const body = (t) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });
  const issueComments = [{
    key: 'PAY-3',
    comments: [
      { id: '9', created: '2026-11-29T20:00:00.000+0530', author: { accountId: 'a', displayName: 'Alice' }, body: body('Decision: Raise the webhook retry cap to 10 attempts, replacing the previously agreed cap of 5.') },
    ],
  }];
  const t = buildPageTrail({ page, issueComments, siteUrl: 'https://acme.atlassian.net' });
  assert.equal(t.summary.outdated, 1); // the idempotency decision below must not be flagged
  assert.match(t.outdated[0].reason, /5 attempts to 10 attempts/);
  assert.equal(t.outdated[0].later.source.url, 'https://acme.atlassian.net/browse/PAY-3?focusedCommentId=9');

  const fresh = buildPageTrail({ page });
  assert.equal(fresh.summary.outdated, 0);
});
