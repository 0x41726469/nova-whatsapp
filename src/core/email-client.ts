import tls from 'node:tls';

export interface EmailServiceConfig {
  enabled: boolean;
  imapHost: string;
  imapPort: number;
  imapUser: string;
  imapPass: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  from: string;
  resendApiKey: string;
}

export interface EmailInboxItem {
  seq: number;
  from: string;
  subject: string;
  date: string;
}

export interface EmailReadResult {
  seq: number;
  from: string;
  subject: string;
  date: string;
  snippet: string;
}

export interface TlsSocketLike {
  on(event: 'data', cb: (chunk: Buffer) => void): this;
  on(event: 'error', cb: (err: Error) => void): this;
  on(event: 'end' | 'close', cb: () => void): this;
  write(data: string | Buffer): boolean;
  end(): void;
  destroy(): void;
}

export type TlsConnectFn = (opts: {
  host: string;
  port: number;
  rejectUnauthorized: boolean;
}) => TlsSocketLike;

export function sanitizeEmailHeader(value: string): string {
  return value.replace(/[\r\n\0]+/g, ' ').trim();
}

export function isValidEmailAddress(email: string): boolean {
  const cleaned = sanitizeEmailHeader(email);
  if (cleaned !== email.trim() || cleaned.length > 254) {
    return false;
  }
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(cleaned);
}

