import { createServer, type Server, type Socket } from 'node:net';
import { Mailer, type TransportFactory } from '../src/services/mailer.ts';

/**
 * A small SMTP server on this machine that keeps what it receives (no e-mail leaves the tests), with
 * failures that can be planned per message (fault injection of AP2_CORREO_CUENTAS):
 *   ok          250 after the data
 *   transient   451 after the data (try again later)
 *   definitive  554 after the data (refused)
 *   drop        the connection closes after the data, with no reply (the result is unknown)
 *   refuse      the connection closes right after it opens (nothing was handed over)
 */

export interface Received {
  auth: string | null;
  from: string;
  to: string[];
  data: string;
}

export type SinkBehaviour = 'ok' | 'transient' | 'definitive' | 'drop' | 'refuse';

export interface SmtpSink {
  port: number;
  inbox: Received[];
  server: Server;
  /** What the next messages get (first in, first out); empty: ok */
  plan: SinkBehaviour[];
  /** Messages whose data arrived, whatever happened next */
  dataSeen: number;
  close: () => Promise<void>;
}

export function startSmtpSink(): Promise<SmtpSink> {
  const inbox: Received[] = [];
  const sink = { inbox, plan: [] as SinkBehaviour[], dataSeen: 0 } as Omit<SmtpSink, 'port' | 'server' | 'close'> & { plan: SinkBehaviour[]; dataSeen: number };
  const server = createServer((sock: Socket) => {
    if (sink.plan[0] === 'refuse') {
      sink.plan.shift();
      sock.destroy();
      return;
    }
    let mail: Received = { auth: null, from: '', to: [], data: '' };
    let inData = false;
    let buf = '';
    let loginStep = 0;
    const say = (s: string) => sock.write(`${s}\r\n`);
    say('220 sink.test ESMTP');
    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buf.indexOf('\r\n.\r\n');
          if (end < 0) return;
          mail.data = buf.slice(0, end);
          buf = buf.slice(end + 5);
          inData = false;
          sink.dataSeen++;
          const next = sink.plan.shift() ?? 'ok';
          if (next === 'transient') say('451 4.3.0 Try again later');
          else if (next === 'definitive') say('554 5.7.1 Message refused');
          else if (next === 'drop') {
            sock.destroy();
            return;
          } else {
            inbox.push(mail);
            say(`250 2.0.0 OK queued as sink${inbox.length}`);
          }
          mail = { auth: mail.auth, from: '', to: [], data: '' };
          continue;
        }
        const nl = buf.indexOf('\r\n');
        if (nl < 0) return;
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 2);
        const up = line.toUpperCase();
        if (loginStep === 1) {
          mail.auth = Buffer.from(line, 'base64').toString('utf8');
          loginStep = 2;
          say('334 UGFzc3dvcmQ6');
        } else if (loginStep === 2) {
          mail.auth += `:${Buffer.from(line, 'base64').toString('utf8')}`;
          loginStep = 0;
          say('235 2.7.0 Authentication successful');
        } else if (up.startsWith('EHLO') || up.startsWith('HELO')) say('250-sink.test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME');
        else if (up.startsWith('AUTH PLAIN')) {
          const parts = Buffer.from(line.slice(11).trim(), 'base64').toString('utf8').split('\u0000');
          mail.auth = `${parts[1] ?? ''}:${parts[2] ?? ''}`;
          say('235 2.7.0 Authentication successful');
        } else if (up.startsWith('AUTH LOGIN')) {
          loginStep = 1;
          say('334 VXNlcm5hbWU6');
        } else if (up.startsWith('MAIL FROM')) {
          mail.from = line.slice(10).trim();
          say('250 OK');
        } else if (up.startsWith('RCPT TO')) {
          mail.to.push(line.slice(8).trim());
          say('250 OK');
        } else if (up === 'DATA') {
          inData = true;
          say('354 End data with <CR><LF>.<CR><LF>');
        } else if (up === 'QUIT') {
          say('221 Bye');
          sock.end();
        } else if (up === 'RSET' || up === 'NOOP') say('250 OK');
        else say('502 Command not implemented');
      }
    });
    sock.on('error', () => undefined);
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(
        Object.assign(sink, {
          port: (server.address() as { port: number }).port,
          server,
          close: () => new Promise<void>((ok) => server.close(() => ok())),
        }),
      ),
    ),
  );
}

/** The transport of the app aimed at the sink (whatever host the settings name: the sink is on 127.0.0.1) */
export const sinkTransport =
  (sink: { port: number }): TransportFactory =>
  (cfg, logger) =>
    Mailer.transportOf({ ...cfg, host: '127.0.0.1', port: sink.port, security: 'none' }, logger);

/** The text of a message, its quoted-printable soft breaks joined and its UTF-8 decoded */
export function decodedMail(r: Received): string {
  const plain = r.data.replace(/=\r\n/g, '').replace(/=([0-9A-F]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16)));
  return Buffer.from(plain, 'latin1').toString('utf8');
}
