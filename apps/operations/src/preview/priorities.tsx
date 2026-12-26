import {
  Drawer,
  Icon,
  Load,
  Money,
  Page,
  Pills,
  type Priority,
  Table,
  Tag,
  showDate,
} from '@pmc/ui';
import { useState } from 'react';
import { Link } from 'react-router';
import { useWorkOn } from '../helper.js';
import { useFilter } from '../lists.js';

export const DIFFICULTY = {
  EASY: ['good', 'Easy'],
  MEDIUM: ['wait', 'Medium'],
  HARD: ['bad', 'Hard'],
} as const;
const URGENCY = {
  LATE: ['bad', 'Late'],
  NOW: ['bad', 'Now'],
  SOON: ['wait', 'Soon'],
  LATER: ['plain', 'Later'],
} as const;

const SORTS = [
  { key: 'IMPORTANCE', label: 'Most important' },
  { key: 'DIFFICULTY', label: 'Hardest' },
  { key: 'MONEY', label: 'Most money' },
  { key: 'URGENCY', label: 'Most urgent' },
] as const;
type Sort = (typeof SORTS)[number]['key'];

/** Everything that needs someone, ranked by fixed rules, with the reasons in words. */
export const PrioritiesPage = () => {
  const [sort, setSort] = useFilter<Sort>(
    'sort',
    'IMPORTANCE',
    SORTS.map((item) => item.key),
  );
  const [open, setOpen] = useState<Priority | null>(null);
  const workOn = useWorkOn();
  return (
    <Page
      title="Priorities"
      lead="Tasks, held pay, old debts, licenses about to end and unpaid runs, in one order."
    >
      <Pills label="Order" value={sort} choose={setSort} options={SORTS} />
      <Load<{ weights: Record<string, number>; items: Priority[] }>
        path={`/priorities?sort=${sort}`}
      >
        {({ weights, items }) => (
          <>
            <Table
              label="Priorities"
              empty="Nothing is waiting."
              rows={items}
              rowKey={(item) => item.key}
              open={setOpen}
              columns={[
                {
                  name: 'What',
                  show: (item) => (
                    <div>
                      {item.title}
                      <span className="quiet small" style={{ display: 'block' }}>
                        {item.reasons.at(-1)}
                      </span>
                    </div>
                  ),
                },
                {
                  name: 'Urgency',
                  show: (item) => (
                    <Tag tone={URGENCY[item.urgency][0]}>{URGENCY[item.urgency][1]}</Tag>
                  ),
                },
                { name: 'Due', show: (item) => (item.dueOn ? showDate(item.dueOn) : '') },
                {
                  name: 'Difficulty',
                  show: (item) => (
                    <Tag tone={DIFFICULTY[item.difficulty][0]}>
                      {DIFFICULTY[item.difficulty][1]}
                    </Tag>
                  ),
                },
                {
                  name: 'Money',
                  number: true,
                  show: (item) =>
                    Number(item.money) === 0 ? (
                      ''
                    ) : (
                      <div>
                        <Money value={item.money} />
                        {item.key.startsWith('EXPIRY') ? (
                          <span className="quiet small" style={{ display: 'block' }}>
                            premium at stake
                          </span>
                        ) : null}
                      </div>
                    ),
                },
                { name: 'Score', number: true, show: (item) => item.score },
              ]}
            />
            <p className="quiet small">
              Score out of 100: {weights.urgency} for urgency, {weights.money} for money and{' '}
              {weights.difficulty} for difficulty.
            </p>
          </>
        )}
      </Load>
      {open ? (
        <Drawer title={open.title} close={() => setOpen(null)}>
          <p>{open.detail}</p>
          <h3>Why it is here</h3>
          <ul className="stack tight">
            {open.reasons.map((reason) => (
              <li key={reason}>{reason}</li>
            ))}
          </ul>
          {open.assignee ? <p>With {open.assignee}</p> : null}
          <div className="row">
            <button
              type="button"
              className="button main"
              onClick={() => {
                workOn(open.key);
                setOpen(null);
              }}
            >
              <Icon name="spark" />
              Work on it with AI
            </button>
            <Link className="button" to={open.path}>
              Open it
            </Link>
          </div>
        </Drawer>
      ) : null}
    </Page>
  );
};
