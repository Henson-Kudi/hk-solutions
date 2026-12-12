import type { Channel, OutgoingMessage } from '@hk/core/comms/domain';
import { isPermission } from '@hk/contracts/permissions';
import {
  maskIdentifier,
  parseIdentifier,
  parseRoleName,
  roleRequiresStrongFactor,
  type Identifier,
  type Role,
} from '@hk/core/identity/domain';
import type { Locale, LocalizedText } from '@hk/platform/universal';
import type { IdentityUnitOfWork, PasskeyRepository } from './ports';

/**
 * The words of a step-up (ADR 0086): the code message, and the summary of
 * each of core's actions, which the person reads before proving anything.
 *
 * As for the other code messages, these live on the server until the shared
 * i18n catalog exists (plan phase 4). Arabic falls back to English. SMS
 * wording keeps to the GSM alphabet, so it fits one SMS.
 */

type Language = 'en' | 'fr';

const languageOf = (locale: Locale): Language =>
  locale === 'fr' ? 'fr' : 'en';

const fill = (text: string, values: Record<string, string>): string =>
  text.replace(/\{(\w+)\}/g, (whole, key: string) => values[key] ?? whole);

const CODE_WORDING: Record<
  Language,
  { sms: string; emailSubject: string; emailText: string }
> = {
  en: {
    sms: '{app}: your code to confirm a change is {code}. Valid for {minutes} minutes. Do not share it.',
    emailSubject: '{app}: confirm a change',
    emailText:
      'You asked to:\n\n{summary}\n\nTo confirm it, enter the code {code}. It is valid for {minutes} minutes. Do not share it with anyone.\n\nIf you did not ask for this, someone may be using your account: sign out everywhere and change your password.',
  },
  fr: {
    sms: '{app} : votre code pour confirmer une modification est {code}. Valable {minutes} minutes. Ne le partagez pas.',
    emailSubject: '{app} : confirmez une modification',
    emailText:
      "Vous avez demandé à :\n\n{summary}\n\nPour confirmer, saisissez le code {code}. Il est valable {minutes} minutes. Ne le partagez avec personne.\n\nSi vous n'avez rien demandé, quelqu'un utilise peut-être votre compte : déconnectez-vous partout et changez votre mot de passe.",
  },
};

export interface StepUpCodeMessageInput {
  channel: Channel;
  identifier: Identifier;
  code: string;
  /** What is being confirmed, as the person was shown it. */
  summary: string;
  locale: Locale;
  appName: string;
  minutes: number;
}

/**
 * The message carrying a step-up code on one channel, or null when the
 * channel cannot carry it. Not WhatsApp: it needs a template of its own,
 * registered with the provider.
 */
export const stepUpCodeMessage = (
  input: StepUpCodeMessageInput,
): OutgoingMessage | null => {
  const wording = CODE_WORDING[languageOf(input.locale)];
  const values = {
    code: input.code,
    app: input.appName,
    minutes: String(input.minutes),
    summary: input.summary,
  };
  const { kind, value } = input.identifier;
  if (input.channel === 'email' && kind === 'email') {
    return {
      channel: 'email',
      to: value,
      subject: fill(wording.emailSubject, values),
      text: fill(wording.emailText, values),
      sensitive: true,
    };
  }
  if (input.channel === 'sms' && kind === 'phone') {
    return {
      channel: 'sms',
      to: value,
      text: fill(wording.sms, values),
      sensitive: true,
    };
  }
  return null;
};

/** The request of an action, as the client said it will send it. */
export interface StepUpRequest {
  params: Readonly<Record<string, string>>;
  query: Readonly<Record<string, unknown>>;
  body: unknown;
}

/** Writes what an action will do, from its request, in the person's language. */
export type StepUpSummarizer = (input: {
  userId: string;
  /** The business the action is in, or null for one on the account. */
  businessId: string | null;
  request: StepUpRequest;
  locale: Locale;
}) => Promise<string>;

const nameIn = (body: unknown): string | null => {
  if (typeof body !== 'object' || body === null) return null;
  const name = (body as Record<string, unknown>)['name'];
  return typeof name === 'string' && name.trim() !== ''
    ? name.trim().slice(0, 60)
    : null;
};

/** A role, and the name of the business it is in. */
export interface RoleInBusiness {
  role: Role;
  businessName: string | null;
}

/** A member, and the name of the business they are in. */
export interface MemberInBusiness {
  /** Null when the account no longer exists. */
  name: string | null;
  role: Pick<Role, 'name'> | null;
  businessName: string | null;
}

