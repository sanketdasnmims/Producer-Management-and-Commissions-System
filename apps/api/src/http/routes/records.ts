import { orByRules } from '../../ai/language-model.js';
import type { FastifyInstance } from 'fastify';
import { progressFor, scorecardFor, setGoal } from '../../modules/scorecard.js';
import { z } from 'zod';
import { readDocument } from '../../ai/read-document.js';
import { csvRecords, toCsv } from '../../csv.js';
import {
  bulkFile,
  listFilings,
  requestAppointment,
  submitFiling,
  withdrawFiling,
} from '../../modules/appointments.js';
import { confirmReading, decideDocument, readAdded } from '../../modules/document-reading.js';
import { listAdvances, listLines } from '../../modules/commissions.js';
import type { Ctx } from '../../modules/context.js';
import {
  DOCUMENT_KINDS,
  type DocumentKind,
  addDocument,
  listDocuments,
  openDocument,
} from '../../modules/documents.js';
import {
  applicationArrived,
  listWaiting,
  planBatch,
  sendBatch,
} from '../../modules/just-in-time.js';
import { addNote, listMessages, listNotes, sendMessage } from '../../modules/messages.js';
import {
  assignCase,
  closeCase,
  getCase,
  invite,
  inviteMany,
  listCases,
  listInvitations,
  returnCase,
  screenWaiting,
  setCaseTerms,
  termChoices,
  withdrawInvitation,
} from '../../modules/onboarding.js';
import {
  COURSE_KINDS,
  type CourseKind,
  coursesFor,
  listCourses,
  saveCourse,
} from '../../modules/education.js';
import { inactiveProducers } from '../../modules/inactive.js';
import {
  addContact,
  removeContact,
  setIdentity,
  tellRegistry,
} from '../../modules/person-record.js';
import {
  addEducation,
  changeBank,
  educationGaps,
  listColleagues,
  setPayHold,
  setSensitiveAccess,
  updateContact,
} from '../../modules/people.js';
import { listProducers } from '../../modules/producers.js';
import {
  advanceHistory,
  getPolicy,
  hierarchiesFor,
  homeFigures,
  listDebts,
  listHeld,
  listPayees,
  payFor,
  search,
} from '../../modules/records.js';
import {
  addAccount,
  confirmPayee,
  previewSplit,
  readSplit,
  removeAccount,
  saveSplit,
} from '../../modules/payees.js';
import { bankEffect, listRuns, nextPay } from '../../modules/runs.js';
import { listPolicies } from '../../modules/sales.js';
import { getStatement, statementCsv, statementPdf } from '../../modules/statements.js';
import { listExpiries } from '../../modules/expiries.js';
import { type Simulation, runDaily, simulate, syncMany, syncProducer } from '../../modules/sync.js';
import { loadParameters } from '../../modules/parameters.js';
import { listWorkItems } from '../../modules/work-items.js';
import { invalid } from '../errors.js';
import { sendFile } from '../files.js';
import { type Services, byId, routesFor, fileModelOf } from '../route.js';
import {
  goal,
  arrival,
  bank,
  caseTerms,
  productLine,
  contact,
  date,
  document,
  positiveAmount,
  reason,
  state,
  upload,
} from '../schemas.js';

