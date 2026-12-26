import type { ProductLine } from '@pmc/domain';
import {
  Field,
  LINE_NAMES,
  Page,
  type PortalSettings,
  type PortalState,
  Problem,
  Table,
  api,
  showDate,
  useSession,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { useNavigate } from 'react-router';
import { useEditor } from './editor.js';
import { type Device, DeviceSwitch, PreviewWindow, useProducers } from './preview-window.js';
import { SortList } from './sort-list.js';

/** Settings on the left, the real portal on the right, following every change. */
const Editing = ({
  title,
  lead,
  page = '',
  application = false,
  children,
}: {
  readonly title: string;
  readonly lead: string;
  readonly page?: string;
  readonly application?: boolean;
  readonly children: ReactNode;
}) => {
  const { settings } = useEditor();
  const [producer] = useProducers();
  const [device, setDevice] = useState<Device>(application ? 'phone' : 'computer');
  return (
    <Page title={title} lead={lead}>
      <div className="editing">
        <div className="stack wide">{children}</div>
        <div className="stack editing-preview">
          <div className="row between">
            <h2>Preview</h2>
            <DeviceSwitch device={device} change={setDevice} />
          </div>
          {producer ? (
            <PreviewWindow
              producerId={producer.id}
              source="draft"
              device={device}
              settings={settings}
              page={page}
              application={application}
              height={640}
            />
          ) : (
            <p className="note quiet">Add a producer in Operations to see a preview.</p>
          )}
        </div>
      </div>
    </Page>
  );
};

const TOP = 96;
/** Makes the picture small enough to keep with the settings, and square enough for the header. */
const smallLogo = async (file: File): Promise<string> => {
  const picture = await createImageBitmap(file);
  const scale = Math.min(1, TOP / picture.height, (TOP * 3) / picture.width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  canvas.getContext('2d')?.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
};

const Logo = ({
  logo,
  change,
}: {
  readonly logo: string;
  readonly change: (logo: string) => void;
}) => {
  const [problem, setProblem] = useState('');
  return (
    <div className="stack tight">
      <Field
        label="Logo"
        hint="A PNG or JPEG. It shows on the sign-in page, the application and both apps."
      >
        <input
          type="file"
          accept="image/png,image/jpeg"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            setProblem('');
            smallLogo(file).then(change, () =>
              setProblem('That picture cannot be read. Try another.'),
            );
          }}
        />
      </Field>
      {problem ? <p className="problem">{problem}</p> : null}
      {logo ? (
        <div className="row">
          <img className="mark logo" src={logo} alt="Your logo" />
          <button type="button" className="button text small" onClick={() => change('')}>
            Remove it
          </button>
        </div>
      ) : null}
    </div>
  );
};

export const BrandPage = () => {
  const { settings, change } = useEditor();
  const { brand, support } = settings;
  return (
    <Editing title="Look and contact" lead="Your name, color and how producers reach you.">
      <div className="stack">
        <Field label="Name at the top">
          <input
            value={brand.displayName}
            onChange={(event) =>
              change({ ...settings, brand: { ...brand, displayName: event.target.value } })
            }
          />
        </Field>
        <Logo
          logo={brand.logo}
          change={(logo) => change({ ...settings, brand: { ...brand, logo } })}
        />
        <Field
          label="Color"
          hint="For buttons, links and charts. Choose one dark enough to read on white."
        >
          <input
            type="color"
            value={brand.color}
            onChange={(event) =>
              change({ ...settings, brand: { ...brand, color: event.target.value } })
            }
          />
        </Field>
        <Field label="Greeting" hint="The producer's first name follows.">
          <input
            value={brand.welcome}
            onChange={(event) =>
              change({ ...settings, brand: { ...brand, welcome: event.target.value } })
            }
          />
        </Field>
        <Field label="Help email">
          <input
            type="email"
            value={support.email}
            onChange={(event) =>
              change({ ...settings, support: { ...support, email: event.target.value } })
            }
          />
        </Field>
        <Field label="Help phone">
          <input
            value={support.phone}
            onChange={(event) =>
              change({ ...settings, support: { ...support, phone: event.target.value } })
            }
          />
        </Field>
      </div>
    </Editing>
  );
};

