// Thin wrappers around the Jira and Confluence REST APIs.
// All calls run as the current user, so the trail only ever shows what that user may see.
import api, { route } from '@forge/api';
import { keywords, quoteQuery, storageToText } from './text.js';

const ISSUE_FIELDS = ['summary', 'status', 'issuetype', 'resolution', 'resolutiondate', 'assignee',
  'reporter', 'created', 'updated', 'description', 'issuelinks', 'parent', 'labels', 'fixVersions'];
const LINKED_FIELDS = ['summary', 'status', 'resolution', 'resolutiondate', 'assignee', 'updated'];
const DECISION_LABELS = ['decision', 'decisions', 'decision-log', 'adr', 'architecture-decision'];
const MAX_LINKED = 8;
const MAX_PAGES = 6;

async function asJson(res, what) {
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`${what} failed (${res.status}): ${body.slice(0, 200)}`);
  }
  return res.json();
}

/** Log a failed optional lookup (visible in `forge logs`) and continue with a fallback value. */
const warn = (what, fallback) => (err) => {
  console.warn(`Rationale: ${what} failed: ${err?.message || err}`);
  return fallback;
};

const jira = (r, opts) => api.asUser().requestJira(r, { headers: { Accept: 'application/json' }, ...opts });
const confluence = (r, opts) => api.asUser().requestConfluence(r, { headers: { Accept: 'application/json' }, ...opts });

/**
 * The site's browser URL (https://your-site.atlassian.net). Inside Forge, Jira's `self` links point at
 * api.atlassian.com, which users cannot open, so links must be built from serverInfo instead.
 */
export async function getSiteUrl() {
  try {
    const info = await asJson(await jira(route`/rest/api/3/serverInfo`), 'Reading site info');
    return info?.baseUrl?.replace(/\/$/, '') || '';
  } catch {
    return '';
  }
}

export async function getIssue(key) {
  const res = await jira(route`/rest/api/3/issue/${key}?fields=${ISSUE_FIELDS.join(',')}&expand=changelog`);
  return asJson(res, `Reading issue ${key}`);
}