const authority = z.enum(['LIFE', 'HEALTH', 'PROPERTY_CASUALTY']);
const kinds = Object.keys(DOCUMENT_KINDS) as [DocumentKind, ...DocumentKind[]];
const newDocument = upload.extend({
  kind: z.enum(kinds),
  expiresOn: date.nullable().default(null),
});
/** What a person confirmed, by the name of each field that was read. */
const values = z.record(z.string().max(40), z.string().max(300));
const courseKind = z.enum(Object.keys(COURSE_KINDS) as [CourseKind, ...CourseKind[]]);
const newCourse = z.object({
  name: z.string().trim().min(2).max(120),
  kind: courseKind,
  provider: z.string().trim().min(2).max(80),
  hours: z.number().min(0.5).max(200).nullable(),
  states: z.array(state).max(60),
  lines: z.array(productLine),
  link: z.union([
    z.literal(''),
    z.url({ protocol: /^https$/, error: 'Use a link that starts with https.' }),
  ]),
  effectiveFrom: date,
  effectiveTo: date.nullable(),
});
const extraContact = z.object({
  kind: z.enum(['EMAIL', 'PHONE', 'ADDRESS']),
  label: z.string().trim().min(2, 'Say what it is, such as Office.').max(40),
  value: z.string().trim().min(3).max(200),
});
const subject = z.object({ type: z.enum(['party', 'policy', 'onboarding_case']), id: z.uuid() });

const simulation: z.ZodType<Simulation> = z.discriminatedUnion('action', [
  z.object({ action: z.literal('EXPIRE'), state }),
  z.object({ action: z.literal('RESTORE') }),
  z.object({ action: z.literal('FAIL_SYNC'), on: z.boolean() }),
  z.object({ action: z.literal('REGULATORY_ACTION'), text: z.string().trim().min(3).max(200) }),
  z.object({ action: z.literal('FILING'), answer: z.enum(['ACCEPT', 'REJECT', 'WAIT']) }),
]);

const preview = { preview: z.boolean().default(true) };
const bulk = z.discriminatedUnion('action', [
  z.object({
    ...preview,
    action: z.literal('APPOINT'),
    partyIds: z.array(z.uuid()).min(1).max(200),
    state,
    lineOfAuthority: authority,
  }),
  z.object({
    ...preview,
    action: z.literal('RENEW'),
    appointmentIds: z.array(z.uuid()).min(1).max(200),
  }),
  z.object({
    ...preview,
    action: z.literal('END'),
    appointmentIds: z.array(z.uuid()).min(1).max(200),
    forCause: z.boolean().default(false),
    reason,
  }),
]);

