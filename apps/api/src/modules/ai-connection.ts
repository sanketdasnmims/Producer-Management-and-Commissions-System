import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { type LanguageModel, NoAnswer } from '../ai/language-model.js';
import type { Database } from '../db/database.js';
import { conflict, forbidden, invalid } from '../http/errors.js';
import type { FileSealer } from '../ports/registry.js';
import { type Ctx, audit, seesSensitive } from './context.js';

/**
 * A carrier adds its own key for Claude on screen. The key is tried before it is saved, kept sealed,
 * and never shown again. Each carrier has its own, so one never pays for or uses another's.
 */
export const aiKeyInput = z.object({
  key: z
    .string()
    .trim()
    .regex(
      /^sk-ant-[\w-]{10,300}$/,
      'An Anthropic key starts with sk-ant-. Copy the whole key and paste it again.',
    ),
});

/** Makes a model from a key. Tests give one that never leaves the machine. */
export type ConnectModel = (key: string) => LanguageModel;

/** Who may read bank and tax records decides whether they may be sent to an outside service. */
export const mayChangeAi = (ctx: Ctx): void => {
  if (!seesSensitive(ctx) || ctx.via === 'AGENT')
    throw forbidden('Only someone with access to sensitive records can change the AI key.');
};

/** What to do about a failed call, in words for the person who added the key. */
export const explain = (failure: unknown): string => {
  if (failure instanceof Anthropic.AuthenticationError)
    return 'Anthropic did not accept this key. Copy it again, or make a new one.';
  if (failure instanceof Anthropic.PermissionDeniedError)
    return 'This key is not allowed to use the model. Check its workspace at Anthropic.';
  if (failure instanceof Anthropic.NotFoundError)
    return 'This key cannot reach the model this app uses. Check the models your Anthropic account has.';
  if (failure instanceof Anthropic.RateLimitError)
    return 'Your Anthropic account is at its limit. Wait a few minutes, or raise the limit there.';
  if (failure instanceof Anthropic.BadRequestError && /credit|billing/i.test(failure.message))
    return 'Your Anthropic account has no credit left. Add some there, then try again.';
  if (failure instanceof Anthropic.APIConnectionError)
    return 'Anthropic could not be reached. Check the internet connection of this server, then try again.';
  return 'Anthropic answered, but not in a way this app can use. Try again in a few minutes.';
};

const tryOut = async (model: LanguageModel): Promise<void> => {
  try {
    // The same kind of call as every real one, so passing it means the rest works too.
    await model.extract({
      name: 'connection_test',
      instructions: 'This checks a connection. Return the word you are given.',
      input: 'The word is: ready',
      schema: z.object({ word: z.string() }),
    });
  } catch (failure) {
    throw invalid(explain(failure));
  }
};

export const readAi = async (ctx: Ctx, onServer: boolean) => {
  const [row] = await ctx.tx.query<{
    ending: string;
    addedBy: string;
    addedAt: string;
    problem: string;
    problemAt: string | null;
  }>(
    `SELECT key_ending AS ending, added_by AS "addedBy", added_at AS "addedAt", problem, problem_at AS "problemAt"
     FROM ai_connection`,
  );
  return { connection: row ?? null, onServer };
};

/** Checked in its own step, so no database lock is held while Anthropic answers. */
export const checkKey = (connect: ConnectModel, key: string): Promise<void> => tryOut(connect(key));

export const saveKey = async (ctx: Ctx, files: FileSealer, key: string): Promise<void> => {
  mayChangeAi(ctx);
  await ctx.tx.query(
    `INSERT INTO ai_connection (api_key, key_ending, added_by) VALUES ($1, $2, $3)
     ON CONFLICT (tenant_id) DO UPDATE SET api_key = $1, key_ending = $2, added_by = $3,
       added_at = now(), problem = '', problem_at = NULL`,
    [files.seal(Buffer.from(key)), key.slice(-4), ctx.actor.name],
  );
  await audit(ctx, {
    action: 'AI_KEY_SAVED',
    subject: ['setting', 'ai'],
    summary: `Connected Claude with a key ending ${key.slice(-4)}.`,
  });
};

export const removeKey = async (ctx: Ctx): Promise<void> => {
  mayChangeAi(ctx);
  const [gone] = await ctx.tx.query<{ ending: string }>(
    'DELETE FROM ai_connection RETURNING key_ending AS ending',
  );
  if (!gone) throw conflict('No key is saved.');
  await audit(ctx, {
    action: 'AI_KEY_REMOVED',
    subject: ['setting', 'ai'],
    summary: `Removed the Claude key ending ${gone.ending}.`,
  });
};

export interface ModelSource {
  readonly db: Database;
  readonly files: FileSealer;
  readonly connect: ConnectModel;
  /** From the server's own settings. Used by carriers that have not added a key. */
  readonly shared: LanguageModel | null;
}

/** The model for one carrier, or null when built-in rules should do the work. */
export const modelFor = async (
  { db, files, connect, shared }: ModelSource,
  tenantId: string,
): Promise<LanguageModel | null> => {
  const [row] = await db.tenant(tenantId, (tx) =>
    tx.query<{ key: Buffer; problem: string }>('SELECT api_key AS key, problem FROM ai_connection'),
  );
  if (!row) return shared;
  const model = connect(files.open(row.key).toString('utf8'));
  const note = (problem: string): Promise<unknown> =>
    db.tenant(tenantId, (tx) =>
      tx.query(
        `UPDATE ai_connection SET problem = $1, problem_at = CASE WHEN $1 <> '' THEN now() END`,
        [problem],
      ),
    );
  const { research } = model;
  /** Keeps the setup page honest about whether the key works. */
  const watched = async <T>(work: Promise<T>): Promise<T> => {
    try {
      const result = await work;
      if (row.problem) await note('');
      return result;
    } catch (failure) {
      if (!(failure instanceof NoAnswer)) await note(explain(failure));
      throw failure;
    }
  };
  return {
    extract: (request) => watched(model.extract(request)),
    ...(research ? { research: (request) => watched(research(request)) } : {}),
  };
};
