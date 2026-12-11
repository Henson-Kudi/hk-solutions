import {
  createFakeEmailSender,
  createFakeSmsSender,
  createMessenger,
} from '@hk/core/comms/application';
import { smsLength } from '@hk/core/comms/domain';
import type { Identifier } from '@hk/core/identity/domain';
import { FixedClock } from '@hk/platform/universal';
import type { RecoveryNotice } from './ports';
import {
  SECURITY_ALERT_MESSAGE,
  createLogSecurityAlerts,
  createMessengerRecoveryNotices,
  recoveryMessage,
  type RecoveryNoticeKind,
  type UndeliveredRecoveryNotice,
} from './recovery-messages';

// Every phone number, email, id and token in this file is invented.

const PHONE: Identifier = { kind: 'phone', value: '+237600000901' };
const EMAIL: Identifier = {
  kind: 'email',
  value: 'notice-person@example.test',
};
const READY = '2026-12-14T10:00:00.000Z';
const LINK = 'https://app.example.test/recovery#hkc_made-up-token';
const KINDS: RecoveryNoticeKind[] = ['started', 'cancelled', 'completed'];

const notice: RecoveryNotice = {
  recoveryId: '018f0000-0000-7000-8000-00000000c0c1',
  userId: '018f0000-0000-7000-8000-00000000c0c2',
  identifiers: [PHONE, EMAIL],
  locale: 'en',
  readyAt: READY,
};

describe('the wording of recovery notices (ADR 0090)', () => {
  it.each(['en', 'fr'] as const)(
    'keeps every SMS in %s to the GSM alphabet, so that no character halves what fits',
    (locale) => {
      for (const kind of KINDS) {
        const message = recoveryMessage({
          kind,
          identifier: PHONE,
          locale,
          appName: 'HK',
          readyAt: READY,
          link: LINK,
          removedPasskeys: ['Work phone'],
        });
        expect(message.channel).toBe('sms');
        if (message.channel !== 'sms') return;
        expect([kind, smsLength(message.text).encoding]).toEqual([
          kind,
          'gsm7',
        ]);
      }
    },
  );

  it('gives a start its cancel link and the time it can be completed, on both channels', () => {
    for (const identifier of [PHONE, EMAIL]) {
      const message = recoveryMessage({
        kind: 'started',
        identifier,
        locale: 'en',
        appName: 'HK',
        readyAt: READY,
        link: LINK,
      });
      const text = message.channel === 'whatsapp' ? '' : message.text;
      expect(text).toContain(LINK);
      expect(text).toContain('2026-12-14 10:00 UTC');
      expect(message.sensitive).toBe(true);
      expect(message.to).toBe(identifier.value);
    }
  });

  it('names each passkey a completion removed, made safe to put in a message', () => {
    const message = recoveryMessage({
      kind: 'completed',
      identifier: EMAIL,
      locale: 'fr',
      appName: 'HK',
      readyAt: READY,
      removedPasskeys: ['Work\nphone', 'L'.repeat(60)],
    });
    if (message.channel !== 'email') throw new Error('not an email');
    expect(message.subject).toBe('HK : votre compte a été récupéré');
    expect(message.text).toContain(
      `ces clés d'accès : Work phone, ${'L'.repeat(40)}.`,
    );
  });

  it('says what a completion removed when there was no passkey', () => {
    const message = recoveryMessage({
      kind: 'completed',
      identifier: PHONE,
      locale: 'en',
      appName: 'HK',
      readyAt: READY,
      removedPasskeys: [],
    });
    if (message.channel !== 'sms') throw new Error('not an SMS');
    expect(message.text).toContain(
      'Removed: the authenticator app and the backup codes.',
    );
  });

  it('falls back to English for a language not written yet', () => {
    const message = recoveryMessage({
      kind: 'cancelled',
      identifier: EMAIL,
      locale: 'ar',
      appName: 'HK',
      readyAt: READY,
    });
    if (message.channel !== 'email') throw new Error('not an email');
    expect(message.subject).toBe(
      'HK: the recovery of your account was cancelled',
    );
  });
});

describe('sending recovery notices', () => {
  const setUp = () => {
    const clock = new FixedClock(READY);
    const sms = createFakeSmsSender(clock);
    const email = createFakeEmailSender(clock);
    const undelivered: UndeliveredRecoveryNotice[] = [];
    const notices = createMessengerRecoveryNotices({
      messenger: createMessenger({ sms, email }),
      appName: 'HK',
      cancelLink: (token) => `https://app.example.test/recovery#${token}`,
      onUndelivered: (item) => undelivered.push(item),
    });
    return { sms, email, undelivered, notices };
  };

  it('sends a start to every phone number and email, with the link built around the token', async () => {
    const { sms, email, undelivered, notices } = setUp();
    await notices.started({ ...notice, cancelToken: 'hkc_made-up-token' });
    expect(sms.sent.map((item) => item.to)).toEqual([PHONE.value]);
    expect(email.sent.map((item) => item.to)).toEqual([EMAIL.value]);
    expect(sms.sent[0]?.text).toContain(LINK);
    expect(undelivered).toEqual([]);
  });

  it('reports a message that did not go, names no phone number, and still sends the rest', async () => {
    const { sms, email, undelivered, notices } = setUp();
    sms.failNext('rejected');
    await expect(
      notices.completed({ ...notice, removedPasskeys: ['Work phone'] }),
    ).resolves.toBeUndefined();
    expect(email.sent).toHaveLength(1);
    expect(undelivered).toEqual([
      {
        notice: 'completed',
        recoveryId: notice.recoveryId,
        userId: notice.userId,
        identifierKind: 'phone',
        reason: expect.any(String),
      },
    ]);
    expect(JSON.stringify(undelivered)).not.toContain(PHONE.value);
  });

  it('reports a phone number when no SMS sender is set up, and does not throw', async () => {
    const undelivered: UndeliveredRecoveryNotice[] = [];
    const notices = createMessengerRecoveryNotices({
      messenger: createMessenger({ email: createFakeEmailSender() }),
      appName: 'HK',
      cancelLink: (token) => token,
      onUndelivered: (item) => undelivered.push(item),
    });
    await notices.cancelled(notice);
    expect(undelivered.map((item) => item.identifierKind)).toEqual(['phone']);
  });
});

describe('security alerts as log lines', () => {
  it('writes one warn line, with a fixed message and the alert field an alarm matches', () => {
    const lines: Array<[string, Record<string, unknown>]> = [];
    const alerts = createLogSecurityAlerts((message, fields) =>
      lines.push([message, fields]),
    );
    alerts.raise({
      event: 'recovery_started',
      userId: notice.userId,
      recoveryId: notice.recoveryId,
      repeat: true,
    });
    expect(lines).toEqual([
      [
        SECURITY_ALERT_MESSAGE,
        {
          alert: 'security',
          event: 'recovery_started',
          userId: notice.userId,
          recoveryId: notice.recoveryId,
          repeat: true,
        },
      ],
    ]);
  });
});
