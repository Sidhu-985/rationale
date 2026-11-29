import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Heading, Inline, Link, Lozenge, SectionMessage, Spinner, Stack, Text, User, xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const cardStyle = xcss({
  padding: 'space.100',
  borderRadius: 'border.radius',
  borderColor: 'color.border',
  borderWidth: 'border.width',
  borderStyle: 'solid',
});

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

const STATUS = { done: 'success', indeterminate: 'inprogress', new: 'default' };

function Lines({ title, items, appearance }) {
  if (!items.length) return null;
  return (
    <Stack space="space.075">
      <Heading size="xsmall">{title}</Heading>
      {items.map((e, i) => (
        <Box key={i} xcss={cardStyle}>
          <Inline space="space.100" alignBlock="start">
            <Lozenge appearance={appearance}>{title.replace(/s$/, '')}</Lozenge>
            <Text>{e.text}</Text>
          </Inline>
        </Box>
      ))}
    </Stack>
  );
}

function App() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    invoke('getPageTrail')
      .then((res) => (res?.error ? setError(res.error) : setData(res)))
      .catch((e) => setError(e.message || String(e)));
  }, []);

  if (error) return <SectionMessage appearance="error" title="Rationale could not read this page"><Text>{error}</Text></SectionMessage>;
  if (!data) return <Inline space="space.100" alignBlock="center"><Spinner /><Text>Reading decisions on this page…</Text></Inline>;

  const s = data.summary;
  return (
    <Stack space="space.200">
      <Inline space="space.100" shouldWrap>
        <Lozenge appearance="success">{plural(s.decisions, 'decision')}</Lozenge>
        <Lozenge appearance="removed">{`${s.rejected} rejected`}</Lozenge>
        <Lozenge appearance="moved">{plural(s.openQuestions, 'open question')}</Lozenge>
        <Lozenge>{`${s.issuesDone}/${s.issues} linked issues done`}</Lozenge>
      </Inline>

      {data.outdated.length
        ? (
          <SectionMessage appearance="warning" title="This page is out of date">
            <Stack space="space.100">
              {data.outdated.map((c, i) => (
                <Stack key={i} space="space.050">
                  <Text>{`${c.reason}. Jira has a newer decision:`}</Text>
                  <Text weight="bold">{c.later.text}</Text>
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    {c.later.source.url ? <Link href={c.later.source.url} openNewTab>{c.later.source.label}</Link> : <Text>{c.later.source.label}</Text>}
                    {c.resolved ? <Lozenge appearance="success">confirmed in Jira</Lozenge> : <Lozenge appearance="removed">not yet confirmed</Lozenge>}
                  </Inline>
                </Stack>
              ))}
              <Text size="small">Update this page so readers are not working from the old decision.</Text>
            </Stack>
          </SectionMessage>
        )
        : null}
      {s.unimplemented
        ? (
          <SectionMessage appearance="warning" title="Decided, but no Jira work found">
            <Text>This page records decisions but mentions no Jira issues. Add the issue keys that implement them so the reasoning stays connected to the work.</Text>
          </SectionMessage>
        )
        : null}
      {data.conflicts.length
        ? (
          <SectionMessage appearance="error" title="Decisions on this page contradict each other">
            <Stack space="space.050">{data.conflicts.map((c, i) => <Text key={i}>{`• ${c.reason}`}</Text>)}</Stack>
          </SectionMessage>
        )
        : null}

      <Lines title="Decisions" items={data.decisions} appearance="success" />
      <Lines title="Rejected" items={data.rejected} appearance="removed" />
      <Lines title="Open questions" items={data.openQuestions} appearance="moved" />

      <Stack space="space.075">
        <Heading size="xsmall">Jira work on this page</Heading>
        {data.work.length
          ? data.work.map((w) => (
            <Inline key={w.key} space="space.100" alignBlock="center" shouldWrap>
              <Link href={w.url} openNewTab>{`${w.key} ${w.summary}`}</Link>
              <Lozenge appearance={STATUS[w.statusCategory] || 'default'}>{w.resolution || w.status}</Lozenge>
              {w.assignee ? <User accountId={w.assignee.accountId} /> : <Text size="small" color="color.text.subtle">Unassigned</Text>}
            </Inline>
          ))
          : <Text color="color.text.subtle">No Jira issues are mentioned on this page.</Text>}
      </Stack>
    </Stack>
  );
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
