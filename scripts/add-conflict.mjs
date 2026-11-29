#!/usr/bin/env node
// Adds a later comment that contradicts the seeded "5 attempts" decision, so the
// conflict detection has something to show in the demo.
//
// Usage (same environment variables as seed-demo.mjs):
//   node scripts/add-conflict.mjs PAYM-4
// Use the key of the "Alert when webhook retries are exhausted" issue (it is linked to the retry story).

const site = process.env.ATLASSIAN_SITE?.replace(/^https?:\/\//, '').replace(/\/$/, '');
const email = process.env.ATLASSIAN_EMAIL;
const token = process.env.ATLASSIAN_API_TOKEN;
const key = process.argv[2];
if (!site || !email || !token || !/^[A-Z][A-Z0-9_]+-\d+$/.test(key || '')) {
  console.error('Usage: node scripts/add-conflict.mjs ISSUE-KEY  (with ATLASSIAN_SITE, ATLASSIAN_EMAIL, ATLASSIAN_API_TOKEN set)');
  process.exit(1);
}

const text = 'After last week\'s 8 hour provider outage we agreed to raise the webhook retry cap to 10 attempts, so alerts only fire for genuinely lost payment webhooks.';
const res = await fetch(`https://${site}/rest/api/3/issue/${key}/comment`, {
  method: 'POST',
  headers: {
    Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ body: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } }),
});
if (!res.ok) {
  console.error(`Failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  process.exit(1);
}
console.log(`Added a conflicting decision to ${key}. Open the retry-policy issue's Rationale panel to see it flagged.`);
