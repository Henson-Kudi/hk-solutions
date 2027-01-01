import type { SecurityPort } from '@hk/client/data-client';
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  ChoiceCards,
  CodeField,
  PhoneIcon,
  PasskeyIcon,
  Steps,
  TextField,
  TextLink,
} from '@hk/client/design-system';
import type {
  AddPasskeyRequest,
  PreparedAuthenticator,
} from '@hk/contracts/core-api';
import { useRef, useState } from 'react';
import { useIntl } from 'react-intl';
import {
  PasskeyCancelled,
  PasskeyExists,
  type PasskeyDevice,
} from '../passkey-device';
import { codeOf, detailNumber, thrownMessage } from '../sign-in/problems';
import { useStepUp } from '../step-up/use-step-up';
import { AuthenticatorKey } from './authenticator-key';
import { BackupCodes } from './backup-codes';
import { StepUpCancelled } from '../step-up/with-step-up';

export interface SecureAccountProps {
  readonly security: SecurityPort;
  /** The device's passkeys; left out where there are none. */
  readonly passkeys?: PasskeyDevice;
  /** A passkey or the authenticator is on: the account is secured. */
  readonly onDone: () => void;
  /** Makes Idempotency-Keys; a random UUID when left out. */
  readonly newKey?: () => string;
}

type Stage =
  | { readonly kind: 'choose' }
  | { readonly kind: 'passkey' }
  | { readonly kind: 'passkey_added'; readonly name: string }
  | { readonly kind: 'scan'; readonly prepared: PreparedAuthenticator }
  | { readonly kind: 'check'; readonly prepared: PreparedAuthenticator }
  | { readonly kind: 'codes'; readonly prepared: PreparedAuthenticator };

type Choice = 'passkey' | 'authenticator';

/**
 * Securing an account with a passkey or the authenticator app (ADR 0094,
 * ADR 0095): what a setup-only session sees, and onboarding's first step.
 * A step-up is asked for only when core asks for one, as for an owner
 * opening their first business.
 */
