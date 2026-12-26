import { z } from 'zod';

/**
 * ADR-010: the AI services a carrier can choose. All three take the same kind of call, so one client
 * serves them. Addresses and models are from each service's own documentation of December 2026. Only
 * the addresses here are ever called, so a key cannot be sent anywhere else.
 */
interface Provider {
  readonly name: string;
  readonly company: string;
  readonly keyPage: string;
  /** The first is the default. */
  readonly models: readonly { readonly id: string; readonly label: string }[];
  /** Places the service runs. Empty when there is only one address. */
  readonly regions: readonly { readonly id: string; readonly label: string }[];
  /** False keeps every file on the built-in reader, inside the server. */
  readonly readsFiles: boolean;
  /** What to settle before real records go there. */
  readonly caution: string | null;
}

export const PROVIDERS = {
  CLAUDE: {
    name: 'Claude',
    company: 'Anthropic',
    keyPage: 'platform.claude.com',
    models: [
      { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6, a good balance' },
      { id: 'claude-opus-5-6', label: 'Opus 5.6, for harder questions' },
      { id: 'claude-haiku-5-5', label: 'Haiku 5.5, the fastest' },
    ],
    regions: [],
    readsFiles: true,
    caution: null,
  },
  DEEPSEEK: {
    name: 'DeepSeek',
    company: 'DeepSeek',
    keyPage: 'platform.deepseek.com',
    models: [
      { id: 'deepseek-v4-pro', label: 'V4 Pro, for harder questions' },
      { id: 'deepseek-flash', label: 'Flash, the fastest' },
    ],
    regions: [],
    readsFiles: false,
    caution:
      'DeepSeek is a company in China. Ask whoever handles compliance before real records go there.',
  },
  QWEN: {
    name: 'Qwen',
    company: 'Alibaba Cloud',
    keyPage: 'www.alibabacloud.com/help/en/model-studio/get-api-key',
    models: [
      { id: 'qwen3.7-plus', label: 'Qwen 3.7 Plus, a good balance' },
      { id: 'qwen4-max', label: 'Qwen 4 Max, for harder questions' },
      { id: 'qwen3.8-flash', label: 'Qwen 3.8 Flash, the fastest' },
    ],
    regions: [
      { id: 'us-east-1', label: 'United States (Virginia)' },
      { id: 'eu-central-1', label: 'Germany (Frankfurt)' },
      { id: 'ap-southeast-1', label: 'Singapore' },
      { id: 'ap-northeast-1', label: 'Japan (Tokyo)' },
    ],
    readsFiles: false,
    caution:
      'Qwen is run by Alibaba Cloud, a company in China. Ask whoever handles compliance before real records go to the region you choose.',
  },
} as const satisfies Record<string, Provider>;

export type ProviderKey = keyof typeof PROVIDERS;
export const providerOf = (key: ProviderKey): Provider => PROVIDERS[key];

/** What the setup page offers. */
export const aiServices = () =>
  (Object.keys(PROVIDERS) as ProviderKey[]).map((key) => ({ key, ...providerOf(key) }));

/** Which service, model and place. An empty model means the one in the server's settings. */
export interface AiChoice {
  readonly provider: ProviderKey;
  readonly model: string;
  readonly region: string;
  readonly workspace: string;
}

const SHAPES: Record<ProviderKey, readonly [shape: RegExp, message: string]> = {
  CLAUDE: [
    /^sk-ant-[\w-]{10,300}$/,
    'An Anthropic key starts with sk-ant-. Copy the whole key and paste it again.',
  ],
  DEEPSEEK: [
    /^sk-(?!ant-)[\w.-]{10,300}$/,
    'A DeepSeek key starts with sk-, and not with sk-ant-. Copy the whole key and paste it again.',
  ],
  QWEN: [
    /^sk-(?!ant-)[\w.-]{10,300}$/,
    'An Alibaba Cloud Model Studio key starts with sk-, and not with sk-ant-. Copy the whole key and paste it again.',
  ],
};

export const aiInput = z
  .object({
    provider: z.enum(Object.keys(PROVIDERS) as [ProviderKey, ...ProviderKey[]]).default('CLAUDE'),
    model: z.string().max(80).default(''),
    region: z.string().max(40).default(''),
    workspace: z.string().trim().max(63).default(''),
    /** Left out to keep the key that is there and change the model or region. */
    key: z.string().trim().max(320).default(''),
  })
  .superRefine(({ provider, model, region, workspace, key }, ctx) => {
    const { models, regions } = providerOf(provider);
    const wrong = (path: string, message: string): void =>
      ctx.addIssue({ code: 'custom', path: [path], message });
    if (model && !models.some((item) => item.id === model))
      wrong('model', 'Choose one of the models in the list.');
    if (regions.length > 0) {
      if (!regions.some((item) => item.id === region)) wrong('region', 'Choose a region.');
      // It becomes part of the address, so nothing but one plain word may pass.
      if (!/^[a-z0-9](?:[a-z0-9-]{1,61})[a-z0-9]$/i.test(workspace))
        wrong('workspace', 'Enter the workspace ID, with only letters, numbers and dashes.');
    }
    const [shape, message] = SHAPES[provider];
    if (key && !shape.test(key)) wrong('key', message);
  });

/** Where calls go. Undefined is Anthropic itself, the client's own default. */
export const addressOf = ({ provider, region, workspace }: AiChoice): string | undefined => {
  switch (provider) {
    case 'CLAUDE':
      return undefined;
    case 'DEEPSEEK':
      return 'https://api.deepseek.com/anthropic';
    case 'QWEN':
      return `https://${workspace}.${region}.maas.aliyuncs.com/apps/anthropic`;
  }
};