export async function addComment(key, body) {
  const res = await jira(route`/rest/api/3/issue/${key}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  });
  return asJson(res, `Adding a comment to ${key}`);
}

export async function getComments(key, max = 50) {
  const res = await jira(route`/rest/api/3/issue/${key}/comment?maxResults=${max}&orderBy=created`);
  const data = await asJson(res, `Reading comments on ${key}`);
  return data?.comments || [];
}

export async function getLinkedWithComments(issue) {
  const f = issue.fields || {};
  const keys = [
    f.parent?.key,
    ...(f.issuelinks || []).map((l) => (l.outwardIssue || l.inwardIssue)?.key),
  ].filter(Boolean);
  const unique = [...new Set(keys)].slice(0, MAX_LINKED);
  const results = await Promise.allSettled(unique.map(async (k) => {
    const res = await jira(route`/rest/api/3/issue/${k}?fields=${LINKED_FIELDS.join(',')}`);
    const li = await asJson(res, `Reading ${k}`);
    if (!li) return null;
    return { issue: li, comments: await getComments(k, 30) };
  }));
  return results.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
}

/** Remote links on the issue that point at Confluence pages ("mentioned in", "wiki page"). */
async function getLinkedPageIds(key) {
  const res = await jira(route`/rest/api/3/issue/${key}/remotelink`);
  const links = (await asJson(res, `Reading remote links on ${key}`)) || [];
  const ids = [];
  for (const l of links) {
    const url = l.object?.url || '';
    const m = url.match(/pageId=(\d+)/) || url.match(/\/pages\/(\d+)/);
    if (m && (l.application?.type?.includes('confluence') || url.includes('/wiki/'))) ids.push(m[1]);
  }
  return ids;
}

async function cqlSearch(cql, limit = MAX_PAGES) {
  const res = await confluence(route`/wiki/rest/api/search?cql=${cql}&limit=${limit}`);
  const data = await asJson(res, 'Searching Confluence');
  if (!data) return [];
  const base = data._links?.base || '';
  return (data.results || [])
    .filter((r) => r.content?.id && r.content?.type === 'page')
    .map((r) => ({
      id: r.content.id,
      title: r.content.title || r.title,
      url: base + (r.url || r.content._links?.webui || ''),
      excerpt: r.excerpt || '',
      lastModified: r.lastModified || null,
    }));
}

/** Short summaries for a list of issue keys (skips keys the user cannot see). */
export async function getIssuesBrief(keys) {
  const unique = [...new Set(keys)].slice(0, 12);
  const results = await Promise.allSettled(unique.map(async (k) => {
    const res = await jira(route`/rest/api/3/issue/${k}?fields=summary,status,assignee,resolution`);
    return asJson(res, `Reading ${k}`);
  }));
  return results.filter((r) => r.status === 'fulfilled' && r.value).map((r) => r.value);
}

export async function getPageBody(id) {
  const res = await confluence(route`/wiki/api/v2/pages/${id}?body-format=storage`);
  const page = await asJson(res, `Reading page ${id}`);
  if (!page) return null;
  return {
    id: page.id,
    title: page.title,
    text: storageToText(page.body?.storage?.value || ''),
    lastModified: page.version?.createdAt || page.createdAt || null,
    authorId: page.version?.authorId || page.authorId || null,
    webui: page._links?.webui || '',
    base: page._links?.base || '',
  };
}

/** Confluence pages relevant to an issue: explicitly linked, mentioning the key, or decision pages on the same topic. */
export async function getRelatedPages(issue) {
  const key = issue.key;
  const words = keywords(issue.fields?.summary);
  const labelClause = `label in (${DECISION_LABELS.map(quoteQuery).join(',')})`;
  const topicClause = words.length ? ` OR (${labelClause} AND text ~ ${quoteQuery(words.join(' '))})` : '';
  const cql = `type = page AND (text ~ ${quoteQuery(key)}${topicClause}) ORDER BY lastmodified DESC`;

  const [linkedIds, found] = await Promise.all([
    getLinkedPageIds(key).catch(warn('remote links', [])),
    cqlSearch(cql).catch(warn('Confluence search', [])),
  ]);

  const via = new Map();
  for (const id of linkedIds) via.set(id, 'linked from issue');
  for (const p of found) if (!via.has(p.id)) via.set(p.id, p.excerpt.includes(key) ? `mentions ${key}` : 'decision page on this topic');

  const ids = [...via.keys()].slice(0, MAX_PAGES);
  const searchMeta = new Map(found.map((p) => [p.id, p]));
  const bodies = await Promise.allSettled(ids.map(getPageBody));
  bodies.forEach((b, i) => { if (b.status === 'rejected') console.warn(`Rationale: reading page ${ids[i]} failed: ${b.reason?.message}`); });
  console.log(`Rationale: ${key} pages linked=${linkedIds.length} found=${found.length} read=${bodies.filter((b) => b.status === 'fulfilled' && b.value).length}`);
  return bodies
    .map((r, i) => (r.status === 'fulfilled' && r.value ? { ...r.value, via: via.get(ids[i]) } : null))
    .filter(Boolean)
    .map((p) => ({
      id: p.id,
      title: p.title,
      text: p.text,
      lastModified: p.lastModified,
      author: p.authorId ? { accountId: p.authorId, displayName: null } : null,
      url: searchMeta.get(p.id)?.url || (p.base + p.webui),
      via: p.via,
    }));
}

/** Resolve display names for Confluence authors (Confluence v2 only returns account ids). */
export async function resolveUsers(accountIds) {
  const unique = [...new Set(accountIds.filter(Boolean))].slice(0, 20);
  const entries = await Promise.allSettled(unique.map(async (id) => {
    const res = await jira(route`/rest/api/3/user?accountId=${id}`);
    const u = await asJson(res, 'Reading user');
    return [id, u?.displayName || 'Unknown'];
  }));
  return new Map(entries.filter((e) => e.status === 'fulfilled').map((e) => e.value));
}

/** Topic search across Confluence decision pages and Jira issues whose comments record decisions. */
export async function searchTopic(topic, limit = 8) {
  const q = quoteQuery(topic);
  const labelClause = `label in (${DECISION_LABELS.map(quoteQuery).join(',')})`;
  const cql = `type = page AND text ~ ${q} AND (${labelClause} OR title ~ "decision" OR title ~ "ADR" OR text ~ "decided") ORDER BY lastmodified DESC`;
  const jql = `text ~ ${q} AND (comment ~ "decided" OR comment ~ "agreed" OR comment ~ "decision" OR resolution in ("Won't Do", "Won't Fix")) ORDER BY updated DESC`;

  const [pages, issues] = await Promise.all([
    cqlSearch(cql, limit).catch(warn('Confluence topic search', [])),
    jira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, maxResults: limit, fields: ['summary', 'status', 'resolution', 'updated'] }),
    }).then((r) => asJson(r, 'Searching Jira')).catch(() => null),
  ]);
  return { pages, issues: issues?.issues || [] };
}