function escapeImapQuoted(val: string): string {
  return `"${val.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function parseHeaderFields(rawHeaders: string): { from: string; subject: string; date: string } {
  const unfolded = rawHeaders.replace(/\r?\n[ \t]+/g, ' ');
  const getField = (name: string): string => {
    const re = new RegExp(`^${name}:\\s*(.+)$`, 'im');
    const m = re.exec(unfolded);
    return (m?.[1] ?? '').replace(/[\r\n\0]/g, ' ').trim().slice(0, 180);
  };
  return {
    from: getField('From') || '(unknown)',
    subject: getField('Subject') || '(no subject)',
    date: getField('Date') || '',
  };
}

class LineSocketReader {
  private buffer = '';
  private readonly socket: TlsSocketLike;
  private closed = false;

  constructor(socket: TlsSocketLike) {
    this.socket = socket;
    this.socket.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
    });
    this.socket.on('close', () => {
      this.closed = true;
    });
    this.socket.on('end', () => {
      this.closed = true;
    });
  }

  async waitFor(predicate: (buf: string) => boolean, timeoutMs = 10_000): Promise<string> {
    if (predicate(this.buffer)) {
      const out = this.buffer;
      this.buffer = '';
      return out;
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('Mail server connection timed out.'));
      }, timeoutMs);

      const onData = () => {
        if (predicate(this.buffer)) {
          const out = this.buffer;
          this.buffer = '';
          cleanup();
          resolve(out);
        }
      };
      const onErr = (err: Error) => {
        cleanup();
        reject(err);
      };
      const onClose = () => {
        if (predicate(this.buffer)) {
          const out = this.buffer;
          this.buffer = '';
          cleanup();
          resolve(out);
        } else {
          cleanup();
          reject(new Error('Mail server closed connection unexpectedly.'));
        }
      };

      const cleanup = () => {
        clearTimeout(timer);
        // Socket listeners stay lightweight for single short session
      };

      if (this.closed) {
        onClose();
        return;
      }

      this.socket.on('data', onData);
      this.socket.on('error', onErr);
      this.socket.on('close', onClose);
    });
  }
}

export class EmailService {
  private readonly config: EmailServiceConfig;
  private readonly connectTls: TlsConnectFn;
  private readonly fetchImpl: typeof fetch;

  constructor(
    config: EmailServiceConfig,
    deps?: {
      connectTls?: TlsConnectFn;
      fetchImpl?: typeof fetch;
    },
  ) {
    this.config = config;
    this.connectTls =
      deps?.connectTls ??
      ((opts) =>
        tls.connect({
          host: opts.host,
          port: opts.port,
          rejectUnauthorized: opts.rejectUnauthorized,
        }));
    this.fetchImpl = deps?.fetchImpl ?? fetch;
  }

  isEnabled(): boolean {
    return this.config.enabled;
  }

  isImapConfigured(): boolean {
    return Boolean(this.config.imapHost && this.config.imapUser && this.config.imapPass);
  }

  isSmtpConfigured(): boolean {
    return Boolean(
      this.config.smtpHost &&
        this.config.smtpUser &&
        this.config.smtpPass &&
        (this.config.from || this.config.smtpUser),
    );
  }

  isResendConfigured(): boolean {
    return Boolean(this.config.resendApiKey && this.config.from);
  }

  getStatusSummary(): {
    enabled: boolean;
    imapConfigured: boolean;
    imapHost: string | null;
    smtpConfigured: boolean;
    smtpHost: string | null;
    resendConfigured: boolean;
  } {
    return {
      enabled: this.config.enabled,
      imapConfigured: this.isImapConfigured(),
      imapHost: this.config.imapHost || null,
      smtpConfigured: this.isSmtpConfigured(),
      smtpHost: this.config.smtpHost || null,
      resendConfigured: this.isResendConfigured(),
    };
  }

  async listInbox(limit = 5): Promise<EmailInboxItem[]> {
    if (!this.config.enabled) {
      throw new Error('Integrasi email nonaktif (EMAIL_ENABLED=false).');
    }
    if (!this.isImapConfigured()) {
      throw new Error('Konfigurasi IMAPS belum lengkap di .env (EMAIL_IMAP_HOST/USER/PASS).');
    }

    const safeLimit = Math.max(1, Math.min(10, Math.floor(limit)));
    const socket = this.connectTls({
      host: this.config.imapHost,
      port: this.config.imapPort,
      rejectUnauthorized: true,
    });
    const reader = new LineSocketReader(socket);

    try {
      await reader.waitFor((b) => /\* (OK|PREAUTH)/i.test(b));

      socket.write(`A1 LOGIN ${escapeImapQuoted(this.config.imapUser)} ${escapeImapQuoted(this.config.imapPass)}\r\n`);
      const loginRes = await reader.waitFor((b) => /^A1 (OK|NO|BAD)/im.test(b));
      if (!/^A1 OK/im.test(loginRes)) {
        throw new Error('IMAPS authentication failed.');
      }

      socket.write('A2 EXAMINE INBOX\r\n');
      const examRes = await reader.waitFor((b) => /^A2 (OK|NO|BAD)/im.test(b));
      if (!/^A2 OK/im.test(examRes)) {
        throw new Error('Failed to open INBOX via IMAPS.');
      }

      const existsMatch = /\*\s+(\d+)\s+EXISTS/i.exec(examRes);
      const total = existsMatch ? Number(existsMatch[1]) : 0;
      if (total <= 0) {
        socket.write('A4 LOGOUT\r\n');
        return [];
      }

      const startSeq = Math.max(1, total - safeLimit + 1);
      socket.write(
        `A3 FETCH ${startSeq}:${total} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)])\r\n`,
      );
      const fetchRes = await reader.waitFor((b) => /^A3 (OK|NO|BAD)/im.test(b));

      socket.write('A4 LOGOUT\r\n');

      const items: EmailInboxItem[] = [];
      const chunks = fetchRes.split(/\*\s+(\d+)\s+FETCH\b/i);
      for (let i = 1; i < chunks.length; i += 2) {
        const seq = Number(chunks[i]);
        const block = chunks[i + 1] ?? '';
        const fields = parseHeaderFields(block);
        items.push({ seq, ...fields });
      }
      return items.sort((a, b) => b.seq - a.seq);
    } finally {
      socket.end();
      socket.destroy();
    }
  }

  async readMessage(seq: number): Promise<EmailReadResult> {
    if (!this.config.enabled) {
      throw new Error('Integrasi email nonaktif (EMAIL_ENABLED=false).');
    }
    if (!this.isImapConfigured()) {
      throw new Error('Konfigurasi IMAPS belum lengkap di .env.');
    }
    if (!Number.isInteger(seq) || seq < 1) {
      throw new Error('ID/nomor urut email harus berupa angka >= 1.');
    }

    const socket = this.connectTls({
      host: this.config.imapHost,
      port: this.config.imapPort,
      rejectUnauthorized: true,
    });
    const reader = new LineSocketReader(socket);

    try {
      await reader.waitFor((b) => /\* (OK|PREAUTH)/i.test(b));
      socket.write(`A1 LOGIN ${escapeImapQuoted(this.config.imapUser)} ${escapeImapQuoted(this.config.imapPass)}\r\n`);
      const loginRes = await reader.waitFor((b) => /^A1 (OK|NO|BAD)/im.test(b));
      if (!/^A1 OK/im.test(loginRes)) {
        throw new Error('IMAPS authentication failed.');
      }

      socket.write('A2 EXAMINE INBOX\r\n');
      await reader.waitFor((b) => /^A2 (OK|NO|BAD)/im.test(b));

      socket.write(
        `A3 FETCH ${seq} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE)] BODY.PEEK[TEXT]<0.2500>)\r\n`,
      );
      const fetchRes = await reader.waitFor((b) => /^A3 (OK|NO|BAD)/im.test(b));
      socket.write('A4 LOGOUT\r\n');

      if (!/^A3 OK/im.test(fetchRes) || !fetchRes.includes('FETCH')) {
        throw new Error(`Email #${seq} tidak ditemukan.`);
      }

      const fields = parseHeaderFields(fetchRes);
      const bodyStart = fetchRes.indexOf('BODY[TEXT]');
      let rawBody = '';
      if (bodyStart !== -1) {
        rawBody = fetchRes
          .slice(bodyStart)
          .replace(/^BODY\[TEXT\](?:<\d+>)?\s*(?:\{\d+\}\r?\n)?/i, '')
          .replace(/\)\r?\nA3 OK[\s\S]*$/i, '')
          .replace(/<[^>]+>/g, ' ')
          .replace(/=\r?\n/g, '')
          .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 1500);
      }

      return {
        seq,
        ...fields,
        snippet: rawBody || '(Isi teks tidak tersedia atau berupa lampiran MIME kompleks)',
      };
    } finally {
      socket.end();
      socket.destroy();
    }
  }

  async sendEmail(input: {
    to: string;
    subject: string;
    body: string;
  }): Promise<{ provider: 'resend' | 'smtps' }> {
    if (!this.config.enabled) {
      throw new Error('Integrasi email nonaktif (EMAIL_ENABLED=false).');
    }

    const cleanTo = sanitizeEmailHeader(input.to);
    if (!isValidEmailAddress(cleanTo)) {
      throw new Error('Alamat email tujuan tidak valid.');
    }

    const cleanSubject = sanitizeEmailHeader(input.subject).slice(0, 200);
    if (!cleanSubject) {
      throw new Error('Subject email tidak boleh kosong.');
    }

    const cleanBody = input.body.replace(/\0/g, '').trim().slice(0, 8000);
    if (!cleanBody) {
      throw new Error('Isi email tidak boleh kosong.');
    }

    const cleanFrom = sanitizeEmailHeader(this.config.from || this.config.smtpUser);
    if (!cleanFrom) {
      throw new Error('EMAIL_FROM belum dikonfigurasi di .env.');
    }

    if (this.isResendConfigured()) {
      const res = await this.fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: cleanFrom,
          to: [cleanTo],
          subject: cleanSubject,
          text: cleanBody,
        }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        throw new Error(`Resend API error: HTTP ${res.status}`);
      }
      return { provider: 'resend' };
    }

    if (!this.isSmtpConfigured()) {
      throw new Error(
        'Konfigurasi pengirim email belum tersedia (set RESEND_API_KEY atau EMAIL_SMTP_* di .env).',
      );
    }

    const socket = this.connectTls({
      host: this.config.smtpHost,
      port: this.config.smtpPort,
      rejectUnauthorized: true,
    });
    const reader = new LineSocketReader(socket);

    try {
      const greet = await reader.waitFor((b) => /^220[\s-]/m.test(b));
      if (!greet.startsWith('220')) throw new Error('SMTP greeting failed.');

      socket.write('EHLO nova.local\r\n');
      await reader.waitFor((b) => /^250\s/m.test(b));

      socket.write('AUTH LOGIN\r\n');
      await reader.waitFor((b) => /^334/m.test(b));
      socket.write(`${Buffer.from(this.config.smtpUser, 'utf8').toString('base64')}\r\n`);
      await reader.waitFor((b) => /^334/m.test(b));
      socket.write(`${Buffer.from(this.config.smtpPass, 'utf8').toString('base64')}\r\n`);
      const authRes = await reader.waitFor((b) => /^(235|535)/m.test(b));
      if (!authRes.startsWith('235')) {
        throw new Error('SMTPS authentication failed.');
      }

      const envelopeFrom = isValidEmailAddress(cleanFrom) ? cleanFrom : this.config.smtpUser;
      socket.write(`MAIL FROM:<${sanitizeEmailHeader(envelopeFrom)}>\r\n`);
      await reader.waitFor((b) => /^250/m.test(b));

      socket.write(`RCPT TO:<${cleanTo}>\r\n`);
      await reader.waitFor((b) => /^250/m.test(b));

      socket.write('DATA\r\n');
      await reader.waitFor((b) => /^354/m.test(b));

      const dotStuffedBody = cleanBody
        .replace(/\r?\n/g, '\r\n')
        .replace(/^\./gm, '..');
      const payload = [
        `From: ${cleanFrom}`,
        `To: ${cleanTo}`,
        `Subject: ${cleanSubject}`,
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        '',
        dotStuffedBody,
        '.',
        '',
      ].join('\r\n');
      socket.write(payload);
      const dataRes = await reader.waitFor((b) => /^(250|5\d\d|4\d\d)/m.test(b));
      if (!dataRes.startsWith('250')) {
        throw new Error('SMTPS rejected message body.');
      }

      socket.write('QUIT\r\n');
      return { provider: 'smtps' };
    } finally {
      socket.end();
      socket.destroy();
    }
  }
}
