import { createServer, type Server, type Socket } from 'node:net';
import { messageSenderConformance } from '@hk/core/comms/application';
import type { EmailMessage } from '@hk/core/comms/domain';
import {
  acquireMailpit,
  mailpitAvailable,
  type StartedMailpit,
} from '@hk/platform/testing';
import { isDomainError } from '@hk/platform/universal';
import { createSmtpEmailSender } from './smtp-email-sender';

/**
 * The SMTP sender against a small SMTP server written here, which answers
 * as the test tells it to: accept, refuse for good, "try later", or never
 * answer. Then against Mailpit itself, when one is configured or may be
 * started (@hk/platform/testing). Every address here is invented.
 */

type Mode = 'accept' | 'rejected' | 'unavailable' | 'timeout';

interface TestSmtpServer {
  port: number;
  /** How the server answers the next message; then it accepts again. */
  next(mode: Mode): void;
  /** Messages the server took, in full, as received. */
  received: string[];
  /** Every line the server was sent: commands and message. */
  transcript: string[];
  close(): Promise<void>;
}

const startSmtpServer = async (
  options: { rejectRecipient?: boolean } = {},
): Promise<TestSmtpServer> => {
  let mode: Mode = 'accept';
  const received: string[] = [];
  const transcript: string[] = [];
  const sockets = new Set<Socket>();

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => undefined);
    let buffer = '';
    let inData = false;
    let data = '';
    const reply = (line: string) => socket.write(`${line}\r\n`);
    reply('220 test ESMTP');

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let end: number;
      while ((end = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        transcript.push(line);
        if (inData) {
          if (line === '.') {
            inData = false;
            const now = mode;
            mode = 'accept';
            if (now === 'timeout') continue;
            if (now === 'rejected') reply('550 5.7.1 refused');
            else if (now === 'unavailable') reply('451 4.3.0 try later');
            else {
              received.push(data);
              reply(`250 2.0.0 queued as ${received.length}`);
            }
            data = '';
          } else {
            data += `${line}\n`;
          }
          continue;
        }
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') {
          reply('250-test');
          reply('250 8BITMIME');
        } else if (verb === 'MAIL') {
          reply('250 2.1.0 ok');
        } else if (verb === 'RCPT') {
          reply(
            options.rejectRecipient ? '550 5.1.1 no such user' : '250 2.1.5 ok',
          );
        } else if (verb === 'DATA') {
          inData = true;
          reply('354 go ahead');
        } else if (verb === 'QUIT') {
          reply('221 bye');
          socket.end();
        } else if (verb === 'RSET' || verb === 'NOOP') {
          reply('250 ok');
        } else {
          reply('502 not here');
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('the test SMTP server has no port');
  }
  return {
    port: address.port,
    next: (value) => {
      mode = value;
    },
    received,
    transcript,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
};

let counter = 0;
const message = (overrides: Partial<EmailMessage> = {}): EmailMessage => {
  counter += 1;
  return {
    channel: 'email',
    to: 'ada@example.com',
    subject: `Your code ${counter}`,
    text: `Your code is 4821${String(counter).padStart(2, '0')}.`,
    ...overrides,
  };
};

const failureOf = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch (error) {
    if (isDomainError(error)) return error;
    throw error;
  }
  throw new Error('nothing was thrown');
};

