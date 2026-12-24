/** Errors a caller can act on. Each message says what happened and, where useful, what to do. */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

export const notFound = (what: string): AppError =>
  new AppError(404, 'NOT_FOUND', `${what} was not found.`);
export const forbidden = (message = 'Your sign-in does not allow this.'): AppError =>
  new AppError(403, 'FORBIDDEN', message);
export const conflict = (message: string, details?: unknown): AppError =>
  new AppError(409, 'CONFLICT', message, details);
export const invalid = (message: string, details?: unknown): AppError =>
  new AppError(422, 'INVALID', message, details);
