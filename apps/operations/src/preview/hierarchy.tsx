import {
  Details,
  Drawer,
  EffectNote,
  Field,
  LINE_NAMES,
  type PayEffect,
  kindName,
  Load,
  Money,
  Page,
  Pills,
  Problem,
  Section,
  Table,
  Tag,
  plural,
  post,
  showDate,
  useAct,
  useLevelName,
  useSession,
} from '@pmc/ui';
import { type ProductLine, addMonths, formatMoney } from '@pmc/domain';
import { useMutation } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Tray, useDraft } from '../configuration/draft.js';
import { useFilter } from '../lists.js';

interface Node {
  readonly id: string;
  readonly name: string;
  readonly kind: 'PERSON' | 'BUSINESS';
  readonly status: string;
  readonly level: string | null;
  readonly upperId: string | null;
  readonly premium: string;
}
interface Branch extends Node {
  readonly team: readonly Branch[];
  /** Everyone below, at any depth. */
  readonly size: number;
  /** Their own premium and everyone's below them. */
  readonly teamPremium: string;
}
interface Preview {
  readonly problems: string[];
  readonly from: string | null;
  readonly to: string;
  readonly peopleMoved: number;
  readonly premiumMoved: string;
  readonly policies: number;
  readonly renewalsMove: number;
  readonly examples: {
    readonly id: string;
    readonly number: string;
    readonly customer: string;
    readonly seller: string;
    readonly renewalsMove: boolean;
  }[];
}

const grow = (nodes: readonly Node[]): readonly Branch[] => {
  const under = new Map<string | null, Node[]>();
  for (const node of nodes) under.set(node.upperId, [...(under.get(node.upperId) ?? []), node]);
  const build = (node: Node): Branch => {
    const team = (under.get(node.id) ?? []).map(build);
    return {
      ...node,
      team,
      size: team.reduce((total, item) => total + item.size + 1, 0),
      teamPremium: (
        Number(node.premium) + team.reduce((total, item) => total + Number(item.teamPremium), 0)
      ).toFixed(2),
    };
  };
  return (under.get(null) ?? []).map(build);
};

/** From this person up to the top. */
const lineAbove = (nodes: readonly Node[], id: string): Node[] => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const line: Node[] = [];
  for (let node = byId.get(id); node; node = byId.get(node.upperId ?? '')) line.push(node);
  return line;
};
const below = (nodes: readonly Node[], id: string): ReadonlySet<string> => {
  const found = new Set([id]);
  for (let size = 0; size !== found.size;) {
    size = found.size;
    for (const node of nodes) if (node.upperId && found.has(node.upperId)) found.add(node.id);
  }
  return found;
};
/** Only active agencies outside their own team, and not the one they are under now. */
const validUplines = (nodes: readonly Node[], id: string): Node[] => {
  const team = below(nodes, id);
  const now = nodes.find((node) => node.id === id)?.upperId;
  return nodes.filter(
    (node) =>
      node.kind === 'BUSINESS' && node.status === 'ACTIVE' && !team.has(node.id) && node.id !== now,
  );
};