describe('the SMTP email sender', () => {
  let server: TestSmtpServer;

  beforeAll(async () => {
    server = await startSmtpServer();
  });

  afterAll(async () => {
    await server.close();
  });

  const sender = () =>
    createSmtpEmailSender({
      url: `smtp://127.0.0.1:${server.port}`,
      from: 'HK <no-reply@example.com>',
      requireTls: false,
      timeoutMs: 500,
    });

  describe('passes the conformance suite of every sender', () => {
    const subject = {
      get sender() {
        return sender();
      },
      validMessage: () => message(),
      messageToBadAddress: () => message({ to: 'not an address' }),
      messageWithBadContent: () => message({ subject: 'two\nlines' }),
      induce: (failure: 'rejected' | 'unavailable' | 'timeout') =>
        server.next(failure),
      providerReceived: () => server.received.length,
      secrets: () => ['ada@example.com', 'not an address', 'Your code'],
    };

    for (const testCase of messageSenderConformance) {
      it(testCase.name, () => testCase.run(subject));
    }
  });

  it('sends what the message says, from the address it was given', async () => {
    const sent = message({ html: '<p>Your code</p>' });

    await sender().send(sent);

    const raw = server.received.at(-1) ?? '';
    expect(raw).toContain('From: HK <no-reply@example.com>');
    expect(raw).toContain('To: ada@example.com');
    expect(raw).toContain(`Subject: ${sent.subject}`);
    expect(raw).toContain('text/html');
    expect(server.transcript).toContain('MAIL FROM:<no-reply@example.com>');
  });

  it('reports a recipient the server refuses as final', async () => {
    const refusing = await startSmtpServer({ rejectRecipient: true });
    try {
      const refused = await failureOf(() =>
        createSmtpEmailSender({
          url: `smtp://127.0.0.1:${refusing.port}`,
          from: 'no-reply@example.com',
          requireTls: false,
        }).send(message()),
      );

      expect(refused.code).toBe('COMMS_PROVIDER_REJECTED');
      expect(refused.details).toMatchObject({ reason: 'smtp_550' });
      expect(refusing.received).toHaveLength(0);
    } finally {
      await refusing.close();
    }
  });

  it('reports a server nobody answers at as worth retrying later', async () => {
    const closed = await startSmtpServer();
    const port = closed.port;
    await closed.close();

    const failed = await failureOf(() =>
      createSmtpEmailSender({
        url: `smtp://127.0.0.1:${port}`,
        from: 'no-reply@example.com',
        requireTls: false,
        timeoutMs: 500,
      }).send(message()),
    );

    expect(failed.code).toBe('COMMS_PROVIDER_UNAVAILABLE');
    expect(failed.details).toMatchObject({ retry: 'later' });
  });

  it('refuses to send unencrypted unless told it may', async () => {
    // The test server offers no STARTTLS.
    const before = server.received.length;

    const failed = await failureOf(() =>
      createSmtpEmailSender({
        url: `smtp://127.0.0.1:${server.port}`,
        from: 'no-reply@example.com',
        timeoutMs: 500,
      }).send(message()),
    );

    expect(failed.code).toBe('COMMS_PROVIDER_REJECTED');
    expect(failed.details).toMatchObject({
      reason: 'smtp_tls',
      retry: 'never',
    });
    expect(server.received.length).toBe(before);
  });

  it('takes nothing but an smtp:// or smtps:// URL', () => {
    expect(() =>
      createSmtpEmailSender({
        url: 'https://mail.example.com',
        from: 'no-reply@example.com',
      }),
    ).toThrow('smtp://');
  });
});

/** Mailpit, the local mail catcher of the Compose stack (ADR 0083). */
const describeWithMailpit = mailpitAvailable() ? describe : describe.skip;

describe('test setup', () => {
  it('has a Mailpit to test against when running in CI', () => {
    if (process.env['CI']) {
      expect(mailpitAvailable()).toBe(true);
    }
  });
});

describeWithMailpit('the SMTP email sender, to Mailpit', () => {
  let mailpit: StartedMailpit;

  beforeAll(async () => {
    mailpit = (await acquireMailpit()) as StartedMailpit;
  }, 120_000);

  afterAll(async () => {
    await mailpit?.stop();
  });

  it('delivers a message Mailpit can show', async () => {
    const to = `spec-${Date.now()}@example.com`;
    const sender = createSmtpEmailSender({
      url: mailpit.smtpUrl,
      from: 'HK <no-reply@example.com>',
      requireTls: false,
    });

    const receipt = await sender.send(
      message({ to, subject: 'From the SMTP spec' }),
    );

    expect(receipt.channel).toBe('email');
    const search = await fetch(
      `${mailpit.apiUrl}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`,
    );
    expect(search.status).toBe(200);
    const found = (await search.json()) as {
      messages: { Subject: string; From: { Address: string } }[];
    };
    expect(found.messages).toEqual([
      expect.objectContaining({
        Subject: 'From the SMTP spec',
        From: expect.objectContaining({ Address: 'no-reply@example.com' }),
      }),
    ]);
  });
});
