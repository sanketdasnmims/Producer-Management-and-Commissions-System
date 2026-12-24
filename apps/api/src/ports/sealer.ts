import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import type { FileSealer } from './registry.js';

const IV = 12;
const TAG = 16;

/** AES-256-GCM. A changed byte makes opening fail, so a stored file cannot be altered unseen. */
export const createSealer = (secret: string): FileSealer => {
  const key = createHash('sha256').update(secret).digest();
  return {
    seal: (contents) => {
      const iv = randomBytes(IV);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const body = Buffer.concat([cipher.update(contents), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    },
    open: (sealed) => {
      const decipher = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV));
      decipher.setAuthTag(sealed.subarray(IV, IV + TAG));
      return Buffer.concat([decipher.update(sealed.subarray(IV + TAG)), decipher.final()]);
    },
  };
};
