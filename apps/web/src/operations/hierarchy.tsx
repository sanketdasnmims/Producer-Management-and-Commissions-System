import { addMonths } from '@pmc/domain';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { post } from '../api.js';
import { useCan, useSession } from '../session/session.js';
import { Tray, useDraft } from '../studio/draft.js';
import { LINE_NAMES, plural } from '../ui/format.js';
import { Drawer, Field, Load, Money, Page, Problem } from '../ui/ui.js';

interface Node {
  readonly id: string;
  readonly name: string;
  readonly level: string | null;
  readonly upperId: string | null;
  readonly premium: string;
}
interface Preview {
  readonly problems: string[];
  readonly from: string | null;
  readonly to: string;
  readonly peopleMoved: number;
  readonly premiumMoved: string;
}

/** HIE-12: choose an upline, see who and what moves, then add it to the changes. */
const MoveDrawer = ({
  node,
  nodes,
  close,
}: {
  readonly node: Node;
  readonly nodes: Node[];
  readonly close: () => void;
}) => {
  const { edit } = useDraft();
  const { today } = useSession();
  const start = addMonths(`${today.slice(0, 7)}-01`, 1);
  const [uplineId, setUpline] = useState('');
  const preview = useMutation({
    mutationFn: (id: string) =>
      post<Preview>('/hierarchy/preview', { partyId: node.id, uplineId: id, effectiveFrom: start }),
  });
  const upline = nodes.find((item) => item.id === uplineId);
  return (
    <Drawer title={`Move ${node.name}`} close={close}>
      <Field label="New upline">
        <select
          value={uplineId}
          onChange={(event) => {
            setUpline(event.target.value);
            if (event.target.value) preview.mutate(event.target.value);
          }}
        >
          <option value="">Choose</option>
          {nodes
            .filter((item) => item.id !== node.id)
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
        </select>
      </Field>
      <Problem error={preview.error} />
      {preview.data ? (
        preview.data.problems.length > 0 ? (
          <p className="note debit">{preview.data.problems.join(' ')}</p>
        ) : (
          <>
            <p className="note">
              {plural(preview.data.peopleMoved, 'person moves', 'people move')} from{' '}
              {preview.data.from ?? 'no upline'} to {preview.data.to}, with{' '}
              <Money value={preview.data.premiumMoved} /> of premium in force.
            </p>
            <div>
              <button
                className="button main"
                onClick={() => {
                  close();
                  edit({
                    type: 'MOVE_PRODUCER',
                    partyId: node.id,
                    partyName: node.name,
                    uplineId,
                    uplineName: upline?.name ?? '',
                    productLine: null,
                    effectiveFrom: start,
                  });
                }}
              >
                Choose a start date
              </button>
            </div>
          </>
        )
      ) : null}
    </Drawer>
  );
};

export const HierarchyPage = () => {
  const { today } = useSession();
  const canMove = useCan()('config.edit');
  const [date, setDate] = useState(today);
  const [line, setLine] = useState('');
  const [moving, setMoving] = useState<Node | null>(null);
  const branch = (nodes: Node[], upperId: string | null) => (
    <ul>
      {nodes
        .filter((node) => node.upperId === upperId)
        .map((node) => (
          <li key={node.id}>
            <div>
              <Link to={`/producers/${node.id}`} className="grow">
                {node.name}
              </Link>
              <span className="quiet small">{node.level}</span>
              <span className="number" style={{ minWidth: '7rem' }}>
                <Money value={node.premium} />
              </span>
              {canMove ? (
                <button
                  type="button"
                  className="button text"
                  data-agent={`party:${node.id}`}
                  aria-label={`Move ${node.name}`}
                  onClick={() => setMoving(node)}
                >
                  Move
                </button>
              ) : null}
            </div>
            {branch(nodes, node.id)}
          </li>
        ))}
    </ul>
  );
  return (
    <>
      <Page
        title="Hierarchy"
        lead="Who earns overrides on whom, as it stood on any day."
        actions={
          <>
            <Field label="On">
              <input
                type="date"
                value={date}
                onChange={(event) => event.target.value && setDate(event.target.value)}
              />
            </Field>
            <Field label="For">
              <select value={line} onChange={(event) => setLine(event.target.value)}>
                <option value="">Every line</option>
                {Object.entries(LINE_NAMES).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </>
        }
      >
        <Load<Node[]> path={`/hierarchy?date=${date}${line ? `&line=${line}` : ''}`}>
          {(nodes) => (
            <>
              <div className="tree ledger-wrap">{branch(nodes, null)}</div>
              {moving ? (
                <MoveDrawer node={moving} nodes={nodes} close={() => setMoving(null)} />
              ) : null}
            </>
          )}
        </Load>
      </Page>
      <Tray />
    </>
  );
};
