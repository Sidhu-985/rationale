import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Heading, Inline, Label, Link, Lozenge, SectionMessage, Spinner, Stack, Tab, TabList,
  TabPanel, Tabs, Text, TextArea, Textfield, User, xcss,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';

const KIND = {
  decision: { label: 'Decision', appearance: 'success' },
  rejected: { label: 'Rejected', appearance: 'removed' },
  question: { label: 'Open question', appearance: 'moved' },
  change: { label: 'Scope change', appearance: 'default' },
};
const CONFIDENCE = {
  strong: { label: 'Strong evidence', appearance: 'success' },
  partial: { label: 'Partial evidence', appearance: 'inprogress' },
  thin: { label: 'Thin evidence', appearance: 'moved' },
};

const cardStyle = xcss({
  padding: 'space.150',
  borderRadius: 'border.radius',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
});

const formatDate = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

function Who({ who }) {
  if (!who) return null;
  return who.accountId ? <User accountId={who.accountId} /> : <Text>{who.displayName}</Text>;
}

function EventCard({ event }) {
  const kind = KIND[event.kind] || KIND.change;
  return (
    <Box xcss={cardStyle}>
      <Stack space="space.075">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance={kind.appearance}>{kind.label}</Lozenge>
          <Text size="small" color="color.text.subtle">{formatDate(event.at)}</Text>
          {event.hasRationale ? <Lozenge>has reason</Lozenge> : null}
        </Inline>
        <Text>{event.text}</Text>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Who who={event.who} />
          {event.source?.url
            ? <Link href={event.source.url} openNewTab>{event.source.label}</Link>
            : <Text size="small">{event.source?.label}</Text>}
        </Inline>
      </Stack>
    </Box>
  );
}

function EventList({ events, empty }) {
  if (!events.length) return <Text color="color.text.subtle">{empty}</Text>;
  return <Stack space="space.100">{events.map((e, i) => <EventCard key={`${e.at}-${i}`} event={e} />)}</Stack>;
}

function ConflictCard({ conflict }) {
  return (
    <Box xcss={cardStyle}>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Lozenge appearance="removed" isBold>Conflict</Lozenge>
          <Text weight="bold">{conflict.reason}</Text>
        </Inline>
        <EventCard event={conflict.earlier} />
        <Text size="small" color="color.text.subtle">…later superseded or contradicted by…</Text>
        <EventCard event={conflict.later} />
      </Stack>
    </Box>
  );
}

function RecordDecision({ onRecorded }) {
  const [open, setOpen] = useState(false);
  const [decision, setDecision] = useState('');
  const [reason, setReason] = useState('');
  const [rejected, setRejected] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState(null);

  if (!open) {
    return (
      <Inline space="space.100" alignBlock="center">
        <Button appearance="primary" onClick={() => { setOpen(true); setMessage(null); }}>Record a decision</Button>
        {message ? <Text color="color.text.success">{message}</Text> : null}
      </Inline>
    );
  }

  const save = () => {
    setBusy(true);
    invoke('recordDecision', { decision, reason, rejected })
      .then((res) => {
        if (res?.error) { setMessage(res.error); return; }
        setOpen(false);
        setDecision(''); setReason(''); setRejected('');
        setMessage('Decision recorded as a comment.');
        // Ask Jira to reload the issue so the new comment appears in Activity without a manual refresh.
        view.refresh().catch(() => {});
        onRecorded();
      })
      .catch((e) => setMessage(e.message || String(e)))
      .finally(() => setBusy(false));
  };

  return (
    <Box xcss={cardStyle}>
      <Stack space="space.100">
        <Heading size="xsmall">Record a decision</Heading>
        <Text size="small" color="color.text.subtle">Saved as a comment on this issue, so the next person can see why.</Text>
        <Label labelFor="rationale-decision">What was decided?</Label>
        <Textfield id="rationale-decision" value={decision} placeholder="Cap webhook retries at 5 attempts" onChange={(e) => setDecision(e.target.value)} />
        <Label labelFor="rationale-reason">Why?</Label>
        <TextArea id="rationale-reason" value={reason} placeholder="It covers 99% of provider outages without hitting rate limits" onChange={(e) => setReason(e.target.value)} />
        <Label labelFor="rationale-rejected">Alternatives ruled out (optional)</Label>
        <Textfield id="rationale-rejected" value={rejected} placeholder="Infinite retries, Kafka" onChange={(e) => setRejected(e.target.value)} />
        {message ? <Text color="color.text.danger">{message}</Text> : null}
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={busy || decision.trim().length < 5} onClick={save}>{busy ? 'Saving…' : 'Save decision'}</Button>
          <Button appearance="subtle" onClick={() => setOpen(false)}>Cancel</Button>
        </Inline>
      </Stack>
    </Box>
  );
}

