import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { AppError } from '../http/errors.js';

export interface ModelDocument {
  readonly mediaType: 'application/pdf' | 'image/png' | 'image/jpeg';
  readonly base64: string;
}

/** The only door to a language model. It returns data that fits a schema, never free actions. */
export interface LanguageModel {
  extract<T>(request: {
    readonly name: string;
    readonly instructions: string;
    readonly input: string;
    readonly document?: ModelDocument | undefined;
    readonly schema: z.ZodType<T>;
  }): Promise<T>;
  /**
   * Looks things up before it answers. It can only use the lookups it is given, and `check` can
   * send an answer back with a reason. A model that can only fill in a form leaves this out.
   */
  research?<T>(request: Research<T>): Promise<T>;
  /** True when files must be read inside the server and never sent to this service. */
  readonly filesStayHere?: boolean;
}

export interface Lookup {
  readonly name: string;
  readonly about: string;
  readonly schema: z.ZodType;
  readonly run: (input: unknown) => Promise<unknown>;
}

export interface Research<T> {
  readonly instructions: string;
  readonly messages: readonly { readonly from: 'PERSON' | 'MODEL'; readonly text: string }[];
  readonly lookups: readonly Lookup[];
  readonly answer: { readonly name: string; readonly schema: z.ZodType<T> };
  /** What is wrong with an answer, or null when it may be shown. */
  readonly check: (answer: T) => string | null;
}

/** The model worked, but gave nothing that may be shown. That is no fault of the connection. */
export class NoAnswer extends Error {}

/** With a model when it works, and with the built-in rules when it does not, so nobody is stuck. */
export const orByRules = async <T>(
  model: LanguageModel | null,
  work: (model: LanguageModel | null) => Promise<T>,
): Promise<T> => {
  if (!model) return work(null);
  try {
    return await work(model);
  } catch (failure) {
    // An error meant for the person, such as an unreadable file, is not the model's fault.
    if (failure instanceof AppError) throw failure;
    return work(null);
  }
};

const documentBlock = ({ mediaType, base64 }: ModelDocument): Anthropic.ContentBlockParam =>
  mediaType === 'application/pdf'
    ? { type: 'document', source: { type: 'base64', media_type: mediaType, data: base64 } }
    : { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64 } };

const MOST_ROUNDS = 12;
const MOST_TRIES = 3;
/** After this it must answer with what it has, because someone is waiting. */
const HURRY_AFTER_MS = 60_000;
const MOST_TEXT = 40_000;

const toolFrom = (name: string, description: string, schema: z.ZodType): Anthropic.Tool => {
  const { $schema: _, ...input } = z.toJSONSchema(schema, { io: 'input' });
  return { name, description, input_schema: input as Anthropic.Tool.InputSchema };
};

const askResearch = async <T>(
  client: Anthropic,
  model: string,
  { instructions, messages, lookups, answer, check }: Research<T>,
  plainSystem: boolean,
): Promise<T> => {
  const started = Date.now();
  const talk: Anthropic.MessageParam[] = messages.map(({ from, text }) => ({
    role: from === 'PERSON' ? 'user' : 'assistant',
    content: text,
  }));
  const tools = [
    ...lookups.map((item) => toolFrom(item.name, item.about, item.schema)),
    toolFrom(answer.name, 'Give the final answer. Always finish by calling this.', answer.schema),
  ];
  let tries = 0;
  for (let round = 1; round <= MOST_ROUNDS; round += 1) {
    const response = await client.messages.create({
      model,
      max_tokens: 16_000,
      // The same words and tools start every round, so they are read once and kept for a few minutes.
      // Only Anthropic documents both, so another service gets the plain form.
      system: plainSystem
        ? instructions
        : [{ type: 'text', text: instructions, cache_control: { type: 'ephemeral' } }],
      tools,
      tool_choice: { type: 'auto' },
      messages: talk,
    });
    if (response.content.length === 0) break;
    // Sent back unchanged: it holds the thinking that the next round builds on.
    talk.push({ role: 'assistant', content: response.content });
    const calls = response.content.filter((block) => block.type === 'tool_use');
    const hurry =
      round >= MOST_ROUNDS - 2 || Date.now() - started > HURRY_AFTER_MS
        ? 'No more lookups. Answer now with what you have.'
        : null;
    if (calls.length === 0) {
      tries += 1;
      if (tries >= MOST_TRIES) break;
      talk.push({ role: 'user', content: `Finish by calling the tool ${answer.name}.` });
      continue;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    const reply = (id: string, content: string, failed: boolean): void => {
      results.push({ type: 'tool_result', tool_use_id: id, content, is_error: failed });
    };
    const seen = await Promise.all(
      calls.map(async (call) => {
        const item = lookups.find((other) => other.name === call.name);
        if (!item) return null;
        const input = item.schema.safeParse(call.input);
        if (!input.success) return { failed: true, text: z.prettifyError(input.error) };
        const text = JSON.stringify(await item.run(input.data));
        return text.length > MOST_TEXT
          ? { failed: true, text: 'That is too much to read at once. Ask for less.' }
          : { failed: false, text };
      }),
    );
    for (const [index, call] of calls.entries()) {
      const found = seen[index];
      if (found) {
        reply(call.id, found.text, found.failed);
        continue;
      }
      if (call.name !== answer.name) {
        reply(call.id, 'There is no such tool.', true);
        continue;
      }
      const given = answer.schema.safeParse(call.input);
      const wrong = given.success ? check(given.data) : z.prettifyError(given.error);
      if (given.success && wrong === null) return given.data;
      tries += 1;
      reply(call.id, wrong ?? '', true);
    }
    if (tries >= MOST_TRIES) break;
    talk.push({
      role: 'user',
      content: [...results, ...(hurry ? [{ type: 'text' as const, text: hurry }] : [])],
    });
  }
  throw new NoAnswer('No answer that could be checked.');
};

/** One client for every service that takes Anthropic's kind of call. No address means Anthropic. */
export const anthropicModel = (
  apiKey: string,
  model: string,
  baseURL?: string,
  filesStayHere = false,
): LanguageModel => {
  const client = new Anthropic({
    apiKey,
    timeout: 60_000,
    maxRetries: 2,
    ...(baseURL ? { baseURL } : {}),
  });
  return {
    filesStayHere,
    research: (request) => askResearch(client, model, request, baseURL !== undefined),
    extract: async ({ name, instructions, input, document, schema }) => {
      const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' });
      const ask = async (): Promise<unknown> => {
        const response = await client.messages.create({
          model,
          // Thinking counts toward this too, so it leaves room for both.
          max_tokens: 16_000,
          system: `${instructions}\nGive your result by calling the tool ${name} exactly once. Write nothing else.`,
          tools: [
            {
              name,
              description: 'Return the result. Always call this.',
              input_schema: inputSchema as Anthropic.Tool.InputSchema,
            },
          ],
          // Newer models refuse to be forced to use a tool, so it is asked for and checked instead.
          tool_choice: { type: 'auto' },
          messages: [
            {
              role: 'user',
              content: [
                ...(document ? [documentBlock(document)] : []),
                { type: 'text', text: input },
              ],
            },
          ],
        });
        return response.content.find((block) => block.type === 'tool_use')?.input;
      };
      const first = schema.safeParse(await ask());
      // Once more when it wrote text or left something out. After that the rules take over.
      return first.success ? first.data : schema.parse(await ask());
    },
  };
};