/** A period of the books of a business, for the summary of reopening it. */
export interface PeriodInBusiness {
  businessName: string | null;
  /** "March 2026". Null when the business has no such period. */
  month: { en: string; fr: string } | null;
}

/** The subscription of a business, for the summary of cancelling it. */
export interface SubscriptionInBusiness {
  businessName: string | null;
  /** The day its period or its trial ends, in words. Null when it has ended. */
  runsUntil: { en: string; fr: string } | null;
}

/** What a change to a business's legal details will do, from tenancy. */
export interface LegalChangeInBusiness {
  businessName: string;
  /** The new one, null when taken away; absent when it stays. */
  legalName?: string | null;
  legalForm?: LocalizedText;
  /** The names of the registration details that change, never the values. */
  registration: readonly LocalizedText[];
}

const legalChangeSummary = (
  change: LegalChangeInBusiness | null,
  fr: boolean,
): string => {
  if (!change) {
    return fr
      ? 'Modifier les informations légales de cette entreprise'
      : 'Change the legal details of this business';
  }
  const language = fr ? 'fr' : 'en';
  const changes: string[] = [];
  if (change.legalName === null) {
    changes.push(fr ? 'retirer la raison sociale' : 'remove the legal name');
  } else if (change.legalName !== undefined) {
    changes.push(
      fr
        ? `raison sociale « ${change.legalName} »`
        : `legal name “${change.legalName}”`,
    );
  }
  if (change.legalForm) {
    changes.push(
      fr
        ? `forme juridique « ${change.legalForm.fr} »`
        : `legal form “${change.legalForm.en}”`,
    );
  }
  if (change.registration.length > 0) {
    const names = change.registration.map((label) => label[language]);
    changes.push(
      `${fr ? 'nouvelles valeurs pour' : 'new values for'} ${names.join(', ')}`,
    );
  }
  const what = fr
    ? `Modifier les informations légales de ${change.businessName}`
    : `Change the legal details of ${change.businessName}`;
  if (changes.length === 0) return what;
  return `${what}${fr ? ' :' : ':'} ${changes.join(fr ? ' ; ' : '; ')}`;
};

/**
 * What a change to a role will do, compared with the role as it is now.
 * Permissions are written as they are in the registry until the shared i18n
 * catalog has words for them (plan phase 4). Only real ones are shown: the
 * request is the client's, and any other is refused when the action runs.
 */
const roleChangeSummary = (
  { role, businessName }: RoleInBusiness,
  body: Readonly<Record<string, unknown>>,
  fr: boolean,
): string => {
  const wanted = Array.isArray(body['permissions'])
    ? [...new Set<unknown>(body['permissions'])].filter(isPermission)
    : null;
  const added = (wanted ?? []).filter((one) => !role.permissions.includes(one));
  const taken = wanted
    ? role.permissions.filter(
        (one) => !(wanted as readonly string[]).includes(one),
      )
    : [];
  const name = parseRoleName(body['name']);
  const mark = body['requiresStrongFactor'];
  const changes: string[] = [];
  if (name.ok && name.value !== role.name) {
    changes.push(
      fr ? `le renommer « ${name.value} »` : `rename it “${name.value}”`,
    );
  }
  if (added.length > 0) {
    changes.push(`${fr ? 'autoriser' : 'allow'} ${added.join(', ')}`);
  }
  if (taken.length > 0) {
    changes.push(
      `${fr ? 'ne plus autoriser' : 'no longer allow'} ${taken.join(', ')}`,
    );
  }
  if (typeof mark === 'boolean' && mark !== roleRequiresStrongFactor(role)) {
    if (fr) {
      changes.push(
        mark
          ? "exiger une clé d'accès ou l'application d'authentification"
          : "ne plus exiger de clé d'accès ni d'application d'authentification",
      );
    } else {
      changes.push(
        mark
          ? 'require a passkey or the authenticator app'
          : 'no longer require a passkey or the authenticator app',
      );
    }
  }
  const where =
    businessName === null ? '' : `${fr ? ' de' : ' in'} ${businessName}`;
  const what = fr
    ? `Modifier le rôle « ${role.name} »${where}`
    : `Change the role “${role.name}”${where}`;
  if (changes.length === 0) return what;
  return `${what}${fr ? ' :' : ':'} ${changes.join(fr ? ' ; ' : '; ')}`;
};

/**
 * The summaries of core's own step-up actions, by action. Every action
 * registered for core needs one; the assembly checks.
 */
