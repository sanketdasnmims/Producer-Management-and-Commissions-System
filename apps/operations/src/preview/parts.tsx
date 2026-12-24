import {
  type Line,
  Drawer,
  Load,
  Money,
  Problem,
  Table,
  Tag,
  Trace,
  kindName,
  showDate,
  useAct,
} from '@pmc/ui';
import { type ReactNode, useEffect, useRef, useState } from 'react';

export const Sim = () => (
  <span className="sim" title="Sample answers. No outside service is called.">
    Simulated
  </span>
);

/**
 * FIX-45: keeps every letter at once in the box itself, and tells the list a moment later. The list
 * and the address used to write back into the box, which dropped letters typed quickly.
 */
export const Find = ({
  label,
  hint,
  value,
  change,
}: {
  readonly label: string;
  readonly hint: string;
  readonly value: string;
  readonly change: (text: string) => void;
}) => {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  const send = useRef(change);
  send.current = change;
  useEffect(() => {
    // Changed from outside, such as by a saved view.
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);
  useEffect(() => {
    if (text === sent.current) return;
    const timer = window.setTimeout(() => {
      sent.current = text;
      send.current(text);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [text]);
  return (
    <input
      className="search"
      type="search"
      aria-label={label}
      placeholder={hint}
      value={text}
      onChange={(event) => setText(event.target.value)}
    />
  );
};

export const LineTable = ({
  lines,
  showParty = false,
  empty = 'No commission yet.',
}: {
  readonly lines: Line[];
  readonly showParty?: boolean;
  readonly empty?: string;
}) => {
  const [open, setOpen] = useState<Line | null>(null);
  return (
    <>
      <Table
        label="Commission lines"
        empty={empty}
        rows={lines}
        rowKey={(line) => line.id}
        open={setOpen}
        columns={[
          {
            name: showParty ? 'Paid to' : 'Policy',
            show: (line) => (showParty ? line.partyName : (line.policyNumber ?? 'No policy')),
          },
          { name: 'What', show: (line) => kindName(line.kind) },
          { name: 'Earned', show: (line) => showDate(line.earnedOn) },
          {
            name: 'Status',
            show: (line) =>
              line.holdReason ? (
                <Tag tone="wait">Held</Tag>
              ) : (
                <Tag tone={line.runId ? 'good' : 'plain'}>
                  {line.runId ? 'In a run' : 'Next run'}
                </Tag>
              ),
          },
          { name: 'Amount', number: true, show: (line) => <Money value={line.amount} /> },
        ]}
      />
      {open ? (
        <Drawer
          title={`${open.partyName}, ${open.policyNumber ?? kindName(open.kind)}`}
          close={() => setOpen(null)}
        >
          {open.holdReason ? <p className="note hold">Held: {open.holdReason}</p> : null}
          <Trace steps={open.trace} />
        </Drawer>
      ) : null}
    </>
  );
};

interface Note {
  readonly id: string;
  readonly body: string;
  readonly author: string;
  readonly at: string;
}

/** Notes between colleagues. Producers never see them. */
export const Notes = ({
  type,
  id,
}: {
  readonly type: 'party' | 'policy' | 'onboarding_case';
  readonly id: string;
}) => {
  const [text, setText] = useState('');
  const add = useAct(() => setText(''));
  return (
    <>
      <form
        className="stack tight"
        onSubmit={(event) => {
          event.preventDefault();
          add.mutate({ path: '/notes', body: { type, id, body: text }, said: 'Note added' });
        }}
      >
        <div className="field">
          <textarea
            rows={2}
            aria-label="New note"
            placeholder="Write a note for your colleagues"
            required
            value={text}
            onChange={(event) => setText(event.target.value)}
          />
        </div>
        <Problem error={add.error} />
        <div>
          <button className="button" disabled={add.isPending || !text.trim()}>
            Add note
          </button>
        </div>
      </form>
      <Load<Note[]> path={`/notes?type=${type}&id=${id}`}>
        {(notes) =>
          notes.length === 0 ? (
            <p className="quiet">No notes yet.</p>
          ) : (
            <ul className="rows">
              {notes.map((note) => (
                <li key={note.id}>
                  <div className="grow">
                    <p style={{ whiteSpace: 'pre-wrap' }}>{note.body}</p>
                    <p className="quiet small">
                      {note.author}, {showDate(note.at)}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </Load>
    </>
  );
};

/** Old and new values of one change, shown only when something was replaced. */
const shown = (value: unknown): string =>
  value === null || value === undefined
    ? 'nothing'
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
export const changedValues = (
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
): ReactNode =>
  before && after
    ? Object.keys(after)
        .filter((key) => key in before && shown(before[key]) !== shown(after[key]))
        .slice(0, 6)
        .map((key) => (
          <div key={key} className="quiet small">
            {key.replace(/([A-Z])/g, ' $1').toLowerCase()}: {shown(before[key])} to{' '}
            {shown(after[key])}
          </div>
        ))
    : null;
