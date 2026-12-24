import { type AgentPlan, type Change } from '@pmc/ui';

/**
 * The agent's hands. It uses the page the way a person does: it moves to a control, presses it,
 * fills in the same form and saves. It has no private way in, so it can do nothing you could not.
 */
export type Step = AgentPlan['steps'][number];

export class Stopped extends Error {}

const calm = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const wait = (ms: number): Promise<void> =>
  new Promise((done) => window.setTimeout(done, calm() ? Math.min(ms, 60) : ms));

const find = (name: string): HTMLElement | null =>
  document.querySelector(`[data-agent="${CSS.escape(name)}"]`);

const waitFor = async <T>(look: () => T | null, ms = 4000): Promise<T | null> => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    const found = look();
    if (found) return found;
    await new Promise((done) => window.setTimeout(done, 50));
  }
  return null;
};

const planPath = (change: Change, tab: string): string =>
  `/configuration/plans/${encodeURIComponent(String(change.planCode))}/${tab}`;

const PATHS: Record<string, (change: Change) => string> = {
  rates: (change) => planPath(change, 'rates'),
  plans: (change) =>
    change.type === 'CREATE_PLAN'
      ? '/configuration/plans'
      : planPath(change, change.type === 'ASSIGN_PLAN' ? 'producers' : 'flow'),
  rules: (change) =>
    change.type === 'CREATE_PRODUCT' || change.type === 'SET_PRODUCT'
      ? '/configuration/products'
      : '/configuration/rules',
  parameters: () => '/configuration/limits',
  holds: () => '/configuration/holds',
  incentives: () => '/configuration/programs',
  hierarchy: () => '/production/hierarchy',
};

export interface Hands {
  readonly step: (step: Step) => Promise<void>;
  readonly rest: () => void;
}

const pointer = (): HTMLElement => {
  const element = document.createElement('div');
  element.className = 'agent-cursor';
  element.setAttribute('aria-hidden', 'true');
  element.innerHTML =
    '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="#fff" stroke-width="1.5" d="M4 2l16 9-7 2-3 7z"/></svg>';
  document.body.append(element);
  return element;
};

const bandsText = (value: unknown): string =>
  (value as { upTo: string | null; ratePct: string }[])
    .map((band) => `${band.upTo ?? 'above'}: ${band.ratePct}%`)
    .join('\n');

const fieldText = (name: string, value: unknown): string => {
  if (name === 'bands') return bandsText(value);
  if (name === 'required') return value ? 'yes' : 'no';
  if (value === null || value === undefined) return '';
  return Array.isArray(value) ? value.join(', ') : String(value);
};

export const createHands = (options: {
  readonly go: (path: string) => void;
  /** Opens the shared form when a step has no single control of its own. */
  readonly open: (change: Change) => void;
  /** Resolves when it may go on, and throws Stopped when the person stops it. */
  readonly ready: () => Promise<void>;
}): Hands => {
  const cursor = pointer();
  let marked: HTMLElement | null = null;
  const release = (): void => {
    marked?.classList.remove('agent-target');
    marked = null;
  };
  const pointAt = async (target: HTMLElement): Promise<void> => {
    await options.ready();
    release();
    target.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
    await wait(280);
    const box = target.getBoundingClientRect();
    cursor.style.transform = `translate(${box.left + Math.min(box.width - 6, box.width * 0.6)}px, ${box.top + box.height * 0.6}px)`;
    target.classList.add('agent-target');
    marked = target;
    await wait(480);
  };
  const fill = async (field: HTMLInputElement, value: string): Promise<void> => {
    if (field.value === value) return;
    await pointAt(field);
    field.focus();
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(320);
  };

  return {
    rest: () => {
      release();
      cursor.remove();
    },
    step: async ({ change, screen, anchor }) => {
      await options.ready();
      options.go((PATHS[screen] ?? (() => '/configuration/plans'))(change));
      const named = await waitFor(() => find(anchor), 2500);
      // Something new has no row yet, so the agent uses the button that adds one.
      const control =
        named ?? find(screen === 'rates' ? 'new-rate' : anchor.replace(/:.*/, ':new'));
      if (control) await pointAt(control);
      await options.ready();
      const opensDirectly = [
        'MOVE_PRODUCER',
        'CREATE_INCENTIVE',
        'ASSIGN_PLAN',
        'SET_PLAN',
      ].includes(change.type);
      if (control && !opensDirectly) control.click();
      else options.open(change);
      let form = await waitFor(() => find('change-form'), 1500);
      if (!form) {
        options.open(change);
        form = await waitFor(() => find('change-form'));
      }
      if (!form) throw new Error('The form for this step did not open.');
      for (const [name, value] of Object.entries(change)) {
        const field = form.querySelector<HTMLInputElement>(`[name="${CSS.escape(name)}"]`);
        if (field) await fill(field, fieldText(name, value));
      }
      const save = form.querySelector<HTMLElement>('[data-agent="save-change"]');
      if (!save) throw new Error('This step could not be saved.');
      await pointAt(save);
      await options.ready();
      save.click();
      const outcome = await waitFor(() => {
        if (!document.contains(form)) return 'saved';
        return form.querySelector('[role="alert"]')?.textContent ?? null;
      }, 15_000);
      release();
      if (outcome !== 'saved') throw new Error(outcome ?? 'Saving took too long.');
    },
  };
};
