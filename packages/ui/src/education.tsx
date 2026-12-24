import { plural, words, showDate } from './format.js';
import { Tag } from './ui.js';

export const COURSE_KINDS: Readonly<Record<string, string>> = {
  GENERAL: 'General',
  ETHICS: 'Ethics',
  LAW: 'Laws and rules',
  PRODUCT: 'Product training',
  FLOOD: 'Flood',
  LONG_TERM_CARE: 'Long-term care',
  ANNUITY: 'Annuity suitability',
};
export const courseKind = (kind: string): string => COURSE_KINDS[kind] ?? words(kind);

export interface EducationState {
  readonly state: string;
  readonly needed: number;
  readonly done: number;
  readonly short: number;
  readonly from: string;
  readonly dueOn: string;
  readonly kinds: readonly {
    readonly kind: string;
    readonly needed: number;
    readonly done: number;
    readonly short: number;
  }[];
}
export interface CourseTaken {
  readonly id: string;
  readonly state: string;
  readonly course: string;
  readonly provider: string;
  readonly hours: number;
  readonly kind: string;
  readonly source: string;
  readonly completedOn: string;
}

/** FIX-18: needed, done and left for each type of hours, with every course that counted. */
export const EducationDetail = ({
  rows,
  courses,
}: {
  readonly rows: readonly EducationState[];
  readonly courses: readonly CourseTaken[];
}) =>
  rows.length === 0 ? (
    <p className="quiet">None of these states ask for hours.</p>
  ) : (
    <div className="stack">
      {rows.map((row) => {
        const counted = courses.filter(
          (course) =>
            course.state === row.state &&
            course.completedOn > row.from &&
            course.completedOn <= row.dueOn,
        );
        return (
          <details key={row.state} open={row.short > 0}>
            <summary>
              <strong>{row.state}</strong> {row.done} of {plural(row.needed, 'hour')} by{' '}
              {showDate(row.dueOn)}{' '}
              <Tag tone={row.short > 0 ? 'wait' : 'good'}>
                {row.short > 0 ? `${row.short} left` : 'Complete'}
              </Tag>
            </summary>
            <table className="plain">
              <thead>
                <tr>
                  <th scope="col">Type</th>
                  <th scope="col" className="number">
                    Needed
                  </th>
                  <th scope="col" className="number">
                    Done
                  </th>
                  <th scope="col" className="number">
                    Left
                  </th>
                </tr>
              </thead>
              <tbody>
                {row.kinds.map((item) => (
                  <tr key={item.kind}>
                    <th scope="row">{courseKind(item.kind)}</th>
                    <td className="number">{item.needed}</td>
                    <td className="number">{item.done}</td>
                    <td className="number">{item.short}</td>
                  </tr>
                ))}
                <tr>
                  <th scope="row">All types</th>
                  <td className="number">{row.needed}</td>
                  <td className="number">{row.done}</td>
                  <td className="number">{row.short}</td>
                </tr>
              </tbody>
            </table>
            {counted.length > 0 ? (
              <ul className="rows">
                {counted.map((course) => (
                  <li key={course.id}>
                    <span className="grow">
                      {course.course}, {course.provider}
                    </span>
                    <span className="quiet small">
                      {courseKind(course.kind)}, {plural(course.hours, 'hour')},{' '}
                      {showDate(course.completedOn)}
                      {course.source ? `, from ${course.source}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="quiet small">No course has counted yet in this period.</p>
            )}
          </details>
        );
      })}
    </div>
  );