export const coreStepUpSummaries = (options: {
  passkeys: Pick<PasskeyRepository, 'listForUser'>;
  unitOfWork: IdentityUnitOfWork;
  /** A role of a business, or null when it is not there. */
  roleIn: (input: {
    userId: string;
    businessId: string;
    roleId: string;
  }) => Promise<RoleInBusiness | null>;
  /** A member of a business, or null when they are not there. */
  memberIn: (input: {
    userId: string;
    businessId: string;
    memberId: string;
  }) => Promise<MemberInBusiness | null>;
  /** A period of a business's books, or null when nothing is known of it. */
  periodIn: (input: {
    userId: string;
    businessId: string;
    periodId: string;
  }) => Promise<PeriodInBusiness | null>;
  /** The subscription of a business, or null when nothing is known of it. */
  subscriptionIn: (input: {
    userId: string;
    businessId: string;
  }) => Promise<SubscriptionInBusiness | null>;
  /** What a change to a business's legal details will do, or null. */
  legalChangeIn: (input: {
    userId: string;
    businessId: string;
    changes: Readonly<Record<string, unknown>>;
  }) => Promise<LegalChangeInBusiness | null>;
}): Readonly<Record<string, StepUpSummarizer>> => ({
  'core.passkeys.add': async ({ request, locale }) => {
    const name = nameIn(request.body);
    if (languageOf(locale) === 'fr') {
      return name
        ? `Ajouter la clé d'accès « ${name} » à votre compte`
        : "Ajouter une nouvelle clé d'accès à votre compte";
    }
    return name
      ? `Add the passkey “${name}” to your account`
      : 'Add a new passkey to your account';
  },
  'core.passkeys.remove': async ({ userId, request, locale }) => {
    const own = await options.unitOfWork.run(() =>
      options.passkeys.listForUser(userId),
    );
    // Only the person's own: another's name is never shown.
    const name =
      own.find((passkey) => passkey.id === request.params['passkeyId'])?.name ??
      null;
    if (languageOf(locale) === 'fr') {
      return name
        ? `Retirer la clé d'accès « ${name} » de votre compte`
        : "Retirer une clé d'accès de votre compte";
    }
    return name
      ? `Remove the passkey “${name}” from your account`
      : 'Remove a passkey from your account';
  },
  'core.authenticator.turn_on': async ({ locale }) =>
    languageOf(locale) === 'fr'
      ? "Activer l'application d'authentification sur votre compte"
      : 'Turn on the authenticator app for your account',
  'core.authenticator.remove': async ({ locale }) =>
    languageOf(locale) === 'fr'
      ? "Retirer l'application d'authentification et tous les codes de secours de votre compte"
      : 'Remove the authenticator app and every backup code from your account',
  // Never the password itself: the request carries it, the summary does not.
  'core.password.change': async ({ locale }) =>
    languageOf(locale) === 'fr'
      ? 'Définir un nouveau mot de passe pour votre compte : vos autres appareils seront déconnectés'
      : 'Set a new password for your account: your other devices will be signed out',
  'core.backup_codes.replace': async ({ locale }) =>
    languageOf(locale) === 'fr'
      ? 'Remplacer vos codes de secours : les anciens ne fonctionneront plus'
      : 'Replace your backup codes: the old ones will stop working',
  'core.roles.update': async ({ userId, businessId, request, locale }) => {
    const fr = languageOf(locale) === 'fr';
    const roleId = request.params['roleId'];
    const found =
      businessId !== null && roleId !== undefined
        ? await options.roleIn({ userId, businessId, roleId })
        : null;
    // Not there: the route says so when the action runs.
    return found
      ? roleChangeSummary(
          found,
          (request.body ?? {}) as Record<string, unknown>,
          fr,
        )
      : fr
        ? 'Modifier un rôle de cette entreprise'
        : 'Change a role of this business';
  },
  'core.members.change_role': async (input) => {
    const { userId, businessId, request } = input;
    const fr = languageOf(input.locale) === 'fr';
    const memberId = request.params['memberId'];
    const roleId = (request.body as Record<string, unknown> | null)?.['roleId'];
    const [member, next] =
      businessId !== null && memberId !== undefined
        ? await Promise.all([
            options.memberIn({ userId, businessId, memberId }),
            typeof roleId === 'string'
              ? options.roleIn({ userId, businessId, roleId })
              : null,
          ])
        : [null, null];
    if (!member || !next) {
      return fr
        ? 'Changer le rôle d’un membre de cette entreprise'
        : 'Change the role of a member of this business';
    }
    const who = member.name ?? (fr ? 'un membre' : 'a member');
    const from = member.role?.name;
    const to = next.role.name;
    if (fr) {
      const where = member.businessName ? ` dans ${member.businessName}` : '';
      const before = from === undefined ? '' : ` de « ${from} »`;
      return `Changer le rôle de ${who}${where}${before} à « ${to} » : cette personne devra se reconnecter`;
    }
    const where = member.businessName ? ` in ${member.businessName}` : '';
    const before = from === undefined ? '' : ` from “${from}”`;
    return `Change the role of ${who}${where}${before} to “${to}”: they will have to sign in again`;
  },
  'core.members.remove': async ({ userId, businessId, request, locale }) => {
    const fr = languageOf(locale) === 'fr';
    const memberId = request.params['memberId'];
    const member =
      businessId !== null && memberId !== undefined
        ? await options.memberIn({ userId, businessId, memberId })
        : null;
    const who = member?.name ?? (fr ? 'un membre' : 'a member');
    const where =
      member?.businessName ?? (fr ? 'cette entreprise' : 'this business');
    const role = member?.role ? ` (${member.role.name})` : '';
    return fr
      ? `Retirer ${who}${role} de ${where} : cette personne n’y aura plus accès`
      : `Remove ${who}${role} from ${where}: they will no longer have access to it`;
  },
  // Which registration numbers, never the numbers: this may go in an email.
  'core.business.change_legal_details': async (input) =>
    legalChangeSummary(
      input.businessId === null
        ? null
        : await options.legalChangeIn({
            userId: input.userId,
            businessId: input.businessId,
            changes: (input.request.body ?? {}) as Record<string, unknown>,
          }),
      languageOf(input.locale) === 'fr',
    ),
  'core.periods.reopen': async (input) => {
    const { userId, businessId } = input;
    const fr = languageOf(input.locale) === 'fr';
    const { periodId } = input.request.params as { periodId?: string };
    const found =
      businessId === null || periodId === undefined
        ? null
        : await options.periodIn({ userId, businessId, periodId });
    const { to } = (input.request.body ?? {}) as { to?: string };
    const everyone = to === 'OPEN';
    if (fr) {
      const month = found?.month?.fr ?? 'une période clôturée';
      const whose = found?.businessName ?? 'cette entreprise';
      return `Rouvrir ${month} dans les livres de ${whose} ${
        everyone ? 'à toutes les écritures' : 'aux seuls comptables'
      } : des chiffres déjà communiqués peuvent changer`;
    }
    const month = found?.month?.en ?? 'a closed period';
    const whose = found?.businessName ?? 'this business';
    return `Reopen ${month} in the books of ${whose} ${
      everyone ? 'to every posting' : 'to accountants only'
    }: figures already reported can change`;
  },
  'core.billing.cancel_subscription': async (input) => {
    const { userId, businessId } = input;
    const fr = languageOf(input.locale) === 'fr';
    const held =
      businessId === null
        ? null
        : await options.subscriptionIn({ userId, businessId });
    const until = held?.runsUntil;
    if (fr) {
      const whose = held?.businessName ?? 'cette entreprise';
      return until
        ? `Résilier l’abonnement de ${whose} : il reste tel quel jusqu’au ${until.fr}, sans remboursement, et ne sera pas renouvelé`
        : `Résilier l’abonnement de ${whose} : il ne sera pas renouvelé`;
    }
    const whose = held?.businessName ?? 'this business';
    return until
      ? `Cancel the subscription of ${whose}: it stays as it is until ${until.en}, with no refund, and will not be renewed`
      : `Cancel the subscription of ${whose}: it will not be renewed`;
  },
  // The new one masked: the person recognises it; the request carries it.
  'core.identifier.change': async ({ request, locale }) => {
    const body = request.body as Record<string, unknown> | null;
    const parsed = parseIdentifier(body?.['identifier']);
    const fr = languageOf(locale) === 'fr';
    if (!parsed.ok) {
      return fr
        ? 'Changer le numéro de téléphone ou l’adresse e-mail de votre compte'
        : 'Change the phone number or email of your account';
    }
    const shown = maskIdentifier(parsed.value);
    if (parsed.value.kind === 'phone') {
      return fr
        ? `Utiliser le numéro ${shown} pour votre compte : votre numéro actuel et votre e-mail sont prévenus et peuvent annuler pendant sept jours`
        : `Use the phone number ${shown} for your account: your current phone number and email are told, and can cancel this for seven days`;
    }
    return fr
      ? `Utiliser l’adresse e-mail ${shown} pour votre compte : votre adresse actuelle et votre numéro sont prévenus et peuvent annuler pendant sept jours`
      : `Use the email ${shown} for your account: your current email and phone number are told, and can cancel this for seven days`;
  },
});
