import { type ReactNode, useState } from 'react';
import { Drawer, Problem } from './ui.js';

/** UX-08: for steps that cannot be taken back. It says so, and asks once more. */
export const ConfirmButton = ({
  label,
  title,
  confirm = label,
  className = 'button',
  busy = false,
  disabled = false,
  error,
  act,
  children,
}: {
  readonly label: string;
  readonly title: string;
  /** The words on the button that does it. */
  readonly confirm?: string;
  readonly className?: string;
  readonly busy?: boolean;
  readonly disabled?: boolean;
  readonly error?: unknown;
  readonly act: () => void;
  /** What happens, and that it cannot be undone. */
  readonly children: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled || busy}
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      {open ? (
        <Drawer title={title} close={() => setOpen(false)} small>
          <div className="stack">{children}</div>
          <Problem error={error} />
          <div className="row">
            <button
              type="button"
              className="button main"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                act();
              }}
            >
              {confirm}
            </button>
            <button type="button" className="button" onClick={() => setOpen(false)}>
              Go back
            </button>
          </div>
        </Drawer>
      ) : null}
    </>
  );
};
