import type { FastifyReply } from 'fastify';

/** Sends a file to save. Nothing uploaded by a person is ever shown as a page of this site. */
export const sendFile = (
  reply: FastifyReply,
  file: { readonly name: string; readonly mediaType: string; readonly body: Buffer | string },
): Buffer | string => {
  const ascii = file.name.replace(/[^\w .()-]/g, '_');
  void reply
    .header('content-type', file.mediaType)
    .header(
      'content-disposition',
      `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(file.name)}`,
    )
    .header('cache-control', 'no-store')
    .header('x-content-type-options', 'nosniff');
  return file.body;
};
