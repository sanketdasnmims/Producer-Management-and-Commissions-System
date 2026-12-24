import type { ClearanceCell } from './types.js';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

// While the agent works, every call says so, and history records it (ADR-005).
let agentActing = false;
export const actAsAgent = (acting: boolean): void => {
  agentActing = acting;
};

let appName = 'operations';
let viewAs: string | null = null;
/** Set once at start-up: which app this is, and the producer it is being previewed as, if any. */
export const configureApi = (options: {
  readonly app: 'portal' | 'operations';
  readonly viewAs?: string | null;
}): void => {
  appName = options.app;
  viewAs = options.viewAs ?? null;
};
// These belong to the person at the keyboard, even while they look at a producer's portal.
const OWN = /^\/(session|portal)\b/;

export const api = async <T = unknown>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: object,
  headers: Record<string, string> = {},
): Promise<T> => {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: {
        'x-app': appName,
        ...(viewAs && !OWN.test(path) ? { 'x-view-as': viewAs } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(agentActing ? { 'x-acted-by': 'agent' } : {}),
        ...headers,
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new ApiError(0, 'OFFLINE', 'No connection. Check the network and try again.');
  }
  const data = (await response.json().catch(() => null)) as
    (T & { code?: string; message?: string }) | null;
  if (!response.ok) {
    throw new ApiError(
      response.status,
      data?.code ?? 'FAILED',
      data?.message ?? 'Something went wrong. Nothing was saved.',
    );
  }
  return data as T;
};

export const get = <T>(path: string): Promise<T> => api<T>('GET', path);
export const post = <T = unknown>(path: string, body?: object): Promise<T> =>
  api<T>('POST', path, body);

export const missingFor = (cell: ClearanceCell): string[] =>
  cell.requirements.filter((rule) => !rule.met).map((rule) => rule.reason);
