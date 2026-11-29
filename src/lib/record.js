// Builds the Jira comment that records a decision. Pure, so it is unit tested.
// The wording is chosen so Rationale's own classifier reads it back as a decision with a reason.

const clean = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '').slice(0, max);

export function validateDecision({ decision, reason, rejected }) {
  const d = clean(decision, 400);
  if (d.length < 5) return { error: 'Describe the decision in at least a few words.' };
  return { decision: d, reason: clean(reason, 400), rejected: clean(rejected, 300) };
}

const text = (t, marks) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) });
const para = (...content) => ({ type: 'paragraph', content });

/** ADF body for the comment. */
export function decisionCommentBody({ decision, reason, rejected }) {
  const first = reason ? `${decision} because ${reason}.` : `${decision}.`;
  const content = [para(text('Decision: ', [{ type: 'strong' }]), text(first))];
  if (rejected) content.push(para(text('Rejected alternatives: ', [{ type: 'strong' }]), text(`${rejected}.`)));
  content.push(para(text('Recorded with Rationale.', [{ type: 'em' }])));
  return { type: 'doc', version: 1, content };
}
