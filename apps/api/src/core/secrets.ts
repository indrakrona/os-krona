import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';

/** Encrypt small secrets (the Google refresh token) at rest with SECRET_KEY. */
const key = () => {
  const s = process.env.SECRET_KEY;
  if (!s) throw new Error('SECRET_KEY is not set');
  return createHash('sha256').update(s).digest();
};

export const hasSecretKey = () => !!process.env.SECRET_KEY;

export function seal(plain: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key(), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), body].map((b) => b.toString('base64url')).join('.');
}

export function open(sealed: string) {
  const [iv, tag, body] = sealed.split('.').map((p) => Buffer.from(p, 'base64url'));
  const d = createDecipheriv('aes-256-gcm', key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}
