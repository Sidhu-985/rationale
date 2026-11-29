#!/usr/bin/env node
// Seeds a realistic "decision trail" into a Jira project and a Confluence space for demos.
//
// Usage (PowerShell):
//   $env:ATLASSIAN_SITE="your-site.atlassian.net"
//   $env:ATLASSIAN_EMAIL="you@example.com"
//   $env:ATLASSIAN_API_TOKEN="<classic API token from id.atlassian.com>"
//   $env:JIRA_PROJECT="KAN"            # key of an existing Jira project
//   node scripts/seed-demo.mjs
//
// The token is read from the environment only and is never printed or written to disk.

const site = process.env.ATLASSIAN_SITE?.replace(/^https?:\/\//, '').replace(/\/$/, '');
const email = process.env.ATLASSIAN_EMAIL;
const token = process.env.ATLASSIAN_API_TOKEN;
const projectKey = process.env.JIRA_PROJECT;
if (!site || !email || !token || !projectKey) {
  console.error('Set ATLASSIAN_SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN and JIRA_PROJECT first (see top of this file).');
  process.exit(1);
}
const base = `https://${site}`;
const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;

async function call(method, path, body, { allowFail = false } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    if (allowFail) return null;
    throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 400)}`);
  }
  return text ? JSON.parse(text) : {};
}

const adf = (...paras) => ({
  type: 'doc',
  version: 1,
  content: paras.map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })),
});

async function issueTypes() {
  const meta = await call('GET', `/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  const names = (meta.issueTypes || meta.values || []).map((t) => t.name);
  const pick = (...want) => want.find((w) => names.includes(w));
  return { epic: pick('Epic'), story: pick('Story', 'Task') || names[0] };
}

async function createIssue({ type, summary, description, parent, labels }) {
  const fields = { project: { key: projectKey }, issuetype: { name: type }, summary, description: adf(...description) };
  if (parent) fields.parent = { key: parent };
  if (labels) fields.labels = labels;
  const res = await call('POST', '/rest/api/3/issue', { fields });
  console.log(`  created ${res.key}  ${summary}`);
  return res.key;
}

const comment = (key, ...paras) => call('POST', `/rest/api/3/issue/${key}/comment`, { body: adf(...paras) });

async function link(type, inward, outward) {
  await call('POST', '/rest/api/3/issueLink', { type: { name: type }, inwardIssue: { key: inward }, outwardIssue: { key: outward } }, { allowFail: true });
}

