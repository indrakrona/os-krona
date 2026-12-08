import { Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { config } from './base';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Krona-styled email shell: ink header with the wordmark, white body, one coral button. */
export function emailHtml(opts: { heading: string; lines: string[]; button?: { label: string; url: string }; footer?: string }) {
  const body = opts.lines.map((l) => `<p style="margin:0 0 12px;font:15px/1.6 'Open Sans',Arial,sans-serif;color:#16171D">${l}</p>`).join('');
  const btn = opts.button
    ? `<p style="margin:20px 0 4px"><a href="${esc(opts.button.url)}" style="display:inline-block;background:#EC5051;color:#ffffff;padding:13px 22px;font:600 13px Montserrat,Arial,sans-serif;letter-spacing:.06em;text-decoration:none">${esc(opts.button.label)}</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;background:#F6F6F5">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F6F6F5;padding:24px 0"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;width:100%;background:#ffffff">
<tr><td style="background:#16171D;padding:18px 28px;font:600 22px Montserrat,Arial,sans-serif;color:#ffffff;letter-spacing:-.03em">Krona.<span style="font-size:12px;color:#8a8d90;letter-spacing:0"> OS</span></td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 16px;font:700 21px/1.25 Montserrat,Arial,sans-serif;color:#16171D">${esc(opts.heading)}</h1>
${body}${btn}
</td></tr>
<tr><td style="padding:16px 28px;border-top:1px solid #E3E3E3;font:12px/1.5 'Open Sans',Arial,sans-serif;color:#6B6F72">${opts.footer ?? 'You get this email because you use K-OS at Krona. Change email settings from your profile menu.'}</td></tr>
</table></td></tr></table></body></html>`;
}

export { esc as escapeHtml };

@Injectable()
export class MailService {
  private log = new Logger('Mail');
  private transport: Transporter;
  /** Last messages, kept for tests and the admin "recent emails" check. */
  readonly sent: Mail[] = [];

  constructor() {
    const { smtpUrl } = config();
    this.transport = smtpUrl ? nodemailer.createTransport(smtpUrl) : nodemailer.createTransport({ jsonTransport: true });
    if (!smtpUrl) this.log.warn('SMTP_URL is not set: emails are logged, not sent.');
  }

  async send(m: Mail) {
    this.sent.push(m);
    if (this.sent.length > 200) this.sent.shift();
    try {
      await this.transport.sendMail({ from: config().mailFrom, ...m });
      if (!config().smtpUrl) this.log.log(`(not sent) to=${m.to} subject="${m.subject}"`);
    } catch (e) {
      this.log.error(`Sending to ${m.to} failed: ${(e as Error).message}`);
    }
  }
}
