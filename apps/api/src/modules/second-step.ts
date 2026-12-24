import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

/** 160 random bits, written the way authenticator apps expect. */
export const newSecret = (): string =>
  [...randomBytes(32)].map((byte) => ALPHABET[byte % 32]).join('');

const decode = (secret: string): Buffer => {
  const bits = [...secret]
    .map((char) => ALPHABET.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
};

/** RFC 6238 with the usual settings: SHA-1, six digits, thirty seconds. */
export const codeAt = (secret: string, counter: number): string => {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', decode(secret)).update(message).digest();
  const offset = (digest.at(-1) ?? 0) & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
};

export const counterNow = (): number => Math.floor(Date.now() / 1000 / STEP_SECONDS);

/** The time step a code belongs to, or null. One step either side allows for a slow clock. */
export const matchCode = (secret: string, code: string, now = counterNow()): number | null => {
  if (!/^\d{6}$/.test(code)) return null;
  return (
    [now, now - 1, now + 1].find((counter) =>
      timingSafeEqual(Buffer.from(codeAt(secret, counter)), Buffer.from(code)),
    ) ?? null
  );
};