function Overview({ trail, reload }) {
  const conf = CONFIDENCE[trail.summary.confidence];
  const s = trail.summary;
  const latest = trail.decisions.at(-1);
  const n = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
  return (
    <Stack space="space.150">
      <Inline space="space.100" shouldWrap>
        <Lozenge appearance={conf.appearance} isBold>{conf.label}</Lozenge>
        <Lozenge appearance="success">{n(s.decisions, 'decision')}</Lozenge>
        <Lozenge appearance="removed">{`${s.rejected} rejected`}</Lozenge>
        <Lozenge appearance="moved">{n(s.openQuestions, 'open question')}</Lozenge>
        {s.conflicts ? <Lozenge appearance="removed" isBold>{n(s.conflicts, 'conflict')}</Lozenge> : null}
        <Lozenge>{`${n(s.relatedIssues, 'related issue')} · ${n(s.pages, 'page')}`}</Lozenge>
      </Inline>
      {trail.conflicts.length
        ? (
          <SectionMessage appearance="error" title="Decisions that contradict each other">
            <Stack space="space.050">
              {trail.conflicts.slice(0, 2).map((c, i) => <Text key={i}>{`• ${c.reason} (${c.earlier.source.label} → ${c.later.source.label})`}</Text>)}
              <Text size="small">Check that everyone is working from the latest decision. See the Conflicts tab.</Text>
            </Stack>
          </SectionMessage>
        )
        : null}
      {latest
        ? (
          <Stack space="space.050">
            <Heading size="xsmall">Most recent decision</Heading>
            <EventCard event={latest} />
          </Stack>
        )
        : (
          <SectionMessage appearance="warning" title="No recorded decisions found">
            <Text>Nobody wrote down why this work looks the way it does. Ask the people below, then record the answer in a comment starting with "Decision:".</Text>
          </SectionMessage>
        )}
      {trail.openQuestions.length
        ? (
          <SectionMessage appearance="information" title="Unresolved questions">
            <Stack space="space.050">{trail.openQuestions.slice(0, 3).map((q, i) => <Text key={i}>{`• ${q.text}`}</Text>)}</Stack>
          </SectionMessage>
        )
        : null}
      <RecordDecision onRecorded={reload} />
      <Text size="small" color="color.text.subtle">Tip: open Rovo chat and ask the Rationale agent "Why is this issue the way it is?" for a written explanation.</Text>
    </Stack>
  );
}

function People({ owners }) {
  if (!owners.length) return <Text color="color.text.subtle">No people found.</Text>;
  return (
    <Stack space="space.100">
      {owners.map((o) => (
        <Inline key={o.accountId || o.displayName} space="space.100" alignBlock="center" shouldWrap>
          {o.accountId ? <User accountId={o.accountId} /> : <Text>{o.displayName}</Text>}
          {o.decisions ? <Lozenge appearance="success">{`${o.decisions} decision${o.decisions === 1 ? '' : 's'}`}</Lozenge> : null}
          {o.roles.filter((r) => r !== 'decided').map((r) => <Lozenge key={r}>{r}</Lozenge>)}
        </Inline>
      ))}
    </Stack>
  );
}

