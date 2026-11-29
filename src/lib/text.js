// Pure text helpers: no Forge imports, so these run under `node --test`.

/** Flatten an Atlassian Document Format (ADF) node, plain string or null into text. */
export function adfToText(node) {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  const { type, text, content, attrs } = node;
  if (type === 'text') return text || '';
  if (type === 'hardBreak') return '\n';
  if (type === 'mention') return attrs?.text || '@someone';
  if (type === 'inlineCard' || type === 'blockCard') return attrs?.url || '';
  if (type === 'emoji') return attrs?.text || '';
  const inner = adfToText(content || []);
  const isBlock = ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock',
    'decisionItem', 'taskItem', 'panel', 'tableRow'].includes(type);
  // Prefix Confluence/Jira native decision items so the classifier sees them as decisions.
  if (type === 'decisionItem') return `Decision: ${inner}\n`;
  return isBlock ? `${inner}\n` : inner;
}

/** Strip Confluence storage-format XHTML to text, keeping native decision items recognisable. */
export function storageToText(xhtml) {
  if (!xhtml) return '';
  return xhtml
    .replace(/<ac:task-body>|<ac:adf-content>/gi, '')
    .replace(/<ac:adf-node type="decision-item"[^>]*>/gi, '\nDecision: ')
    .replace(/<(br|\/p|\/li|\/h\d|\/tr|\/div)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&rsquo;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

/** Split text into sentence-ish units, keeping line breaks as boundaries. */
export function splitSentences(text) {
  return (text || '')
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 8);
}

const PATTERNS = {
  decision: /\b(decision(?=\s*:)|we(?:'ve| have)? decided|decided to|(?:we )?agreed (?:to|that|on)|we(?:'ll| will| are going to) (?:go|use|ship|keep|move)|going with|settled on|final call|signed off|approved (?:the|this)|chose|chosen|we(?:'ll| will) stick with|let'?s go with)\b/i,
  rejected: /\b(rejected|ruled out|decided against|won'?t (?:do|fix|support|implement)|not going (?:to|with|ahead)|instead of|in favou?r of|dropped|descoped|out of scope|abandon(?:ed)?|no longer (?:needed|planned))\b/i,
  rationale: /\b(because|due to|since|so that|trade-?offs?|in order to|the reason|given that|otherwise|risk of|cost of)\b/i,
  question: /\b(should we|do we|can we|open question|tbd|to be decided|not sure|unclear|need(?:s)? to decide|undecided|pending decision)\b/i,
};

/**
 * Classify one sentence. Returns null when the sentence carries no decision signal.
 * kind: 'decision' | 'rejected' | 'question'
 */
export function classifySentence(sentence) {
  const s = sentence || '';
  const isDecision = PATTERNS.decision.test(s);
  const isRejected = PATTERNS.rejected.test(s);
  // A real question either ends with "?" or is long enough to say what is undecided;
  // short fragments like "Not sure yet." only echo a question asked just before them.
  const isQuestion = /\?\s*$/.test(s) || (PATTERNS.question.test(s) && s.length >= 25);
  const hasRationale = PATTERNS.rationale.test(s);

  let kind = null;
  let score = 0;
  if (isRejected) { kind = 'rejected'; score = 3; }
  if (isDecision) { kind = isRejected && !/\bdecision:/i.test(s) ? 'rejected' : 'decision'; score = 3; }
  if (!kind && isQuestion) { kind = 'question'; score = 1; }
  if (!kind) return null;
  if (hasRationale) score += 1;
  if (/^decision:/i.test(s)) score += 2;
  return { kind, score, hasRationale };
}

/** Extract the strongest decision signals from a block of text. */
export function extractSignals(text, { max = 4 } = {}) {
  const out = [];
  const sentences = splitSentences(text);
  sentences.forEach((sentence, i) => {
    const c = classifySentence(sentence);
    if (!c) return;
    // "Kafka topic with consumer retries. Rejected due to ops cost." — the verdict has no subject,
    // so keep the previous sentence with it or the reader cannot tell what was rejected.
    const needsSubject = /^(rejected|ruled out|dropped|declined|abandoned|not chosen|chosen|approved|accepted)\b/i.test(sentence);
    const full = needsSubject && i > 0 ? `${sentences[i - 1].replace(/[.:;]$/, '')}: ${sentence}` : sentence;
    out.push({ ...c, text: truncate(full, 280) });
  });
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

const STOP = new Set(('a an and are as at be but by for from has have in into is it its of on or that the this to was were will with ' +
  'should we our can need needs add update fix make new support use using when not via issue task story bug epic ' +
  'agreed agree decided decide decision going will would also just then than they them all any after before because ' +
  'last next week weeks day days now still only more less some instead ' +
  'forever number show way thing things lot much many really maybe yet sure').split(' '));

/** Pick distinctive keywords from an issue summary for related-page search. */
export function keywords(text, max = 4) {
  const seen = new Set();
  return (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w) && !/^\d+$/.test(w))
    .filter((w) => (seen.has(w) ? false : seen.add(w)))
    .slice(0, max);
}

/** Escape a value for use inside a double-quoted JQL/CQL string. */
export function quoteQuery(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function truncate(s, n) {
  if (!s) return '';
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
}

const UNIT = '(attempts?|retries|tries|times|requests?|ms|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|days?|weeks?|%|percent|mb|gb|tb|users?|nodes?|replicas?|instances?|workers?|threads?|points?)';
const QUANTITY = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${UNIT}(?![a-z])`, 'gi');

/** Quantities stated in a sentence, grouped by normalised unit: { attempt: ['5'], hour: ['8'] } */
export function quantities(text) {
  const out = {};
  for (const m of (text || '').matchAll(QUANTITY)) {
    let unit = m[2].toLowerCase();
    if (unit === 'retries') unit = 'retry';
    else if (unit !== 'ms' && unit !== '%' && unit.endsWith('s')) unit = unit.slice(0, -1);
    if (unit === 'min') unit = 'minute';
    if (unit === 'sec') unit = 'second';
    if (unit === 'percent') unit = '%';
    if (['retry', 'trie', 'time'].includes(unit)) unit = 'attempt';
    (out[unit] ||= []).push(m[1]);
  }
  return out;
}

/** Shared distinctive words between two sentences (used to decide whether they are about the same thing). */
export function topicOverlap(a, b) {
  const wa = new Set(keywords(a, 25).map(stem));
  return [...new Set(keywords(b, 25).map(stem))].filter((w) => wa.has(w));
}

/** Very light English stemming so "capped retries" and "retry cap" are recognised as the same subject. */
export function stem(word) {
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  for (const suffix of ['ing', 'ed']) {
    if (w.length > suffix.length + 2 && w.endsWith(suffix)) {
      w = w.slice(0, -suffix.length);
      if (w.length > 2 && w.at(-1) === w.at(-2) && !'ls'.includes(w.at(-1))) w = w.slice(0, -1); // capped → cap
      return w;
    }
  }
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** Jira issue keys mentioned in free text. */
export function issueKeysIn(text) {
  return [...new Set((text || '').match(/\b[A-Z][A-Z0-9_]{1,9}-\d{1,7}\b/g) || [])];
}

/**
 * Milliseconds since epoch for Jira ("2026-11-29T19:05:00.000+0530") and Confluence ("…Z") timestamps.
 * Comparing the raw strings is wrong across time zones, so always compare through this.
 */
export function toTime(at) {
  if (!at) return 0;
  const t = Date.parse(String(at).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(t) ? 0 : t;
}

export function isIssueKey(value) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]+-\d+$/.test(value.trim().toUpperCase());
}
