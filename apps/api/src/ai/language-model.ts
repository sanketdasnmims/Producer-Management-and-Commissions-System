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
}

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

export const anthropicModel = (apiKey: string, model: string, baseURL?: string): LanguageModel => {
  const client = new Anthropic({
    apiKey,
    timeout: 60_000,
    maxRetries: 2,
    ...(baseURL ? { baseURL } : {}),
  });
  return {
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
