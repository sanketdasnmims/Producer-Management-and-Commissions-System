import type { IsoDate } from '@pmc/domain';
import { conflict, notFound } from '../http/errors.js';
import { type Ctx, audit } from './context.js';

export const COURSE_KINDS = {
  GENERAL: 'General',
  ETHICS: 'Ethics',
  LAW: 'Laws and rules',
  PRODUCT: 'Product training',
  FLOOD: 'Flood',
  LONG_TERM_CARE: 'Long-term care',
  ANNUITY: 'Annuity suitability',
} as const;
export type CourseKind = keyof typeof COURSE_KINDS;

export interface Course {
  readonly id: string;
  readonly name: string;
  readonly kind: CourseKind;
  readonly provider: string;
  readonly hours: number | null;
  readonly states: string[];
  readonly lines: string[];
  readonly link: string;
  readonly effectiveFrom: IsoDate;
  readonly effectiveTo: IsoDate | null;
}

const COURSE = `SELECT id, name, kind, provider, hours::float AS hours, states, lines, link,
    effective_from AS "effectiveFrom", effective_to AS "effectiveTo" FROM course`;

export const listCourses = (ctx: Ctx): Promise<Course[]> =>
  ctx.tx.query<Course>(`${COURSE} ORDER BY name, provider`);

export const saveCourse = async (
  ctx: Ctx,
  id: string | null,
  course: Omit<Course, 'id'>,
): Promise<void> => {
  if (course.effectiveTo && course.effectiveTo < course.effectiveFrom)
    throw conflict('The last day is before the first day.');
  const values = [
    course.name,
    course.kind,
    course.provider,
    course.hours,
    course.states,
    course.lines,
    course.link,
    course.effectiveFrom,
    course.effectiveTo,
  ];
  const [row] = await ctx.tx.query<{ id: string }>(
    id
      ? `UPDATE course SET name = $1, kind = $2, provider = $3, hours = $4, states = $5, lines = $6, link = $7,
           effective_from = $8, effective_to = $9 WHERE id = $10 RETURNING id`
      : `INSERT INTO course (name, kind, provider, hours, states, lines, link, effective_from, effective_to)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (tenant_id, name, provider) DO NOTHING RETURNING id`,
    id ? [...values, id] : values,
  );
  if (!row) throw id ? notFound('That course') : conflict('This provider already has that course.');
  await audit(ctx, {
    action: 'COURSE_SAVED',
    subject: ['course', row.id],
    summary: `${course.name}, ${course.provider}`,
    after: course,
  });
};

/** Courses open today that would help this producer: required ones first, then hours they are short of. */
export const coursesFor = async (
  ctx: Ctx,
  partyId: string,
): Promise<(Course & { readonly why: string })[]> => {
  const [facts] = await ctx.tx.query<{ states: string[]; lines: string[] }>(
    `SELECT ARRAY(SELECT DISTINCT state FROM license WHERE party_id = $1 AND status = 'ACTIVE') AS states,
            ARRAY(SELECT DISTINCT product_line FROM selling_authority WHERE party_id = $1 AND status IN ('APPROVED', 'REQUESTED')) AS lines`,
    [partyId],
  );
  const open = (await listCourses(ctx)).filter(
    (course) =>
      course.effectiveFrom <= ctx.today &&
      (course.effectiveTo === null || course.effectiveTo >= ctx.today) &&
      (course.states.length === 0 ||
        course.states.some((state) => facts?.states.includes(state))) &&
      (course.lines.length === 0 || course.lines.some((line) => facts?.lines.includes(line))),
  );
  const missing = new Set(
    (
      await ctx.tx.query<{ course: string }>(
        `SELECT DISTINCT r.course FROM training_rule r WHERE r.product_line = ANY($2)
           AND NOT EXISTS (SELECT 1 FROM training_record t WHERE t.party_id = $1 AND t.course = r.course AND t.verified)`,
        [partyId, facts?.lines ?? []],
      )
    ).map((row) => row.course),
  );
  return open
    .map((course) => ({
      ...course,
      why: missing.has(course.name)
        ? 'You need this to sell'
        : course.hours
          ? `${course.hours} hours of ${COURSE_KINDS[course.kind].toLowerCase()}`
          : '',
    }))
    .sort((a, b) => Number(missing.has(b.name)) - Number(missing.has(a.name)));
};
