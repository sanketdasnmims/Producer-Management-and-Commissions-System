import {
  COURSE_KINDS,
  Field,
  FormDrawer,
  LINE_NAMES,
  Load,
  Page,
  Table,
  api,
  courseKind,
  post,
  showDate,
  useSession,
} from '@pmc/ui';
import type { ProductLine } from '@pmc/domain';
import { useState } from 'react';

interface Course {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly provider: string;
  readonly hours: number | null;
  readonly states: string[];
  readonly lines: ProductLine[];
  readonly link: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

/** FIX-18: courses producers can start from their portal. */
export const CoursesPage = () => {
  const { today } = useSession();
  const [open, setOpen] = useState<Course | 'NEW' | null>(null);
  const course = open === 'NEW' ? null : open;
  return (
    <Page
      title="Courses"
      lead="Producers see the ones that fit their states and products, with a link to start."
      actions={
        <button type="button" className="button main" onClick={() => setOpen('NEW')}>
          Add a course
        </button>
      }
    >
      <Load<Course[]> path="/courses">
        {(rows) => (
          <Table
            label="Courses"
            empty="No course yet. Add the ones your providers offer."
            rows={rows}
            rowKey={(row) => row.id}
            open={setOpen}
            columns={[
              { name: 'Course', show: (row) => row.name },
              { name: 'Type', show: (row) => courseKind(row.kind) },
              { name: 'Provider', show: (row) => row.provider },
              { name: 'Hours', number: true, show: (row) => row.hours ?? '' },
              { name: 'States', extra: true, show: (row) => row.states.join(', ') || 'All' },
              {
                name: 'Offered',
                show: (row) =>
                  `From ${showDate(row.effectiveFrom)}${row.effectiveTo ? ` to ${showDate(row.effectiveTo)}` : ''}`,
              },
            ]}
          />
        )}
      </Load>
      {open ? (
        <FormDrawer
          title={course ? 'Change this course' : 'Add a course'}
          button="Save course"
          close={() => setOpen(null)}
          save={async (form) => {
            const body = {
              name: form.text('name'),
              kind: form.text('kind'),
              provider: form.text('provider'),
              hours: form.text('hours') ? Number(form.text('hours')) : null,
              states: form
                .text('states')
                .toUpperCase()
                .split(/[\s,]+/)
                .filter(Boolean),
              lines: form.data.getAll('lines').map(String),
              link: form.text('link'),
              effectiveFrom: form.text('effectiveFrom'),
              effectiveTo: form.optional('effectiveTo'),
            };
            await (course ? api('PUT', `/courses/${course.id}`, body) : post('/courses', body));
            return 'Course saved';
          }}
        >
          <Field label="Name" hint="Use the same name as in Selling rules when it is required.">
            <input name="name" required minLength={2} defaultValue={course?.name} />
          </Field>
          <div className="form-grid">
            <Field label="Type">
              <select name="kind" defaultValue={course?.kind ?? 'GENERAL'}>
                {Object.entries(COURSE_KINDS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Provider">
              <input name="provider" required minLength={2} defaultValue={course?.provider} />
            </Field>
            <Field label="Hours" hint="Leave empty if it gives none.">
              <input
                name="hours"
                type="number"
                min={0.5}
                max={200}
                step={0.5}
                defaultValue={course?.hours ?? ''}
              />
            </Field>
            <Field label="States" hint="Such as OH, TX. Empty means all.">
              <input name="states" defaultValue={course?.states.join(', ')} />
            </Field>
          </div>
          <Field label="Link to start">
            <input
              name="link"
              type="url"
              placeholder="https://"
              pattern="https://.+"
              defaultValue={course?.link}
            />
          </Field>
          <fieldset className="stack tight">
            <legend>Product lines. None chosen means every line.</legend>
            {Object.entries(LINE_NAMES).map(([line, name]) => (
              <label key={line} className="check">
                <input
                  type="checkbox"
                  name="lines"
                  value={line}
                  defaultChecked={course?.lines.includes(line as ProductLine)}
                />
                {name}
              </label>
            ))}
          </fieldset>
          <div className="form-grid">
            <Field label="Offered from">
              <input
                name="effectiveFrom"
                type="date"
                required
                defaultValue={course?.effectiveFrom ?? today}
              />
            </Field>
            <Field label="Until" hint="Leave empty if it stays.">
              <input name="effectiveTo" type="date" defaultValue={course?.effectiveTo ?? ''} />
            </Field>
          </div>
        </FormDrawer>
      ) : null}
    </Page>
  );
};