const Shown = ({
  checked,
  disabled = false,
  change,
}: {
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly change: (shown: boolean) => void;
}) => (
  <label className="check">
    <input
      type="checkbox"
      checked={checked}
      disabled={disabled}
      onChange={(event) => change(event.target.checked)}
    />
    Show
  </label>
);

export const NavigationPage = () => {
  const { settings, change } = useEditor();
  return (
    <Editing title="Pages" lead="What is in the menu, in what order, and what you call it.">
      <SortList
        items={settings.pages}
        fixed={1}
        nameOf={(page) => page.label}
        change={(pages) => change({ ...settings, pages })}
      >
        {(page, update) => (
          <div className="sort-row">
            <input
              aria-label={`Name of the ${page.key} page`}
              value={page.label}
              onChange={(event) => update({ ...page, label: event.target.value })}
            />
            <Shown
              checked={page.visible}
              disabled={page.key === 'home'}
              change={(visible) => update({ ...page, visible })}
            />
          </div>
        )}
      </SortList>
      <fieldset className="stack tight">
        <legend>Ranking</legend>
        <p className="quiet small">
          On the {settings.pages.find((page) => page.key === 'progress')?.label ?? 'progress'} page,
          a producer can see their place by premium this year. Pay is never shown.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.progress.ranking}
            onChange={(event) =>
              change({
                ...settings,
                progress: { ...settings.progress, ranking: event.target.checked },
              })
            }
          />
          Show producers how they rank
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={settings.progress.names}
            disabled={!settings.progress.ranking}
            onChange={(event) =>
              change({
                ...settings,
                progress: { ...settings.progress, names: event.target.checked },
              })
            }
          />
          Show the names of other producers
        </label>
      </fieldset>
    </Editing>
  );
};

export const HomeLayoutPage = () => {
  const { settings, change } = useEditor();
  return (
    <Editing title="Home page" lead="Choose what producers see first. Drag to change the order.">
      <SortList
        items={settings.home}
        nameOf={(widget) => widget.title}
        change={(home) => change({ ...settings, home })}
      >
        {(widget, update) => (
          <div className="sort-row">
            <input
              aria-label={`Title of ${widget.title}`}
              value={widget.title}
              onChange={(event) => update({ ...widget, title: event.target.value })}
            />
            <Shown checked={widget.visible} change={(visible) => update({ ...widget, visible })} />
            <label className="check">
              <input
                type="checkbox"
                checked={widget.wide}
                onChange={(event) => update({ ...widget, wide: event.target.checked })}
              />
              Full width
            </label>
          </div>
        )}
      </SortList>
    </Editing>
  );
};

const LOCKED = new Set(['licenses', 'consent', 'checks']);

type DisclosureRow = PortalSettings['onboarding']['disclosures'][number];
const codesIn = (text: string): string[] => [
  ...new Set(
    text
      .toUpperCase()
      .split(/[\s,]+/)
      .filter((code) => /^[A-Z]{2}$/.test(code)),
  ),
];