async function closeAs(key, resolutionName) {
  const { transitions = [] } = await call('GET', `/rest/api/3/issue/${key}/transitions`);
  const done = transitions.find((t) => t.to?.statusCategory?.key === 'done');
  if (!done) return;
  const ok = await call('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: done.id }, fields: { resolution: { name: resolutionName } } }, { allowFail: true });
  if (!ok) await call('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: done.id } }, { allowFail: true });
}

async function moveTo(key, categoryKey) {
  const { transitions = [] } = await call('GET', `/rest/api/3/issue/${key}/transitions`);
  const t = transitions.find((x) => x.to?.statusCategory?.key === categoryKey);
  if (t) await call('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: t.id } }, { allowFail: true });
}

async function firstSpaceId() {
  const global = await call('GET', '/wiki/api/v2/spaces?type=global&limit=1', null, { allowFail: true });
  if (global?.results?.length) return global.results[0];
  const any = await call('GET', '/wiki/api/v2/spaces?limit=1');
  return any.results[0];
}

async function main() {
  console.log(`Seeding demo data into ${site}, project ${projectKey}`);
  const types = await issueTypes();

  const epic = types.epic
    ? await createIssue({
      type: types.epic,
      summary: 'Payments reliability: webhook delivery',
      description: ['Merchants report missed payment confirmations when the card provider has short outages. Goal: no lost webhooks, fewer duplicate charges.'],
    })
    : null;

  const kafka = await createIssue({
    type: types.story,
    parent: epic,
    summary: 'Spike: deliver payment webhooks through Kafka',
    description: ['Evaluate moving webhook delivery onto a Kafka topic with consumer-side retries.'],
  });
  await comment(kafka, 'Spike result: Kafka works, but we would need a new cluster plus on-call coverage for it.');
  await comment(kafka, 'We decided against Kafka for now because the ops cost of a new cluster is too high for a team of four. We will reuse the existing job queue instead.');

  const retry = await createIssue({
    type: types.story,
    parent: epic,
    summary: 'Retry policy for payment webhooks',
    description: [
      'When the provider returns 5xx or times out, the webhook is lost.',
      'We need a retry policy that recovers from short outages without hammering the provider.',
    ],
  });
  await comment(retry, 'Should we retry forever, or cap the number of attempts?');
  await comment(retry, 'Infinite retries were ruled out because the provider rate-limits us at 100 requests per minute and a long outage would build a huge backlog.');
  await comment(retry, 'We agreed to cap at 5 attempts with exponential backoff (1m, 5m, 15m, 1h, 6h) because that covers 99% of the provider outages in the last quarter.');
  await comment(retry, 'Decision: every webhook carries an idempotency key so a retried delivery can never double-charge a customer.');
  await comment(retry, 'Do we alert on-call after the last retry fails, or only show it on the dashboard? Not sure yet.');
  await call('PUT', `/rest/api/3/issue/${retry}`, { fields: { summary: 'Capped retry policy with idempotency for payment webhooks' } });
  await moveTo(retry, 'indeterminate');

  const alerting = await createIssue({
    type: types.story,
    parent: epic,
    summary: 'Alert when webhook retries are exhausted',
    description: ['Follow-up from the retry policy work: decide how people find out about webhooks that failed all retries.'],
  });
  await comment(alerting, 'Open question: should exhausted retries page on-call at night, or wait for business hours?');

  const readme = await createIssue({
    type: types.story,
    summary: 'Update README build badges',
    description: ['Badges point at the old CI system.'],
  });

  await link('Relates', retry, kafka);
  await link('Blocks', retry, alerting);
  await closeAs(kafka, "Won't Do");

  const space = await firstSpaceId();
  if (!space) {
    console.log('No Confluence space found; skipping the decision page.');
  } else {
    const body = `
<h2>Context</h2>
<p>Payment webhooks are lost when the card provider has short outages. Tracked in ${retry}. Options were explored in ${kafka}.</p>
<h2>Options considered</h2>
<ul>
<li><p>Kafka topic with consumer retries. Rejected due to the ops cost of running a new cluster.</p></li>
<li><p>Infinite retries on the existing job queue. Ruled out because the provider rate-limits us.</p></li>
<li><p>Capped retries with exponential backoff on the existing job queue.</p></li>
</ul>
<h2>Decision</h2>
<p>Decision: use capped retries (5 attempts, exponential backoff) on the existing job queue, because it reuses infrastructure we already operate.</p>
<p>Decision: every webhook carries an idempotency key so retries can never double-charge.</p>
<h2>Consequences</h2>
<p>Webhooks that fail all retries need a separate alerting decision. Should we page on-call for these? Still to be decided.</p>`;
    const page = await call('POST', '/wiki/api/v2/pages', {
      spaceId: space.id,
      status: 'current',
      title: `ADR-007: Payment webhook delivery and retries (${new Date().toISOString().slice(0, 16).replace('T', ' ')})`,
      body: { representation: 'storage', value: body },
    });
    for (const name of ['adr', 'decision']) {
      await call('POST', `/wiki/rest/api/content/${page.id}/label`, [{ prefix: 'global', name }], { allowFail: true });
    }
    const pageUrl = `${base}/wiki${page._links?.webui || `/spaces/${space.key}/pages/${page.id}`}`;
    await call('POST', `/rest/api/3/issue/${retry}/remotelink`, {
      object: { url: pageUrl, title: page.title },
    }, { allowFail: true });
    console.log(`  created page ${page.title}\n  ${pageUrl}`);
  }

  console.log('\nDone. Open these in Jira:');
  console.log(`  Rich trail : ${base}/browse/${retry}`);
  console.log(`  Rejected   : ${base}/browse/${kafka}`);
  console.log(`  Thin trail : ${base}/browse/${readme}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