function Sources({ trail }) {
  return (
    <Stack space="space.150">
      <Heading size="xsmall">Related issues</Heading>
      {trail.related.length
        ? trail.related.map((r) => (
          <Inline key={r.key} space="space.100" alignBlock="center" shouldWrap>
            <Text size="small" color="color.text.subtle">{r.relation}</Text>
            <Link href={r.url} openNewTab>{`${r.key} ${r.summary}`}</Link>
            <Lozenge>{r.status}</Lozenge>
          </Inline>
        ))
        : <Text color="color.text.subtle">No linked issues.</Text>}
      <Heading size="xsmall">Confluence pages</Heading>
      {trail.pages.length
        ? trail.pages.map((p) => (
          <Inline key={p.id} space="space.100" alignBlock="center" shouldWrap>
            <Link href={p.url} openNewTab>{p.title}</Link>
            <Text size="small" color="color.text.subtle">{p.via}</Text>
          </Inline>
        ))
        : <Text color="color.text.subtle">No related pages. Link a decision page to this issue, or label pages "decision".</Text>}
    </Stack>
  );
}

function App() {
  const [trail, setTrail] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);

  // A quiet reload keeps the current view (and any confirmation message) on screen while data refreshes.
  const load = (quiet) => {
    if (quiet !== true) setLoading(true);
    setError(null);
    invoke('getTrail')
      .then((res) => (res?.error ? setError(res.error) : setTrail(res)))
      .catch((e) => setError(e.message || String(e)))
      .finally(() => setLoading(false));
  };
  useEffect(() => load(), []);

  if (loading) return <Inline space="space.100" alignBlock="center"><Spinner size="medium" /><Text>Tracing decisions across Jira and Confluence…</Text></Inline>;
  if (error) {
    return (
      <SectionMessage appearance="error" title="Rationale could not build the trail">
        <Text>{error}</Text>
        <Button onClick={() => load()}>Try again</Button>
      </SectionMessage>
    );
  }

  return (
    <Tabs id="rationale-tabs">
      <TabList>
        <Tab>Overview</Tab>
        <Tab>{`Timeline (${trail.timeline.length})`}</Tab>
        <Tab>{`Rejected (${trail.rejected.length})`}</Tab>
        <Tab>{`Conflicts (${trail.conflicts.length})`}</Tab>
        <Tab>People</Tab>
        <Tab>Sources</Tab>
      </TabList>
      <TabPanel><Box paddingBlock="space.150"><Overview trail={trail} reload={() => load(true)} /></Box></TabPanel>
      <TabPanel><Box paddingBlock="space.150"><EventList events={trail.timeline} empty="Nothing recorded yet." /></Box></TabPanel>
      <TabPanel><Box paddingBlock="space.150"><EventList events={trail.rejected} empty="No rejected alternatives were recorded." /></Box></TabPanel>
      <TabPanel>
        <Box paddingBlock="space.150">
          <Stack space="space.150">
            {trail.conflicts.length
              ? trail.conflicts.map((c, i) => <ConflictCard key={i} conflict={c} />)
              : <Text color="color.text.subtle">No open conflicts between decisions.</Text>}
            {trail.superseded.length
              ? (
                <Stack space="space.100">
                  <Heading size="xsmall">Resolved: decisions that were deliberately replaced</Heading>
                  {trail.superseded.map((c, i) => (
                    <Box key={i} xcss={cardStyle}>
                      <Stack space="space.050">
                        <Inline space="space.100" alignBlock="center" shouldWrap>
                          <Lozenge appearance="success">Resolved</Lozenge>
                          <Text weight="bold">{c.reason}</Text>
                        </Inline>
                        <Text size="small" color="color.text.subtle">{`Old: ${c.earlier.text}`}</Text>
                        <Text size="small">{`Current: ${c.later.text}`}</Text>
                      </Stack>
                    </Box>
                  ))}
                </Stack>
              )
              : null}
          </Stack>
        </Box>
      </TabPanel>
      <TabPanel><Box paddingBlock="space.150"><People owners={trail.owners} /></Box></TabPanel>
      <TabPanel><Box paddingBlock="space.150"><Sources trail={trail} /></Box></TabPanel>
    </Tabs>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
