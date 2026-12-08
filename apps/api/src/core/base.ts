import { createParamDecorator, ExecutionContext, SetMetadata, HttpException, HttpStatus } from '@nestjs/common';
import type { InferSelectModel } from 'drizzle-orm';
import type { schema } from '../db';

export const DB_TOKEN = 'DB';

export type MemberRow = InferSelectModel<typeof schema.members>;
export type SpaceRow = InferSelectModel<typeof schema.spaces>;
export type FolderRow = InferSelectModel<typeof schema.folders>;
export type ListRow = InferSelectModel<typeof schema.lists>;
export type TaskRow = InferSelectModel<typeof schema.tasks>;
export type GrantRow = InferSelectModel<typeof schema.grants>;

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);

export const Me = createParamDecorator((_: unknown, ctx: ExecutionContext): MemberRow => ctx.switchToHttp().getRequest().member);

export const fail = (status: number, message: string) => new HttpException({ message }, status);
export const notFound = (what = 'Not found') => fail(HttpStatus.NOT_FOUND, what);
export const forbidden = (what = 'You do not have access to this') => fail(HttpStatus.FORBIDDEN, what);
export const bad = (what: string) => fail(HttpStatus.BAD_REQUEST, what);

export const config = () => ({
  appUrl: (process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, ''),
  tz: process.env.APP_TZ ?? 'Asia/Jakarta',
  digestHour: Number(process.env.DIGEST_HOUR ?? 8),
  smtpUrl: process.env.SMTP_URL ?? '',
  mailFrom: process.env.MAIL_FROM ?? 'K-OS <no-reply@krona.co.id>',
  secureCookies: (process.env.APP_URL ?? '').startsWith('https://'),
});

export const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.slice(0, max) : '');