/** FIX-04: the yes or no questions about the past. A yes always goes to a person. */
const Disclosures = ({
  rows,
  change,
}: {
  readonly rows: readonly DisclosureRow[];
  readonly change: (rows: readonly DisclosureRow[]) => void;
}) => {
  const update = (key: string, next: Partial<DisclosureRow>): void =>
    change(rows.map((row) => (row.key === key ? { ...row, ...next } : row)));
  return (
    <section className="stack">
      <h2>Background questions</h2>
      <p className="note hold">
        These are sample questions. Your compliance team must approve the wording before real
        applicants see it.
      </p>
      {rows.map((row, index) => (
        <fieldset key={row.key} className="note stack tight">
          <Field label={`Question ${index + 1}`}>
            <textarea
              rows={2}
              value={row.text}
              onChange={(event) => update(row.key, { text: event.target.value })}
            />
          </Field>
          <div className="form-grid">
            <Field label="Who gets it">
              <select
                value={row.who}
                onChange={(event) =>
                  update(row.key, { who: event.target.value as DisclosureRow['who'] })
                }
              >
                <option value="EVERYONE">People and agencies</option>
                <option value="PERSON">Only people</option>
                <option value="BUSINESS">Only agencies</option>
              </select>
            </Field>
            {row.who === 'EVERYONE' ? (
              <Field label="Wording for an agency" hint="Empty uses the same words.">
                <input
                  value={row.agencyText}
                  onChange={(event) => update(row.key, { agencyText: event.target.value })}
                />
              </Field>
            ) : null}
          </div>
          <div className="form-grid">
            <Field label="Only for these states" hint="Empty means everyone.">
              <input
                defaultValue={row.states.join(', ')}
                onBlur={(event) => update(row.key, { states: codesIn(event.target.value) })}
              />
            </Field>
            <Field label="Only for this line">
              <select
                value={row.lines[0] ?? ''}
                onChange={(event) =>
                  update(row.key, {
                    lines: event.target.value
                      ? [event.target.value as DisclosureRow['lines'][number]]
                      : [],
                  })
                }
              >
                <option value="">Every line</option>
                {Object.entries(LINE_NAMES).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div className="row between">
            <label className="check">
              <input
                type="checkbox"
                checked={row.followUp}
                onChange={(event) => update(row.key, { followUp: event.target.checked })}
              />
              After a yes, ask when, where and how it ended
            </label>
            <button
              type="button"
              className="button text"
              onClick={() => change(rows.filter((other) => other.key !== row.key))}
            >
              Remove
            </button>
          </div>
        </fieldset>
      ))}
      <div>
        <button
          type="button"
          className="button"
          onClick={() =>
            change([
              ...rows,
              {
                key: `ask_${Date.now().toString(36)}`,
                text: 'New question?',
                states: [],
                lines: [],
                followUp: true,
                agencyText: '',
                who: 'EVERYONE',
              },
            ])
          }
        >
          Add a background question
        </button>
      </div>
    </section>
  );
};

export const OnboardingSettingsPage = () => {
  const { settings, change } = useEditor();
  const { onboarding } = settings;
  const setSteps = (steps: typeof onboarding.steps): void =>
    change({ ...settings, onboarding: { ...onboarding, steps } });
  return (
    <Editing
      title="Onboarding"
      lead="The steps an applicant takes, from NPN to ready to sell."
      application
    >
      <Field label="Introduction">
        <textarea
          rows={2}
          value={onboarding.intro}
          onChange={(event) =>
            change({ ...settings, onboarding: { ...onboarding, intro: event.target.value } })
          }
        />
      </Field>
      <Disclosures
        rows={onboarding.disclosures}
        change={(disclosures) =>
          change({ ...settings, onboarding: { ...onboarding, disclosures } })
        }
      />
      <h2>Steps</h2>
      <SortList items={onboarding.steps} nameOf={(step) => step.label} change={setSteps}>
        {(step, update) => (
          <div className="stack tight">
            <div className="sort-row">
              <input
                aria-label={`Name of ${step.label}`}
                value={step.label}
                onChange={(event) => update({ ...step, label: event.target.value })}
              />
              {LOCKED.has(step.key) ? (
                <span className="quiet small">Always needed</span>
              ) : (
                <Shown checked={step.visible} change={(visible) => update({ ...step, visible })} />
              )}
            </div>
            <input
              className="help-input"
              aria-label={`Help for ${step.label}`}
              placeholder="Help text"
              value={step.help}
              onChange={(event) => update({ ...step, help: event.target.value })}
            />
            {LOCKED.has(step.key) ? null : (
              <div className="row">
                <select
                  aria-label={`Who gets ${step.label}`}
                  value={step.who}
                  onChange={(event) =>
                    update({ ...step, who: event.target.value as typeof step.who })
                  }
                >
                  <option value="EVERYONE">People and agencies</option>
                  <option value="PERSON">People only</option>
                  <option value="BUSINESS">Agencies only</option>
                </select>
                <select
                  aria-label={`Product line for ${step.label}`}
                  value={step.lines[0] ?? ''}
                  onChange={(event) =>
                    update({
                      ...step,
                      lines: event.target.value ? [event.target.value as ProductLine] : [],
                    })
                  }
                >
                  <option value="">Every product line</option>
                  {Object.entries(LINE_NAMES).map(([line, name]) => (
                    <option key={line} value={line}>
                      Only {name}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {step.kind === 'QUESTION' ? (
              <div className="row">
                <select
                  aria-label={`Answer type for ${step.label}`}
                  value={step.input ?? 'TEXT'}
                  onChange={(event) =>
                    update({ ...step, input: event.target.value as 'TEXT' | 'YES_NO' | 'DATE' })
                  }
                >
                  <option value="TEXT">Short answer</option>
                  <option value="YES_NO">Yes or No</option>
                  <option value="DATE">Date</option>
                </select>
                <button
                  type="button"
                  className="button text small"
                  onClick={() =>
                    setSteps(onboarding.steps.filter((other) => other.key !== step.key))
                  }
                >
                  Remove question
                </button>
              </div>
            ) : null}
          </div>
        )}
      </SortList>
      <div>
        <button
          type="button"
          className="button"
          onClick={() =>
            setSteps([
              ...onboarding.steps,
              {
                key: `question_${Date.now().toString(36)}`,
                kind: 'QUESTION',
                label: 'New question',
                help: '',
                input: 'TEXT',
                visible: true,
                lines: [],
                who: 'EVERYONE',
              },
            ])
          }
        >
          Add your own question
        </button>
      </div>
      <p className="quiet small">
        Hiding cover, training or signature lets someone finish applying without it. They still
        cannot sell until Operations rules are met.
      </p>
    </Editing>
  );
};

export const StatementPage = () => {
  const { settings, change } = useEditor();
  const { statement } = settings;
  return (
    <Editing title="Statement" lead="The columns producers see for each payment." page="pay">
      <SortList
        items={statement.columns}
        nameOf={(column) => column.label}
        change={(columns) => change({ ...settings, statement: { ...statement, columns } })}
      >
        {(column, update) => (
          <div className="sort-row">
            <input
              aria-label={`Name of ${column.label}`}
              value={column.label}
              onChange={(event) => update({ ...column, label: event.target.value })}
            />
            <Shown
              checked={column.visible}
              disabled={column.key === 'paid'}
              change={(visible) => update({ ...column, visible })}
            />
          </div>
        )}
      </SortList>
      <Field label="Note under the statement">
        <textarea
          rows={3}
          value={statement.footnote}
          onChange={(event) =>
            change({ ...settings, statement: { ...statement, footnote: event.target.value } })
          }
        />
      </Field>
    </Editing>
  );
};

export const AssistantPage = () => {
  const { settings, change } = useEditor();
  const { assistant } = settings;
  const { aiModel, aiName } = useSession();
  return (
    <Editing title="Assistant" lead="The AI that answers producers about their own records.">
      <p className="note">
        {aiModel ? `${aiName} answers each question. ` : 'Built-in rules read each question. '}
        <a href="/operations/configuration/ai">
          {aiModel ? 'AI settings' : 'Connect an AI service'}
        </a>
      </p>
      <label className="check">
        <input
          type="checkbox"
          checked={assistant.enabled}
          onChange={(event) =>
            change({ ...settings, assistant: { ...assistant, enabled: event.target.checked } })
          }
        />
        Show Ask AI in the portal
      </label>
      <Field label="Suggested questions" hint="One per line, up to six.">
        <textarea
          rows={6}
          value={assistant.suggestions.join('\n')}
          onChange={(event) =>
            change({
              ...settings,
              assistant: { ...assistant, suggestions: event.target.value.split('\n').slice(0, 6) },
            })
          }
        />
      </Field>
    </Editing>
  );
};

export const VersionsPage = () => {
  const { state } = useEditor();
  const client = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const restore = useMutation({
    mutationFn: (number: number) => api<PortalState>('POST', `/portal/versions/${number}/restore`),
    onSuccess: async (next, number) => {
      client.setQueryData(['/portal'], next);
      toast(`Version ${number} is in your draft. Publish it to bring it back.`);
      await navigate('/production');
    },
  });
  return (
    <Page title="Versions" lead="Every version you published. Any of them can come back.">
      <Problem error={restore.error} />
      <Table
        label="Versions"
        empty="Nothing published yet. Producers see the standard portal."
        rows={state.versions}
        rowKey={(version) => String(version.number)}
        columns={[
          { name: 'Version', show: (version) => version.number },
          { name: 'Published', show: (version) => showDate(version.publishedAt) },
          { name: 'By', show: (version) => version.publishedBy },
          {
            name: 'Action',
            show: (version) =>
              version.number === state.versions[0]?.number ? (
                <span className="quiet">Live now</span>
              ) : (
                <button
                  type="button"
                  className="link-button"
                  onClick={() => restore.mutate(version.number)}
                >
                  Bring back version {version.number}
                </button>
              ),
          },
        ]}
      />
    </Page>
  );
};
