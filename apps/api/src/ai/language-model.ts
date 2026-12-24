import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';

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

export const anthropicModel = (apiKey: string, model: string): LanguageModel => {
  const client = new Anthropic({ apiKey, timeout: 60_000, maxRetries: 2 });
  return {
    extract: async ({ name, instructions, input, document, schema }) => {
      const { $schema: _, ...inputSchema } = z.toJSONSchema(schema, { io: 'input' });
      const response = await client.messages.create({
        model,
        max_tokens: 4096,
        system: instructions,
        tools: [
          {
            name,
            description: 'Return the result.',
            input_schema: inputSchema as Anthropic.Tool.InputSchema,
          },
        ],
        tool_choice: { type: 'tool', name },
        messages: [
          {
            role: 'user',
            content: [
              ...(document && document.mediaType !== 'application/pdf'
                ? [
                    {
                      type: 'image' as const,
                      source: {
                        type: 'base64' as const,
                        media_type: document.mediaType,
                        data: document.base64,
                      },
                    },
                  ]
                : []),
              ...(document?.mediaType === 'application/pdf'
                ? [
                    {
                      type: 'document' as const,
                      source: {
                        type: 'base64' as const,
                        media_type: document.mediaType,
                        data: document.base64,
                      },
                    },
                  ]
                : []),
              { type: 'text' as const, text: input },
            ],
          },
        ],
      });
      const answer = response.content.find((block) => block.type === 'tool_use');
      return schema.parse(answer?.input);
    },
  };
};
