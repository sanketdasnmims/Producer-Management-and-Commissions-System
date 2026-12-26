import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { type AiChoice, providerOf } from '../ai/providers.js';
import { type LanguageModel, NoAnswer } from '../ai/language-model.js';
import type { Database } from '../db/database.js';
import { conflict, forbidden, invalid } from '../http/errors.js';
import type { FileSealer } from '../ports/registry.js';
import { type Ctx, audit, seesSensitive } from './context.js';

/**
 * A carrier adds its own key for an AI service on screen. The key is tried before it is saved, kept
 * sealed, and never shown again. Each carrier has its own, so one never pays for or uses another's.
 */
export const CLAUDE: AiChoice = { provider: 'CLAUDE', model: '', region: '', workspace: '' };

/** Makes a model from a key. Tests give one that never leaves the machine. */
export type ConnectModel = (key: string, choice: AiChoice) => LanguageModel;

/** Who may read bank and tax records decides whether they may be sent to an outside service. */
export const mayChangeAi = (ctx: Ctx): void => {
  if (!seesSensitive(ctx) || ctx.via === 'AGENT')
    throw forbidden('Only someone with access to sensitive records can change the AI key.');
};

/** What to do about a failed call, in words for the person who added the key. */
export const explain = (failure: unknown, { provider }: AiChoice = CLAUDE): string => {
  const { company, regions } = providerOf(provider);
  const status = failure instanceof Anthropic.APIError ? (failure.status as number | undefined) : 0;
  const said = failure instanceof Error ? failure.message : '';
  const place = regions.length > 0 ? ' Check the region and workspace too.' : '';
  if (status === 402 || (status === 400 && /credit|billing|balance|arrear/i.test(said)))
    return `Your ${company} account has no credit left. Add some there, then try again.`;
  if (failure instanceof Anthropic.AuthenticationError)
    return `${company} did not accept this key. Copy it again, or make a new one.${place}`;
  if (failure instanceof Anthropic.PermissionDeniedError)
    return `This key is not allowed to use the model. Check its workspace at ${company}.`;
  if (failure instanceof Anthropic.NotFoundError || (status === 400 && /model/i.test(said)))
    return `This key cannot reach the model this app uses. Check the models your ${company} account has.${place}`;
  if (failure instanceof Anthropic.RateLimitError)
    return `Your ${company} account is at its limit. Wait a few minutes, or raise the limit there.`;
  if (failure instanceof Anthropic.APIConnectionError)
    return regions.length > 0
      ? `${company} could not be reached. Check the region and workspace ID, and the internet connection of this server.`
      : `${company} could not be reached. Check the internet connection of this server, then try again.`;
  return `${company} answered, but not in a way this app can use. Try again in a few minutes.`;
};

const tryOut = async (model: LanguageModel, choice: AiChoice): Promise<void> => {
  try {
    // The same kind of call as every real one, so passing it means the rest works too.
    await model.extract({
      name: 'connection_test',
      instructions: 'This checks a connection. Return the word you are given.',
      input: 'The word is: ready',
      schema: z.object({ word: z.string() }),
    });
  } catch (failure) {
    throw invalid(explain(failure, choice));
  }
};

export const readAi = async (ctx: Ctx, onServer: boolean) => {
  const [row] = await ctx.tx.query<{
    ending: string;
    addedBy: string;
    addedAt: string;
    problem: string;
    problemAt: string | null;
    provider: AiChoice['provider'];
    model: string;
    region: string;
    workspace: string;
  }>(
    `SELECT key_ending AS ending, added_by AS "addedBy", added_at AS "addedAt", problem, problem_at AS "problemAt",
            provider, model, region, workspace
     FROM ai_connection`,
  );
  return { connection: row ?? null, onServer };
};

/** The key to use: the one typed, or the saved one when only the model or region changes. */
export const keyFor = async (
  ctx: Ctx,
  files: FileSealer,
  typed: string,
  { provider }: AiChoice,
): Promise<string> => {
  mayChangeAi(ctx);
  if (typed) return typed;
  const [row] = await ctx.tx.query<{ key: Buffer }>(
    // A key only ever goes to the service it was made for.
    'SELECT api_key AS key FROM ai_connection WHERE provider = $1',
    [provider],
  );
  if (!row) throw invalid(`Paste a key from ${providerOf(provider).company}.`);
  return files.open(row.key).toString('utf8');
};

/** Checked in its own step, so no database lock is held while the service answers. */
export const checkKey = (connect: ConnectModel, key: string, choice: AiChoice): Promise<void> =>
  tryOut(connect(key, choice), choice);

export const saveKey = async (
  ctx: Ctx,
  files: FileSealer,
  key: string,
  choice: AiChoice,
): Promise<void> => {
  mayChangeAi(ctx);
  const { name, regions } = providerOf(choice.provider);
  await ctx.tx.query(
    `INSERT INTO ai_connection (api_key, key_ending, added_by, provider, model, region, workspace)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id) DO UPDATE SET api_key = $1, key_ending = $2, added_by = $3,
       provider = $4, model = $5, region = $6, workspace = $7,
       added_at = now(), problem = '', problem_at = NULL`,
    [
      files.seal(Buffer.from(key)),
      key.slice(-4),
      ctx.actor.name,
      choice.provider,
      choice.model,
      regions.length > 0 ? choice.region : '',
      regions.length > 0 ? choice.workspace : '',
    ],
  );
  await audit(ctx, {
    action: 'AI_KEY_SAVED',
    subject: ['setting', 'ai'],
    summary: `Connected ${name} with a key ending ${key.slice(-4)}.${choice.model ? ` Model: ${choice.model}.` : ''}`,
  });
};

export const removeKey = async (ctx: Ctx): Promise<void> => {
  mayChangeAi(ctx);
  const [gone] = await ctx.tx.query<{ ending: string; provider: AiChoice['provider'] }>(
    'DELETE FROM ai_connection RETURNING key_ending AS ending, provider',
  );
  if (!gone) throw conflict('No key is saved.');
  await audit(ctx, {
    action: 'AI_KEY_REMOVED',
    subject: ['setting', 'ai'],
    summary: `Removed the ${providerOf(gone.provider).name} key ending ${gone.ending}.`,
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
    tx.query<AiChoice & { key: Buffer; problem: string }>(
      'SELECT api_key AS key, problem, provider, model, region, workspace FROM ai_connection',
    ),
  );
  if (!row) return shared;
  const model = connect(files.open(row.key).toString('utf8'), row);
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
      if (!(failure instanceof NoAnswer)) await note(explain(failure, row));
      throw failure;
    }
  };
  return {
    filesStayHere: !providerOf(row.provider).readsFiles,
    extract: (request) => watched(model.extract(request)),
    ...(research ? { research: (request) => watched(research(request)) } : {}),
  };
};