export function SecureAccount({
  security,
  passkeys,
  onDone,
  newKey,
}: SecureAccountProps) {
  const intl = useIntl();
  const t = (id: string, values?: Record<string, string | number>) =>
    intl.formatMessage({ id }, values);
  const stepUp = useStepUp({
    security,
    passkeys,
    ...(newKey === undefined ? {} : { newKey }),
  });
  const deviceHasPasskeys = passkeys?.available === true;
  const [passkeysOff, setPasskeysOff] = useState(false);
  const passkeyPossible = deviceHasPasskeys && !passkeysOff;
  const [choice, setChoice] = useState<Choice>(
    passkeyPossible ? 'passkey' : 'authenticator',
  );
  const [stage, setStage] = useState<Stage>({ kind: 'choose' });
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const [codeError, setCodeError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  /** The code was checked: only turning on is left, if a step-up was closed. */
  const checked = useRef(false);

  /** Runs one request at a time; a closed step-up leaves things as they were. */
  const act = async (work: () => Promise<void>) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (thrown) {
      if (!(thrown instanceof StepUpCancelled))
        setProblem(thrownMessage(intl, thrown));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const startAuthenticator = () =>
    act(async () => {
      try {
        const prepared = await security.setUpAuthenticator();
        checked.current = false;
        setCode('');
        setCodeError(undefined);
        setStage({ kind: 'scan', prepared });
      } catch (thrown) {
        // Turned on already, in another tab: the account is secured.
        if (codeOf(thrown) === 'IDENTITY_AUTHENTICATOR_EXISTS') onDone();
        else throw thrown;
      }
    });

  const addPasskey = () =>
    act(async () => {
      if (passkeys === undefined) return;
      let ceremony;
      try {
        ceremony = await security.passkeyRegistrationOptions();
      } catch (thrown) {
        if (codeOf(thrown) === 'IDENTITY_PASSKEYS_OFF') {
          setPasskeysOff(true);
          setChoice('authenticator');
          setStage({ kind: 'choose' });
        }
        throw thrown;
      }
      let response: Record<string, unknown>;
      try {
        response = await passkeys.register(ceremony.options);
      } catch (thrown) {
        if (thrown instanceof PasskeyCancelled) {
          setProblem(t('auth.secure.passkeyClosed'));
          return;
        }
        if (thrown instanceof PasskeyExists) {
          setProblem(t('auth.secure.passkeyExists'));
          return;
        }
        throw thrown;
      }
      const trimmed = name.trim();
      const body: AddPasskeyRequest = {
        challengeId: ceremony.challengeId,
        response: response as AddPasskeyRequest['response'],
        ...(trimmed === '' ? {} : { name: trimmed }),
      };
      const added = await stepUp.run(
        {
          action: 'core.passkeys.add',
          request: { params: {}, query: {}, body },
        },
        (auth) => security.addPasskey(body, auth),
      );
      setStage({ kind: 'passkey_added', name: added.name });
    });

  const checkCode = (prepared: PreparedAuthenticator, typed: string) =>
    act(async () => {
      if (!checked.current) await check(typed);
      if (!checked.current) return;
      await stepUp.run(
        {
          action: 'core.authenticator.turn_on',
          request: { params: {}, query: {} },
        },
        (auth) => security.turnOnAuthenticator(auth),
      );
      setSaved(false);
      setStage({ kind: 'codes', prepared });
    });

  /** Checks a code from the app; says what is wrong when it is not right. */
  const check = async (typed: string) => {
    if (!/^[0-9]{6}$/.test(typed)) {
      setCodeError(t('auth.secure.codeRequired'));
      return;
    }
    setCodeError(undefined);
    try {
      await security.checkAuthenticator({ code: typed });
    } catch (thrown) {
      const refusal = codeOf(thrown);
      if (refusal === 'IDENTITY_AUTHENTICATOR_CODE_INVALID') {
        const left = detailNumber(thrown, 'checksLeft');
        setCodeError(
          left === undefined
            ? t('auth.secure.codeWrong')
            : t('auth.secure.codeWrongLeft', { left }),
        );
        setCode('');
        return;
      }
      if (refusal === 'IDENTITY_AUTHENTICATOR_NOT_PREPARED') {
        // Too long, or too many wrong codes: a new secret to scan.
        setStage({ kind: 'choose' });
        setProblem(t('auth.secure.setupExpired'));
        return;
      }
      throw thrown;
    }
    checked.current = true;
  };

  const problemBanner = problem !== undefined && (
    <Banner tone="danger" title={problem} announce />
  );

  const appSteps = (current: number) => (
    <Steps
      label={t('auth.secure.appSteps')}
      steps={[
        t('auth.secure.step.scan'),
        t('auth.secure.step.check'),
        t('auth.secure.step.save'),
      ]}
      current={current}
    />
  );

  let body;
  switch (stage.kind) {
    case 'choose':
      body = (
        <>
          <ChoiceCards
            label={t('auth.secure.choose')}
            selectedId={choice}
            onSelect={(id) => setChoice(id as Choice)}
            options={[
              {
                id: 'passkey',
                icon: <PasskeyIcon />,
                title: t('auth.secure.passkey'),
                badge: passkeyPossible ? (
                  <Badge tone="positive">{t('auth.secure.recommended')}</Badge>
                ) : undefined,
                description: t(
                  passkeysOff
                    ? 'auth.secure.passkeyOff'
                    : deviceHasPasskeys
                      ? 'auth.secure.passkeyText'
                      : 'auth.secure.passkeyUnavailable',
                ),
                isDisabled: !passkeyPossible,
              },
              {
                id: 'authenticator',
                icon: <PhoneIcon />,
                title: t('auth.secure.app'),
                description: t('auth.secure.appText'),
              },
            ]}
          />
          {problemBanner}
          <Button
            variant="primary"
            size="lg"
            block
            isPending={busy}
            onPress={() =>
              choice === 'passkey'
                ? setStage({ kind: 'passkey' })
                : void startAuthenticator()
            }
          >
            {t('auth.secure.continue')}
          </Button>
        </>
      );
      break;

    case 'passkey':
      body = (
        <>
          <p className="m-0 text-body text-ink-muted">
            {t('auth.secure.passkeyHow')}
          </p>
          <TextField
            label={t('auth.secure.passkeyName')}
            description={t('auth.secure.passkeyNameHint')}
            value={name}
            onChange={setName}
            maxLength={200}
            autoComplete="off"
          />
          {problemBanner}
          <Button
            variant="primary"
            size="lg"
            block
            isPending={busy}
            onPress={() => void addPasskey()}
          >
            <PasskeyIcon />
            {t('auth.secure.passkeyAdd')}
          </Button>
          <p className="m-0 text-body">
            <TextLink
              onPress={() => {
                setProblem(undefined);
                setStage({ kind: 'choose' });
              }}
            >
              {t('auth.secure.back')}
            </TextLink>
          </p>
        </>
      );
      break;

    case 'passkey_added':
      body = (
        <>
          <Banner
            tone="positive"
            title={t('auth.secure.passkeyAdded', { name: stage.name })}
            announce
          >
            {t('auth.secure.passkeyAddedText')}
          </Banner>
          <Button variant="primary" size="lg" block onPress={onDone}>
            {t('auth.secure.continue')}
          </Button>
        </>
      );
      break;

    case 'scan':
      body = (
        <>
          {appSteps(0)}
          <p className="m-0 text-body text-ink-muted">
            {t('auth.secure.scanText')}
          </p>
          <AuthenticatorKey
            uri={stage.prepared.uri}
            secret={stage.prepared.secret}
          />
          {problemBanner}
          <Button
            variant="primary"
            size="lg"
            block
            onPress={() =>
              setStage({ kind: 'check', prepared: stage.prepared })
            }
          >
            {t('auth.secure.scanned')}
          </Button>
        </>
      );
      break;

    case 'check':
      body = (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void checkCode(stage.prepared, code);
          }}
        >
          {appSteps(1)}
          <CodeField
            label={t('auth.secure.appCode')}
            value={code}
            onChange={(next) => {
              setCode(next);
              if (codeError !== undefined) setCodeError(undefined);
            }}
            onComplete={(full) => void checkCode(stage.prepared, full)}
            error={codeError}
            autoFocus
          />
          {problemBanner}
          <Button
            type="submit"
            variant="primary"
            size="lg"
            block
            isPending={busy}
          >
            {t('auth.secure.turnOn')}
          </Button>
          <p className="m-0 text-body">
            <TextLink
              onPress={() =>
                setStage({ kind: 'scan', prepared: stage.prepared })
              }
            >
              {t('auth.secure.showQrAgain')}
            </TextLink>
          </p>
        </form>
      );
      break;

    case 'codes':
      body = (
        <>
          {appSteps(2)}
          <Banner tone="positive" title={t('auth.secure.appOn')} announce>
            {t('auth.secure.codesText')}
          </Banner>
          <BackupCodes codes={stage.prepared.backupCodes} />
          <Checkbox isSelected={saved} onChange={setSaved}>
            {t('auth.secure.saved')}
          </Checkbox>
          <Button
            variant="primary"
            size="lg"
            block
            isDisabled={!saved}
            onPress={onDone}
          >
            {t('auth.secure.continue')}
          </Button>
        </>
      );
      break;
  }

  return (
    <div className="flex flex-col gap-5">
      {body}
      {stepUp.dialog}
    </div>
  );
}