/** HIE-12: who and what moves, and when, before it is added to the changes to test. */
const MoveDrawer = ({
  node,
  nodes,
  first,
  line: startLine,
  close,
}: {
  readonly node: Node;
  readonly nodes: readonly Node[];
  readonly first: string;
  readonly line: string;
  readonly close: () => void;
}) => {
  const { edit } = useDraft();
  const { today } = useSession();
  const [uplineId, setUpline] = useState(first);
  const [start, setStart] = useState(addMonths(`${today.slice(0, 7)}-01`, 1));
  const [line, setLine] = useState(startLine);
  const preview = useMutation({
    mutationFn: () =>
      post<Preview>('/hierarchy/preview', {
        partyId: node.id,
        uplineId,
        productLine: line || null,
        effectiveFrom: start,
      }),
  });
  const effect = useMutation({
    mutationFn: () =>
      post<PayEffect>('/changes/effect', {
        type: 'MOVE_PRODUCER',
        partyId: node.id,
        partyName: node.name,
        uplineId,
        uplineName: nodes.find((item) => item.id === uplineId)?.name ?? '',
        productLine: line || null,
        effectiveFrom: start,
      }),
  });
  const { mutate, reset } = preview;
  const { mutate: work, reset: forget } = effect;
  useEffect(() => {
    if (uplineId && start) mutate();
    else reset();
  }, [uplineId, start, line, mutate, reset]);
  const fine = preview.data?.problems.length === 0;
  useEffect(() => {
    if (fine) work();
    else forget();
  }, [fine, uplineId, start, line, work, forget]);
  const upline = nodes.find((item) => item.id === uplineId);
  const data = preview.data;
  return (
    <Drawer title={`Move ${node.name}`} close={close}>
      <Field label="New upline" hint="Only active agencies outside their own team are listed.">
        <select value={uplineId} onChange={(event) => setUpline(event.target.value)}>
          <option value="">Choose</option>
          {validUplines(nodes, node.id).map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="form-grid">
        <Field label="From">
          <input type="date" value={start} onChange={(event) => setStart(event.target.value)} />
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
      </div>
      <Problem error={preview.error} />
      {data ? (
        data.problems.length > 0 ? (
          <p className="note debit">{data.problems.join(' ')}</p>
        ) : (
          <>
            <Details
              rows={[
                ['Now under', data.from ?? 'No one'],
                ['Then under', data.to],
                ['Who moves', plural(data.peopleMoved, 'person', 'people')],
                ['Premium they hold', <Money key="p" value={data.premiumMoved} />],
              ]}
            />
            <h3>Pay before and after</h3>
            {effect.data ? (
              <EffectNote effect={effect.data} />
            ) : effect.error ? (
              <Problem error={effect.error} />
            ) : (
              <p className="quiet" role="status">
                Trying it on the last 3 months
              </p>
            )}
            <h3>Policies</h3>
            <p>
              Sales from {showDate(start)} pay overrides to {data.to} and those above. Of{' '}
              {plural(data.policies, 'policy', 'policies')} in force,{' '}
              {data.renewalsMove === 0
                ? 'all keep paying renewals to today’s uplines'
                : `${data.renewalsMove} pay renewals to the new uplines, by their plan’s rule`}
              .
            </p>
            {data.examples.length > 0 ? (
              <details>
                <summary>Largest policies</summary>
                <Table
                  label="Policies of the people who move"
                  empty=""
                  rows={data.examples}
                  rowKey={(row) => row.id + row.seller}
                  columns={[
                    { name: 'Policy', show: (row) => row.number },
                    { name: 'Seller', show: (row) => row.seller },
                    {
                      name: 'Renewals go to',
                      show: (row) => (row.renewalsMove ? 'New uplines' : 'Uplines at the sale'),
                    },
                  ]}
                />
              </details>
            ) : null}
            <p className="quiet">
              Next you test it, then a colleague puts it live. You can undo it, also before it
              starts.
            </p>
            <div>
              <button
                type="button"
                className="button main"
                onClick={() => {
                  close();
                  edit({
                    type: 'MOVE_PRODUCER',
                    partyId: node.id,
                    partyName: node.name,
                    uplineId,
                    uplineName: upline?.name ?? '',
                    productLine: (line || null) as ProductLine | null,
                    effectiveFrom: start,
                  });
                }}
              >
                Add it to my changes
              </button>
            </div>
          </>
        )
      ) : null}
    </Drawer>
  );
};

interface ChartProps {
  readonly nodes: readonly Node[];
  readonly chosen: string | null;
  readonly choose: (id: string) => void;
  readonly move: (id: string, uplineId?: string) => void;
}

/** A large team starts closed, so thousands of producers stay quick to draw and easy to read. */
const OPEN_UP_TO = 12;
/** How many cards or rows are drawn before someone asks for more. */
const PAGE = 60;

const More = ({
  shown,
  all,
  more,
}: {
  readonly shown: number;
  readonly all: number;
  readonly more: () => void;
}) =>
  all > shown ? (
    <button type="button" className="button" onClick={more}>
      Show more. {shown} of {all.toLocaleString('en-US')}
    </button>
  ) : null;

const Chart = ({ nodes, chosen, choose, move }: ChartProps) => {
  const levelName = useLevelName();
  const roots = useMemo(() => grow(nodes), [nodes]);
  const teams = roots.filter((root) => root.team.length > 0);
  const alone = roots.filter((root) => root.team.length === 0);
  // Direct reports of each agency, to know when an opened team has more to show.
  const sizeOf = useMemo(() => {
    const count = new Map<string, number>();
    for (const node of nodes)
      if (node.upperId) count.set(node.upperId, (count.get(node.upperId) ?? 0) + 1);
    return count;
  }, [nodes]);
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const [many, setMany] = useState(PAGE);
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const view = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const highlighted = useMemo(
    () => new Set(chosen ? lineAbove(nodes, chosen).map((node) => node.id) : []),
    [nodes, chosen],
  );
  const targets = useMemo(
    () => new Set(dragging ? validUplines(nodes, dragging).map((node) => node.id) : []),
    [nodes, dragging],
  );
  const isOpen = (branch: Branch): boolean =>
    highlighted.has(branch.id) && branch.id !== chosen
      ? true
      : branch.team.length <= OPEN_UP_TO !== flipped.has(branch.id);
  useEffect(() => {
    if (chosen)
      document
        .getElementById(`node-${chosen}`)
        ?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [chosen]);
  const fit = (): void => {
    if (!view.current || !inner.current) return;
    const wide = inner.current.scrollWidth / zoom;
    setZoom(Math.max(0.4, Math.min(1, (view.current.clientWidth - 32) / wide)));
  };
  const card = (branch: Branch): ReactNode => (
    <div
      id={`node-${branch.id}`}
      className="org-card"
      data-line={highlighted.has(branch.id) || undefined}
      data-chosen={chosen === branch.id || undefined}
      data-target={targets.has(branch.id) || undefined}
      data-over={over === branch.id || undefined}
      data-dim={
        (dragging !== null && !targets.has(branch.id) && dragging !== branch.id) || undefined
      }
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', branch.id);
        setDragging(branch.id);
      }}
      onDragEnd={() => {
        setDragging(null);
        setOver(null);
      }}
      onDragOver={(event) => {
        if (!targets.has(branch.id)) return;
        event.preventDefault();
        setOver(branch.id);
      }}
      onDragLeave={() => setOver(null)}
      onDrop={(event) => {
        event.preventDefault();
        if (dragging && targets.has(branch.id)) move(dragging, branch.id);
        setDragging(null);
        setOver(null);
      }}
    >
      <button
        type="button"
        className="org-name"
        data-agent={`party:${branch.id}`}
        aria-pressed={chosen === branch.id}
        onClick={() => choose(branch.id)}
      >
        <strong title={branch.name}>{branch.name}</strong>
        <span className="quiet small">{levelName(branch.level) || 'No level'}</span>
        <span className="small">
          {formatMoney(branch.teamPremium).replace(/\.\d\d$/, '')}
          <span className="quiet">{branch.team.length > 0 ? ' with team' : ''}</span>
        </span>
      </button>
      {branch.team.length > 0 ? (
        <button
          type="button"
          className="org-toggle"
          aria-expanded={isOpen(branch)}
          aria-label={`${isOpen(branch) ? 'Close' : 'Open'} the team of ${branch.name}, ${branch.size}`}
          onClick={() => {
            const next = new Set(flipped);
            if (!next.delete(branch.id)) next.add(branch.id);
            setFlipped(next);
          }}
        >
          <span aria-hidden>{isOpen(branch) ? '−' : '+'}</span> {branch.size}
        </button>
      ) : null}
    </div>
  );
  const tree = (branch: Branch): ReactNode => {
    const open = branch.team.length > 0 && isOpen(branch);
    // People with no team of their own stack in one column, which keeps the chart narrow.
    const single = branch.team.filter((item) => item.team.length === 0);
    const wide = branch.team.filter((item) => item.team.length > 0);
    return (
      <li key={branch.id}>
        {card(branch)}
        {open ? (
          <ul>
            {wide.map(tree)}
            {single.length > 0 ? (
              <li>
                <ul className="org-stack">
                  {single
                    .filter((item, index) => index < many || highlighted.has(item.id))
                    .map((item) => (
                      <li key={item.id}>{card(item)}</li>
                    ))}
                </ul>
              </li>
            ) : null}
          </ul>
        ) : null}
      </li>
    );
  };
  return (
    <div className="stack">
      <div className="row">
        <button
          type="button"
          className="button small"
          onClick={() => setZoom(Math.max(0.4, zoom - 0.1))}
        >
          Smaller
        </button>
        <button
          type="button"
          className="button small"
          onClick={() => setZoom(Math.min(1.4, zoom + 0.1))}
        >
          Larger
        </button>
        <button type="button" className="button small" onClick={fit}>
          Fit to screen
        </button>
        <span className="quiet small">
          Drag a card onto a new upline, or choose someone and use Move.
        </span>
      </div>
      <div className="org" ref={view} tabIndex={0} role="region" aria-label="Organization chart">
        <div ref={inner} style={{ zoom, width: 'max-content', minWidth: '100%' }}>
          <ul className="org-tree">{teams.slice(0, many).map(tree)}</ul>
        </div>
      </div>
      <More
        shown={many}
        all={Math.max(teams.length, alone.length, ...[...flipped].map((id) => sizeOf.get(id) ?? 0))}
        more={() => setMany(many + 200)}
      />
      {alone.length > 0 ? (
        <Section
          title="No upline and no team"
          about="They deal with you directly. Check that this is meant."
        >
          <div className="org-alone">
            {alone.slice(0, many).map((branch) => (
              <div key={branch.id}>{card(branch)}</div>
            ))}
          </div>
        </Section>
      ) : null}
    </div>
  );
};