/** Producer, application, policy and pay records, for the pages that show one thing in full. */
export const recordRoutes = (app: FastifyInstance, services: Services): void => {
  const route = routesFor(app, services);
  const { ports } = services;
  const ops = 'OPERATIONS' as const;
  const readIt = async (
    { id }: { readonly id: string },
    file: z.output<typeof newDocument>,
    run: <T>(work: (ctx: Ctx) => Promise<T>) => Promise<T>,
  ) => ({
    id,
    reading:
      (
        await readAdded(
          { ...file, id },
          { run, model: await fileModelOf(services, run), today: services.today() },
        )
      )?.kept ?? null,
  });

  route('GET', '/api/home', { for: ops, handle: homeFigures });
  route('GET', '/api/search', {
    for: ops,
    query: z.object({ q: z.string().trim().min(2).max(80) }),
    handle: (ctx, { query }) => search(ctx, query.q),
  });

  // Licenses, filings and expiries
  route('POST', '/api/producers/:id/sync', {
    for: ops,
    params: byId,
    handle: async (ctx, { params }) => {
      const result = await syncProducer(ctx, ports, params.id);
      await screenWaiting(ctx, ports, params.id);
      return result;
    },
  });
  route('POST', '/api/sync', {
    for: ops,
    body: z.object({ partyIds: z.array(z.uuid()).min(1).max(500).nullable().default(null) }),
    handle: (ctx, { body }) => syncMany(ctx, ports, body.partyIds),
  });
  route('POST', '/api/daily', { for: ops, handle: (ctx) => runDaily(ctx, ports, true) });
  route('GET', '/api/daily', {
    for: ops,
    handle: (ctx) =>
      ctx.tx.query(
        `SELECT ran_on AS "ranOn", finished_at::text AS "finishedAt", result->>'summary' AS summary
         FROM job_run WHERE job = 'DAILY' ORDER BY ran_on DESC LIMIT 14`,
      ),
  });
  route('POST', '/api/producers/:id/simulate', {
    for: ops,
    params: byId,
    body: simulation,
    handle: (ctx, { params, body }) => simulate(ctx, ports, params.id, body),
  });
  route('GET', '/api/expiries', {
    for: ops,
    query: z.object({ days: z.coerce.number().int().min(0).max(1000).optional() }),
    handle: (ctx, { query }) =>
      listExpiries(ctx, query.days === undefined ? {} : { days: query.days }),
  });
  route('GET', '/api/filings', {
    for: ops,
    query: z.object({ partyId: z.uuid().optional(), status: z.string().max(20).optional() }),
    handle: (ctx, { query }) => listFilings(ctx, query),
  });
  route('GET', '/api/appointments/waiting', { for: ops, handle: listWaiting });
  route('POST', '/api/appointments/arrived', {
    for: ops,
    body: arrival,
    handle: (ctx, { body }) => applicationArrived(ctx, ports, body),
  });
  const batch = z.object({
    partyIds: z.array(z.uuid()).min(1, 'Choose at least one producer.').max(200),
    states: z.array(state).min(1, 'Choose at least one state.').max(50),
    lines: z.array(productLine).min(1, 'Choose at least one line.'),
    entityIds: z.array(z.uuid()).max(20).optional(),
  });
  route('POST', '/api/appointments/plan', {
    for: ops,
    body: batch,
    handle: (ctx, { body }) => planBatch(ctx, body),
  });
  route('POST', '/api/appointments/send', {
    for: ops,
    body: batch,
    handle: (ctx, { body }) => sendBatch(ctx, ports, body),
  });
  route('POST', '/api/filings/bulk', {
    for: ops,
    body: bulk,
    handle: (ctx, { body }) => bulkFile(ctx, ports, body, body.preview),
  });
  route('POST', '/api/filings/draft', {
    for: ops,
    body: z.object({ partyId: z.uuid(), state, lineOfAuthority: authority }),
    handle: (ctx, { body }) =>
      requestAppointment(ctx, ports, { ...body, firstBusiness: true }, true),
  });
  route('POST', '/api/filings/:id/submit', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => submitFiling(ctx, ports, params.id),
  });
  route('DELETE', '/api/filings/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => withdrawFiling(ctx, params.id),
  });

  // Applications and invitations
  route('GET', '/api/applications', { for: ops, handle: (ctx) => listCases(ctx, true) });
  route('GET', '/api/applications/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => getCase(ctx, params.id),
  });
  route('POST', '/api/applications/:id/owner', {
    for: ops,
    params: byId,
    body: z.object({ ownerId: z.uuid() }),
    handle: (ctx, { params, body }) => assignCase(ctx, params.id, body.ownerId),
  });
  route('POST', '/api/applications/:id/close', {
    for: ops,
    params: byId,
    body: z.object({ reason }),
    handle: (ctx, { params, body }) => closeCase(ctx, ports, params.id, body.reason),
  });
  route('POST', '/api/applications/:id/terms', {
    for: ops,
    params: byId,
    body: caseTerms,
    handle: (ctx, { params, body }) => setCaseTerms(ctx, params.id, body),
  });
  route('POST', '/api/applications/:id/return', {
    for: ops,
    params: byId,
    body: z.object({
      corrections: z
        .array(
          z.object({
            step: z.string().max(60),
            note: z.string().trim().min(5, 'Say what is needed.').max(400),
          }),
        )
        .min(1, 'Choose what needs a correction.')
        .max(20),
    }),
    handle: (ctx, { params, body }) => returnCase(ctx, ports, params.id, body.corrections),
  });
  route('GET', '/api/term-choices', { for: ops, handle: termChoices });
  route('GET', '/api/invitations', { for: ops, handle: listInvitations });
  route('POST', '/api/invitations', {
    for: ops,
    body: z.object({
      email: z.email('Enter a full email address.'),
      name: z.string().trim().max(120).default(''),
      terms: caseTerms.optional(),
    }),
    handle: (ctx, { body }) => invite(ctx, ports, body),
  });
  route('POST', '/api/invitations/file', {
    for: ops,
    body: document,
    handle: (ctx, { body }) => {
      const rows = csvRecords(Buffer.from(body.base64, 'base64').toString('utf8'));
      if (rows.length === 0) throw invalid('That file has no rows under its headings.');
      if (rows.length > 1000) throw invalid('Send at most 1,000 invitations at a time.');
      return inviteMany(ctx, ports, rows);
    },
  });
  route('DELETE', '/api/invitations/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => withdrawInvitation(ctx, params.id),
  });

  // Documents, notes and messages
  route('GET', '/api/documents', {
    for: ops,
    query: z.object({ partyId: z.uuid().optional() }),
    handle: (ctx, { query }) => listDocuments(ctx, { partyId: query.partyId }),
  });
  route('POST', '/api/producers/:id/documents', {
    for: ops,
    params: byId,
    body: newDocument,
    handle: async (ctx, { params, body }) => ({
      id: await addDocument(ctx, ports, {
        ...body,
        partyId: params.id,
        contents: Buffer.from(body.base64, 'base64'),
      }),
    }),
    after: readIt,
  });
  route('POST', '/api/documents/:id/confirm', {
    for: ops,
    params: byId,
    body: z.object({ values }),
    handle: (ctx, { params, body }) => confirmReading(ctx, params.id, body.values),
  });
  route('POST', '/api/me/documents/:id/confirm', {
    for: 'PRODUCER',
    params: byId,
    body: z.object({ values }),
    handle: (ctx, { params, body }) => confirmReading(ctx, params.id, body.values),
  });
  /** Fills in a bank form from a voided check. The numbers go back to the person and are not kept. */
  for (const [address, role] of [
    ['/api/read-check', ops],
    ['/api/me/read-check', 'PRODUCER'],
  ] as const)
    route('POST', address, {
      for: role,
      body: upload,
      handle: async (ctx) => (await loadParameters(ctx)).ai_confidence_min,
      after: async (minimumConfidence, body, run) =>
        orByRules(await fileModelOf(services, run), (model) =>
          readDocument('VOIDED_CHECK', body, {
            model,
            today: services.today(),
            minimumConfidence,
          }),
        ),
    });
  route('POST', '/api/documents/:id/review', {
    for: ops,
    params: byId,
    body: z.object({
      accept: z.boolean(),
      reason: z.string().trim().max(500).optional(),
      expiresOn: date.nullable().optional(),
      values: values.optional(),
    }),
    handle: (ctx, { params, body }) => decideDocument(ctx, ports, params.id, body),
  });
  for (const [address, role] of [
    ['/api/documents/:id/file', ops],
    ['/api/me/documents/:id/file', 'PRODUCER'],
  ] as const) {
    route('GET', address, {
      for: role,
      params: byId,
      handle: async (ctx, { params }, reply) => {
        const file = await openDocument(ctx, ports, params.id);
        return sendFile(reply, { ...file, body: file.contents });
      },
    });
  }
  route('GET', '/api/notes', {
    for: ops,
    query: subject,
    handle: (ctx, { query }) => listNotes(ctx, query.type, query.id),
  });
  route('POST', '/api/notes', {
    for: ops,
    body: subject.extend({ body: z.string().trim().min(1, 'Write a note.').max(4000) }),
    handle: (ctx, { body }) => addNote(ctx, body.type, body.id, body.body),
  });
  route('GET', '/api/producers/:id/messages', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => listMessages(ctx, params.id),
  });
  route('POST', '/api/producers/:id/messages', {
    for: ops,
    params: byId,
    body: z.object({
      subject: z.string().trim().min(2).max(160),
      body: z.string().trim().min(2).max(4000),
    }),
    handle: async (ctx, { params, body }) => {
      const sent = await sendMessage(ctx, ports, { partyId: params.id, ...body });
      if (!sent) throw invalid('This producer has no email address.');
    },
  });

  // One producer
  route('GET', '/api/producers/:id/hierarchies', {
    for: ops,
    params: byId,
    query: z.object({ date: date.optional() }),
    handle: (ctx, { params, query }) => hierarchiesFor(ctx, params.id, query.date ?? ctx.today),
  });
  route('GET', '/api/producers/:id/pay', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => payFor(ctx, params.id),
  });
  route('GET', '/api/producers/:id/scorecard', {
    for: ops,
    params: byId,
    query: z.object({ team: z.enum(['0', '1']).default('0') }),
    handle: (ctx, { params, query }) => scorecardFor(ctx, params.id, query.team === '1'),
  });
  route('GET', '/api/producers/:id/progress', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => progressFor(ctx, params.id),
  });
  route('PUT', '/api/producers/:id/goals', {
    for: ops,
    params: byId,
    body: goal,
    handle: (ctx, { params, body }) => setGoal(ctx, params.id, body),
  });
  const contactChange = contact.extend({ tellRegistry: z.boolean().default(false) });
  const changeContact = async (
    ctx: Ctx,
    id: string,
    { tellRegistry: tell, ...next }: z.output<typeof contactChange>,
  ) => {
    await updateContact(ctx, id, next);
    return tell ? tellRegistry(ctx, ports, id, next) : { sent: null };
  };
  route('PUT', '/api/producers/:id/contact', {
    for: ops,
    params: byId,
    body: contactChange,
    handle: (ctx, { params, body }) => changeContact(ctx, params.id, body),
  });
  route('PUT', '/api/producers/:id/identity', {
    for: ops,
    params: byId,
    body: z.object({
      birthDate: date.nullable().optional(),
      taxId: z.string().trim().min(9).max(12).optional(),
    }),
    handle: (ctx, { params, body }) => setIdentity(ctx, ports, params.id, body),
  });
  route('POST', '/api/producers/:id/contacts', {
    for: ops,
    params: byId,
    body: extraContact,
    handle: (ctx, { params, body }) => addContact(ctx, params.id, body),
  });
  route('DELETE', '/api/producers/:id/contacts/:contactId', {
    for: ops,
    params: byId.extend({ contactId: z.uuid() }),
    handle: (ctx, { params }) => removeContact(ctx, params.id, params.contactId),
  });
  route('POST', '/api/me/contacts', {
    for: 'PRODUCER',
    body: extraContact,
    handle: (ctx, { body }) => addContact(ctx, ctx.actor.partyId ?? '', body),
  });
  route('DELETE', '/api/me/contacts/:id', {
    for: 'PRODUCER',
    params: byId,
    handle: (ctx, { params }) => removeContact(ctx, ctx.actor.partyId ?? '', params.id),
  });
  // Courses and producers who no longer sell
  route('GET', '/api/courses', { for: ops, handle: listCourses });
  route('POST', '/api/courses', {
    for: ops,
    body: newCourse,
    handle: (ctx, { body }) => saveCourse(ctx, null, body),
  });
  route('PUT', '/api/courses/:id', {
    for: ops,
    params: byId,
    body: newCourse,
    handle: (ctx, { params, body }) => saveCourse(ctx, params.id, body),
  });
  route('GET', '/api/me/courses', {
    for: 'PRODUCER',
    handle: (ctx) => coursesFor(ctx, ctx.actor.partyId ?? ''),
  });
  route('GET', '/api/inactive', {
    for: ops,
    query: z.object({ months: z.coerce.number().int().min(3).max(60).default(12) }),
    handle: (ctx, { query }) => inactiveProducers(ctx, query.months),
  });
  const payRules = z
    .array(
      z.object({
        line: productLine.nullable(),
        upTo: positiveAmount.nullable(),
        shares: z
          .array(
            z.object({
              accountId: z.union([z.literal('MAIN'), z.uuid()]),
              pct: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/, 'Use a number like 60 or 33.5.'),
            }),
          )
          .min(1)
          .max(10),
      }),
    )
    .max(10);
  const splitInput = z.object({ effectiveFrom: date, rules: payRules });
  /** The same four actions for operations and for producers themselves. */
  for (const [base, who, idOf] of [
    ['/api/producers/:id', ops, (_ctx: Ctx, id: string) => id],
    ['/api/me', 'PRODUCER' as const, (ctx: Ctx) => ctx.actor.partyId ?? ''],
  ] as const) {
    const params = z.object({ id: z.uuid().optional(), account: z.uuid().optional() });
    route('GET', `${base}/pay-split`, {
      for: who,
      params,
      handle: (ctx, { params: at }) => readSplit(ctx, idOf(ctx, at.id ?? '')),
    });
    route('PUT', `${base}/pay-split`, {
      for: who,
      params,
      body: splitInput,
      handle: (ctx, { params: at, body }) => saveSplit(ctx, ports, idOf(ctx, at.id ?? ''), body),
    });
    route('POST', `${base}/pay-split/preview`, {
      for: who,
      params,
      body: z.object({ rules: payRules }),
      handle: async (ctx, { params: at, body }) => {
        const id = idOf(ctx, at.id ?? '');
        return previewSplit(ctx, id, body.rules, (await nextPay(ctx, id)).amount);
      },
    });
    route('GET', `${base}/bank-effect`, {
      for: who,
      params,
      handle: (ctx, { params: at }) => bankEffect(ctx, idOf(ctx, at.id ?? '')),
    });
    route('POST', `${base}/accounts`, {
      for: who,
      params,
      body: bank,
      handle: (ctx, { params: at, body }) => addAccount(ctx, ports, idOf(ctx, at.id ?? ''), body),
    });
    route('DELETE', `${base}/accounts/:account`, {
      for: who,
      params,
      handle: (ctx, { params: at }) => removeAccount(ctx, idOf(ctx, at.id ?? ''), at.account ?? ''),
    });
  }
  route('POST', '/api/payees/:id/confirm', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => confirmPayee(ctx, params.id),
  });
  route('PUT', '/api/producers/:id/bank', {
    for: ops,
    params: byId,
    body: bank,
    handle: (ctx, { params, body }) => changeBank(ctx, ports, params.id, body),
  });
  route('PUT', '/api/producers/:id/pay-hold', {
    for: ops,
    params: byId,
    body: z.object({ reason: reason.nullable() }),
    handle: (ctx, { params, body }) => setPayHold(ctx, params.id, body.reason),
  });
  route('POST', '/api/producers/:id/education', {
    for: ops,
    params: byId,
    body: z.object({
      state,
      course: z.string().trim().min(2).max(120),
      provider: z.string().trim().min(2).max(120),
      hours: z.number().positive().max(100),
      completedOn: date,
      kind: courseKind.default('GENERAL'),
    }),
    handle: (ctx, { params, body }) => addEducation(ctx, params.id, body),
  });
  route('GET', '/api/education', {
    for: ops,
    handle: (ctx) => educationGaps(ctx, 365),
  });

  // Policies and pay
  route('GET', '/api/policies/:id', {
    for: ops,
    params: byId,
    handle: (ctx, { params }) => getPolicy(ctx, params.id),
  });
  for (const [address, role] of [
    ['/api/advances/:id/history', ops],
    ['/api/me/advances/:id/history', 'PRODUCER'],
  ] as const) {
    route('GET', address, {
      for: role,
      params: byId,
      handle: (ctx, { params }) => advanceHistory(ctx, params.id),
    });
  }
  route('GET', '/api/held', { for: ops, handle: listHeld });
  route('GET', '/api/debts', { for: ops, handle: (ctx) => listDebts(ctx) });
  route('GET', '/api/payees', { for: ops, handle: listPayees });
  for (const [address, role] of [
    ['/api/statements/:id', ops],
    ['/api/me/statements/:id', 'PRODUCER'],
  ] as const) {
    route('GET', address, {
      for: role,
      params: byId,
      handle: (ctx, { params }) => getStatement(ctx, params.id),
    });
    route('GET', `${address}/file/:format`, {
      for: role,
      params: byId.extend({ format: z.enum(['pdf', 'csv']) }),
      handle: async (ctx, { params }, reply) => {
        const statement = await getStatement(ctx, params.id);
        return params.format === 'csv'
          ? sendFile(reply, { ...statementCsv(statement), mediaType: 'text/csv' })
          : sendFile(reply, { ...(await statementPdf(statement)), mediaType: 'application/pdf' });
      },
    });
  }

  // Lists people keep
  route('GET', '/api/views', {
    for: ops,
    handle: (ctx) =>
      ctx.tx.query(
        `SELECT v.id, v.name, v.path, v.shared, u.name AS owner, v.owner_id = $1 AS own FROM saved_view v
         JOIN app_user u ON u.id = v.owner_id WHERE v.shared OR v.owner_id = $1 ORDER BY v.name`,
        [ctx.actor.id],
      ),
  });
  route('POST', '/api/views', {
    for: ops,
    body: z.object({
      name: z.string().trim().min(2, 'Give it a name.').max(60),
      path: z
        .string()
        .regex(/^\/production\/[a-z-]+(\?[\w=&%+.-]*)?$/)
        .max(500),
      shared: z.boolean().default(false),
    }),
    handle: async (ctx, { body }) => {
      await ctx.tx.query(
        'INSERT INTO saved_view (name, path, shared, owner_id) VALUES ($1, $2, $3, $4)',
        [body.name, body.path, body.shared, ctx.actor.id],
      );
    },
  });
  route('DELETE', '/api/views/:id', {
    for: ops,
    params: byId,
    handle: async (ctx, { params }) => {
      await ctx.tx.query('DELETE FROM saved_view WHERE id = $1 AND owner_id = $2', [
        params.id,
        ctx.actor.id,
      ]);
    },
  });

  // People who work here
  route('GET', '/api/colleagues', { for: ops, handle: listColleagues });
  route('PUT', '/api/colleagues/:id/sensitive', {
    for: ops,
    params: byId,
    body: z.object({ allow: z.boolean() }),
    handle: (ctx, { params, body }) => setSensitiveAccess(ctx, params.id, body.allow),
  });

  // The producer's own records
  route('GET', '/api/me/documents', {
    for: 'PRODUCER',
    handle: (ctx) => listDocuments(ctx, { partyId: ctx.actor.partyId ?? '' }),
  });
  route('POST', '/api/me/documents', {
    for: 'PRODUCER',
    body: newDocument.extend({
      kind: z.enum(['INSURANCE', 'W9', 'VOIDED_CHECK', 'TRAINING', 'OTHER']),
    }),
    handle: async (ctx, { body }) => ({
      id: await addDocument(ctx, ports, {
        ...body,
        partyId: ctx.actor.partyId ?? '',
        contents: Buffer.from(body.base64, 'base64'),
      }),
    }),
    after: readIt,
  });
  route('PUT', '/api/me/contact', {
    for: 'PRODUCER',
    body: contactChange,
    handle: (ctx, { body }) => changeContact(ctx, ctx.actor.partyId ?? '', body),
  });
  route('PUT', '/api/me/bank', {
    for: 'PRODUCER',
    body: bank,
    handle: (ctx, { body }) => changeBank(ctx, ports, ctx.actor.partyId ?? '', body),
  });

  /** REP-6: the main tables as files, from the same lists the screens show. */
  const EXPORTS = {
    producers: {
      columns: ['name', 'npn', 'level', 'upline', 'status', 'policies', 'premium'],
      rows: (ctx, q) => listProducers(ctx, q, 100_000),
    },
    policies: {
      columns: [
        'number',
        'product',
        'productLine',
        'state',
        'customer',
        'status',
        'saleDate',
        'annualPremium',
        'soldBy',
      ],
      rows: async (ctx, q) =>
        (await listPolicies(ctx, { search: q, limit: 100_000 })).map((row) => ({
          ...row,
          soldBy: row.sellers.map((seller) => `${seller.name} ${seller.pct}%`).join('; '),
        })),
    },
    lines: {
      columns: [
        'partyName',
        'kind',
        'policyNumber',
        'product',
        'earnedOn',
        'status',
        'holdReason',
        'amount',
      ],
      rows: (ctx) => listLines(ctx, { limit: 100_000 }),
    },
    runs: {
      columns: [
        'periodEnd',
        'frequency',
        'status',
        'preparedBy',
        'approvedBy',
        'people',
        'held',
        'paid',
      ],
      rows: (ctx) => listRuns(ctx),
    },
    advances: {
      columns: [
        'partyName',
        'policyNumber',
        'policyStatus',
        'openedOn',
        'advanced',
        'repaid',
        'recovered',
        'balance',
      ],
      rows: (ctx) => listAdvances(ctx, null),
    },
    tasks: {
      columns: ['title', 'detail', 'why', 'assignee', 'dueOn', 'amount'],
      rows: (ctx) => listWorkItems(ctx),
    },
    held: {
      columns: ['number', 'producers', 'since', 'reasons', 'amount'],
      rows: (ctx) => listHeld(ctx),
    },
    debts: {
      columns: ['name', 'kind', 'owed', 'unsecured', 'policies', 'oldestDays'],
      rows: (ctx) => listDebts(ctx),
    },
    payees: {
      columns: [
        'name',
        'payFrequency',
        'bankName',
        'bankLast4',
        'hold',
        'lastPaidOn',
        'lastPaid',
        'balance',
      ],
      rows: (ctx) => listPayees(ctx),
    },
    applications: {
      columns: [
        'name',
        'npn',
        'source',
        'status',
        'owner',
        'startedAt',
        'submittedAt',
        'decidedAt',
        'nextAction',
        'daysOpen',
      ],
      rows: (ctx) => listCases(ctx, true),
    },
    filings: {
      columns: [
        'partyName',
        'action',
        'state',
        'lineOfAuthority',
        'status',
        'reason',
        'fee',
        'dueOn',
        'tries',
      ],
      rows: (ctx) => listFilings(ctx),
    },
  } as const satisfies Record<
    string,
    {
      readonly columns: readonly string[];
      readonly rows: (ctx: Ctx, q: string) => Promise<readonly object[]>;
    }
  >;
  type ExportKey = keyof typeof EXPORTS;
  const heading = (key: string): string => {
    const text = key.replace(/([A-Z0-9]+)/g, ' $1').toLowerCase();
    return text.charAt(0).toUpperCase() + text.slice(1);
  };
  route('GET', '/api/export/:list', {
    for: ops,
    params: z.object({ list: z.enum(Object.keys(EXPORTS) as [ExportKey, ...ExportKey[]]) }),
    query: z.object({ search: z.string().max(80).default('') }),
    handle: async (ctx, { params, query }, reply) => {
      const { columns, rows } = EXPORTS[params.list];
      const found = await (rows as (c: typeof ctx, q: string) => Promise<readonly object[]>)(
        ctx,
        query.search,
      );
      return sendFile(reply, {
        name: `${params.list}-${ctx.today}.csv`,
        mediaType: 'text/csv',
        body: toCsv(
          columns.map((key) => ({ key, label: heading(key) })),
          found.map((row) => {
            const values = row as Record<string, unknown>;
            return Object.fromEntries(
              columns.map((key) => [
                key,
                Array.isArray(values[key]) ? values[key].join(' ') : values[key],
              ]),
            );
          }),
        ),
      });
    },
  });
};
