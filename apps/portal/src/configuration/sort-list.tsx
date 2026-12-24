import { type ReactNode, useState } from 'react';

const move = <T,>(items: readonly T[], from: number, to: number): T[] => {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
};

/** A list to put in order, by dragging or with the arrow buttons. */
export const SortList = <T extends { readonly key: string }>({
  items,
  fixed = 0,
  nameOf,
  change,
  children,
}: {
  readonly items: readonly T[];
  /** How many at the top never move. */
  readonly fixed?: number;
  readonly nameOf: (item: T) => string;
  readonly change: (items: T[]) => void;
  readonly children: (item: T, update: (next: T) => void) => ReactNode;
}) => {
  const [dragging, setDragging] = useState<number | null>(null);
  return (
    <ol className="sort-list">
      {items.map((item, index) => {
        const locked = index < fixed;
        return (
          <li
            key={item.key}
            className={dragging === index ? 'dragging' : undefined}
            onDragOver={(event) => {
              if (dragging === null || locked) return;
              event.preventDefault();
              if (dragging !== index) {
                change(move(items, dragging, index));
                setDragging(index);
              }
            }}
            onDrop={(event) => event.preventDefault()}
          >
            <span
              className="grip"
              draggable={!locked}
              title={locked ? 'Always first' : 'Drag to move'}
              aria-hidden
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = 'move';
                setDragging(index);
              }}
              onDragEnd={() => setDragging(null)}
            >
              {locked ? '' : '⠿'}
            </span>
            <div className="grow">
              {children(item, (next) =>
                change(items.map((other) => (other.key === item.key ? next : other))),
              )}
            </div>
            <span className="row" style={{ gap: 0, flexWrap: 'nowrap' }}>
              <button
                type="button"
                className="button text small"
                aria-label={`Move ${nameOf(item)} up`}
                disabled={index <= fixed}
                onClick={() => change(move(items, index, index - 1))}
              >
                ↑
              </button>
              <button
                type="button"
                className="button text small"
                aria-label={`Move ${nameOf(item)} down`}
                disabled={locked || index === items.length - 1}
                onClick={() => change(move(items, index, index + 1))}
              >
                ↓
              </button>
            </span>
          </li>
        );
      })}
    </ol>
  );
};