const List = ({ nodes, chosen, choose }: ChartProps) => {
  const levelName = useLevelName();
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [many, setMany] = useState(PAGE * 4);
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const roots = useMemo(() => grow(nodes), [nodes]);
  const rows: (Branch & { readonly depth: number })[] = [];
  const walk = (branches: readonly Branch[], depth: number): void => {
    for (const branch of branches) {
      rows.push({ ...branch, depth });
      if (!closed.has(branch.id)) walk(branch.team, depth + 1);
    }
  };
  walk(roots, 0);
  return (
    <>
      <Table
        label="Hierarchy"
        empty="No producers yet."
        rows={rows.slice(0, many)}
        rowKey={(row) => row.id}
        open={(row) => choose(row.id)}
        columns={[
          {
            name: 'Name',
            show: (row) => (
              <span style={{ paddingLeft: `${row.depth * 1.25}rem` }}>
                {chosen === row.id ? <strong>{row.name}</strong> : row.name}
              </span>
            ),
          },
          { name: 'Level', show: (row) => levelName(row.level) },
          {
            name: 'Upline',
            show: (row) =>
              byId.get(row.upperId ?? '')?.name ??
              (row.team.length === 0 ? <Tag tone="wait">None</Tag> : 'Top'),
          },
          {
            name: 'Team',
            number: true,
            show: (row) =>
              row.size > 0 ? (
                <button
                  type="button"
                  className="org-toggle"
                  aria-expanded={!closed.has(row.id)}
                  aria-label={`${closed.has(row.id) ? 'Open' : 'Close'} the team of ${row.name}, ${row.size}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    const next = new Set(closed);
                    if (!next.delete(row.id)) next.add(row.id);
                    setClosed(next);
                  }}
                >
                  <span aria-hidden>{closed.has(row.id) ? '+' : '−'}</span> {row.size}
                </button>
              ) : (
                ''
              ),
          },
          { name: 'Own premium', number: true, show: (row) => <Money value={row.premium} /> },
          { name: 'With team', number: true, show: (row) => <Money value={row.teamPremium} /> },
        ]}
      />
      <More shown={many} all={rows.length} more={() => setMany(many + 400)} />
    </>
  );
};

interface Example {
  readonly line: ProductLine;
  readonly product: string;
  readonly plan: string;
  readonly total: string;
  readonly lines: {
    readonly partyId: string;
    readonly partyName: string;
    readonly kind: string;
    readonly rate: string;
    readonly amount: string;
  }[];
}

/** UI-11: real amounts from the real calculator, on a sale that is easy to compare. */
const SaleExample = ({ id }: { readonly id: string }) => (
  <Load<Example[]> path={`/producers/${id}/sale-example`}>
    {(examples) =>
      examples.length === 0 ? (
        <p className="quiet small">They have no plan yet, so a sale cannot be paid.</p>
      ) : (
        <div className="stack">
          {examples.map((item) => (
            <div key={item.line}>
              <p className="small">
                <strong>{LINE_NAMES[item.line]}</strong>{' '}
                <span className="quiet">
                  {item.line === 'GROUP'
                    ? '10 employees, one month'
                    : item.line === 'ANNUITY'
                      ? '$1,000 of premium'
                      : '$1,000 of first-year premium'}
                </span>
              </p>
              <ul className="earners">
                {item.lines.map((row) => (
                  <li key={`${row.partyId}${row.kind}`}>
                    <span>
                      {row.partyName}
                      <span className="quiet small"> {kindName(row.kind)}</span>
                    </span>
                    <Money value={row.amount} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )
    }
  </Load>
);

const Chosen = ({
  node,
  nodes,
  move,
  close,
}: {
  readonly node: Node;
  readonly nodes: readonly Node[];
  readonly move: () => void;
  readonly close: () => void;
}) => {
  const levelName = useLevelName();
  const line = lineAbove(nodes, node.id);
  return (
    <aside className="org-chosen stack" aria-label={node.name}>
      <div className="row between">
        <h2>{node.name}</h2>
        <button type="button" className="button text" onClick={close}>
          Close
        </button>
      </div>
      <div>
        <h3>Who earns on a sale by them</h3>
        <SaleExample id={node.id} />
        <h3>Everyone above them</h3>
        <ol className="ladder">
          {[...line].reverse().map((step) => (
            <li key={step.id}>
              <span>{step.id === node.id ? <strong>{step.name}</strong> : step.name}</span>
              <span className="quiet small">{levelName(step.level) || 'No level'}</span>
            </li>
          ))}
        </ol>
        {line.length === 1 ? (
          <p className="quiet small">No upline, so nobody earns an override.</p>
        ) : null}
      </div>
      <div className="row">
        <button type="button" className="button main" onClick={move}>
          Move
        </button>
        <Link className="button" to={`/production/producers/${node.id}`}>
          Open producer
        </Link>
      </div>
    </aside>
  );
};

interface Scheduled {
  readonly id: string;
  readonly name: string;
  readonly upline: string;
  readonly productLine: ProductLine | null;
  readonly startsOn: string;
  readonly changeSetId: string | null;
}

const ScheduledMoves = ({ show }: { readonly show: (date: string) => void }) => {
  const act = useAct();
  return (
    <Load<Scheduled[]> path="/hierarchy/scheduled">
      {(moves) =>
        moves.length === 0 ? null : (
          <Section title="Moves that have not started" icon="tree">
            <Problem error={act.error} />
            <ul className="rows">
              {moves.map((move) => (
                <li key={move.id}>
                  <span className="grow">
                    {move.name} goes under {move.upline} on {showDate(move.startsOn)}, for{' '}
                    {move.productLine ? LINE_NAMES[move.productLine] : 'every line'}
                  </span>
                  <button type="button" className="button" onClick={() => show(move.startsOn)}>
                    See that day
                  </button>
                  {move.changeSetId ? (
                    <button
                      type="button"
                      className="button"
                      disabled={act.isPending}
                      onClick={() =>
                        act.mutate({
                          path: `/change-sets/${move.changeSetId}/undo`,
                          said: 'Move cancelled',
                        })
                      }
                    >
                      Cancel it
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          </Section>
        )
      }
    </Load>
  );
};

const phone = (): boolean => window.matchMedia('(max-width: 860px)').matches;

export const HierarchyPage = () => {
  const { today } = useSession();
  const [date, setDate] = useFilter<string>('on', today);
  const [line, setLine] = useFilter<string>('line', '');
  const [look, setLook] = useFilter<'CHART' | 'LIST'>('look', phone() ? 'LIST' : 'CHART');
  const [chosen, setChosen] = useState<string | null>(null);
  const [moving, setMoving] = useState<{ readonly id: string; readonly to: string } | null>(null);
  return (
    <>
      <Page title="Hierarchy" lead="Who earns overrides on whom, as it stands on any day.">
        <Load<Node[]> path={`/hierarchy?date=${date}${line ? `&line=${line}` : ''}`}>
          {(nodes) => {
            if (nodes.length === 0)
              return (
                <div className="empty">
                  Producers and their uplines show here once someone is approved.
                  <Link to="/production/onboarding?invite=1">Invite a producer</Link>
                </div>
              );
            const node = nodes.find((item) => item.id === chosen);
            const mover = nodes.find((item) => item.id === moving?.id);
            const props: ChartProps = {
              nodes,
              chosen,
              choose: setChosen,
              move: (id, to = '') => setMoving({ id, to }),
            };
            return (
              <>
                <div className="toolbar">
                  <input
                    className="search"
                    list="hierarchy-people"
                    aria-label="Find someone in the hierarchy"
                    placeholder="Jump to a name"
                    onChange={(event) => {
                      const typed = event.target.value.trim().toLowerCase();
                      const matching = typed
                        ? nodes.filter((item) => item.name.toLowerCase().includes(typed))
                        : [];
                      const found =
                        matching.find((item) => item.name.toLowerCase() === typed) ??
                        (matching.length === 1 ? matching[0] : undefined);
                      if (found) setChosen(found.id);
                    }}
                  />
                  <datalist id="hierarchy-people">
                    {nodes.slice(0, 2000).map((item) => (
                      <option key={item.id} value={item.name} />
                    ))}
                  </datalist>
                  <Pills
                    label="Look"
                    value={look}
                    choose={setLook}
                    options={[
                      { key: 'CHART', label: 'Chart' },
                      { key: 'LIST', label: 'List' },
                    ]}
                  />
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
                </div>
                <ScheduledMoves show={setDate} />
                <div className={node ? 'org-page with-chosen' : 'org-page'}>
                  {look === 'CHART' ? <Chart {...props} /> : <List {...props} />}
                  {node ? (
                    <Chosen
                      node={node}
                      nodes={nodes}
                      move={() => props.move(node.id)}
                      close={() => setChosen(null)}
                    />
                  ) : null}
                </div>
                {mover && moving ? (
                  <MoveDrawer
                    key={`${moving.id}${moving.to}`}
                    node={mover}
                    nodes={nodes}
                    first={moving.to}
                    line={line}
                    close={() => setMoving(null)}
                  />
                ) : null}
              </>
            );
          }}
        </Load>
      </Page>
      <Tray />
    </>
  );
};
