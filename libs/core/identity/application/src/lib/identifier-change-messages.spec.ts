import {
  createFakeEmailSender,
  createFakeSmsSender,
  createMessenger,
} from '@hk/core/comms/application';
import { smsLength } from '@hk/core/comms/domain';
import type { Identifier } from '@hk/core/identity/domain';
import { FixedClock } from '@hk/platform/universal';
import {
  createMessengerIdentifierChangeNotices,
  identifierChangeMessage,
  type IdentifierChangeNoticeKind,
  type UndeliveredIdentifierChangeNotice,
} from './identifier-change-messages';
import type { IdentifierChangeNotice } from './ports';

// Every phone number, email, id and token in this file is invented.

const PHONE: Identifier = { kind: 'phone', value: '+237600000911' };
const NEW_PHONE: Identifier = { kind: 'phone', value: '+237600000912' };
const EMAIL: Identifier = {
  kind: 'email',
  value: 'change-notice@example.test',
};
const NEW_EMAIL: Identifier = {
  kind: 'email',
  value: 'new-address@example.test',
};
const SETTLES = '2026-12-19T10:00:00.000Z';
const LINK = 'https://app.example.test/identifier-change#hkx_made-up-token';
const EVENTS: IdentifierChangeNoticeKind[] = ['changed', 'added', 'cancelled'];

const notice: IdentifierChangeNotice = {
  changeId: '018f0000-0000-7000-8000-00000000c1c1',
  userId: '018f0000-0000-7000-8000-00000000c1c2',
  oldIdentifier: PHONE,
  newIdentifier: NEW_PHONE,
  to: [PHONE, EMAIL],
  locale: 'en',
  settlesAt: SETTLES,
};

const textOf = (message: ReturnType<typeof identifierChangeMessage>) =>
  message.channel === 'whatsapp' ? '' : message.text;

describe('the wording of phone number and email change notices (ADR 0092)', () => {
  it.each(['en', 'fr'] as const)(
    'keeps every SMS in %s to the GSM alphabet, the masked number included',
    (locale) => {
      for (const event of EVENTS) {
        for (const newIdentifier of [NEW_PHONE, NEW_EMAIL]) {
          const message = identifierChangeMessage({
            event,
            to: PHONE,
            newIdentifier,
            locale,
            appName: 'HK',
            settlesAt: SETTLES,
            link: LINK,
          });
          expect(message.channel).toBe('sms');
          expect([
            event,
            newIdentifier.kind,
            smsLength(textOf(message)).encoding,
          ]).toEqual([event, newIdentifier.kind, 'gsm7']);
        }
      }
    },
  );

  it('carries the cancel link and its end, and shows the new one masked, never whole', () => {
    for (const to of [PHONE, EMAIL]) {
      for (const newIdentifier of [NEW_PHONE, NEW_EMAIL]) {
        const message = identifierChangeMessage({
          event: 'changed',
          to,
          newIdentifier,
          locale: 'en',
          appName: 'HK',
          settlesAt: SETTLES,
          link: LINK,
        });
        const text = textOf(message);
        expect(text).toContain(LINK);
        expect(text).toContain('2026-12-19 10:00 UTC');
        expect(text).not.toContain(newIdentifier.value);
        expect(message.sensitive).toBe(true);
        expect(message.to).toBe(to.value);
      }
    }
    expect(
      textOf(
        identifierChangeMessage({
          event: 'changed',
          to: PHONE,
          newIdentifier: NEW_PHONE,
          locale: 'en',
          appName: 'HK',
          settlesAt: SETTLES,
          link: LINK,
        }),
      ),
    ).toContain('+237*****912');
  });

  it('says what happened: a change, an addition or a cancel, of a phone number or an email', () => {
    const say = (
      event: IdentifierChangeNoticeKind,
      newIdentifier: Identifier,
      locale: 'en' | 'fr' = 'en',
    ) =>
      textOf(
        identifierChangeMessage({
          event,
          to: EMAIL,
          newIdentifier,
          locale,
          appName: 'HK',
          settlesAt: SETTLES,
          link: LINK,
        }),
      );
    expect(say('changed', NEW_PHONE)).toContain(
      'The phone number of your HK account was changed',
    );
    expect(say('added', NEW_EMAIL)).toContain('was added to your HK account');
    expect(say('cancelled', NEW_EMAIL)).toContain(
      'The change of email on your HK account was cancelled',
    );
    expect(say('cancelled', NEW_EMAIL)).not.toContain(LINK);
    expect(say('changed', NEW_EMAIL, 'fr')).toContain(
      "L'adresse e-mail de votre compte HK a été remplacée",
    );
  });

  it('falls back to English for a language not written yet', () => {
    const message = identifierChangeMessage({
      event: 'added',
      to: EMAIL,
      newIdentifier: NEW_PHONE,
      locale: 'ar',
      appName: 'HK',
      settlesAt: SETTLES,
      link: LINK,
    });
    expect(message.channel === 'email' && message.subject).toBe(
      'HK: a phone number was added to your account',
    );
  });
});

describe('sending change notices', () => {
  const clock = new FixedClock('2026-12-12T10:00:00.000Z');

  it('sends a change to each phone number and email named, with the link built around its token', async () => {
    const sms = createFakeSmsSender(clock);
    const mail = createFakeEmailSender(clock);
    const notices = createMessengerIdentifierChangeNotices({
      messenger: createMessenger({ sms, email: mail }),
      appName: 'HK',
      cancelLink: (token) =>
        `https://app.example.test/identifier-change#${token}`,
      onUndelivered: () => undefined,
    });
    await notices.made({ ...notice, cancelToken: 'hkx_made-up-token' });
    expect(sms.sent.map((item) => item.to)).toEqual([PHONE.value]);
    expect(mail.sent.map((item) => item.to)).toEqual([EMAIL.value]);
    expect(sms.last()?.text).toContain(LINK);
    expect(mail.sent[0]?.subject).toBe(
      'HK: the phone number of your account was changed',
    );
  });

  it('words an addition as one, and a cancel with no link', async () => {
    const sms = createFakeSmsSender(clock);
    const notices = createMessengerIdentifierChangeNotices({
      messenger: createMessenger({ sms }),
      appName: 'HK',
      cancelLink: (token) =>
        `https://app.example.test/identifier-change#${token}`,
      onUndelivered: () => undefined,
    });
    await notices.made({
      ...notice,
      oldIdentifier: null,
      to: [PHONE],
      cancelToken: 'hkx_made-up-token',
    });
    expect(sms.last()?.text).toContain('was added to your account');
    await notices.cancelled({ ...notice, to: [PHONE] });
    expect(sms.last()?.text).toContain('was cancelled');
    expect(sms.last()?.text).not.toContain('hkx_');
  });

  it('reports a message that did not go, without the number, and still sends the others', async () => {
    const mail = createFakeEmailSender(clock);
    const undelivered: UndeliveredIdentifierChangeNotice[] = [];
    const notices = createMessengerIdentifierChangeNotices({
      // No SMS sender: the phone cannot be reached.
      messenger: createMessenger({ email: mail }),
      appName: 'HK',
      cancelLink: (token) =>
        `https://app.example.test/identifier-change#${token}`,
      onUndelivered: (item) => undelivered.push(item),
    });
    await expect(
      notices.made({ ...notice, cancelToken: 'hkx_made-up-token' }),
    ).resolves.toBeUndefined();
    expect(mail.sent).toHaveLength(1);
    expect(undelivered).toEqual([
      {
        notice: 'changed',
        changeId: notice.changeId,
        userId: notice.userId,
        identifierKind: 'phone',
        reason: expect.any(String),
      },
    ]);
    expect(JSON.stringify(undelivered)).not.toContain(PHONE.value);
  });
});
