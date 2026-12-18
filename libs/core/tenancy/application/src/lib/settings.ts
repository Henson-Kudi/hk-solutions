import {
  TENANCY_ERRORS,
  applySettingPatch,
  changedSettingFields,
  isSettingKey,
  mayWorkInBranch,
  parseSettingPatch,
  resolveSetting,
  type Business,
  type ResolvedSetting,
  type SettingDefinition,
} from '@hk/core/tenancy/domain';
import { DomainError } from '@hk/platform/universal';
import { denied, enterBusiness, failure, type Actor } from './entry';
import type {
  BranchRepository,
  BusinessRepository,
  BusinessScope,
  SettingsRepository,
  TenancyAudit,
  TenancyUnitOfWork,
} from './ports';

/**
 * Settings: reading one as it applies in a branch, and changing what the
 * business or a branch has chosen.
 *
 * Reading runs offline: a till taking a pre-order with no connection needs
 * to know the rules it works under, and has the business's settings from
 * its last sync. Changing a setting needs the server.
 */
export const SETTING_USE_CASES = {
  readSetting: { name: 'core.tenancy.read_setting', offline: true },
  changeBusinessSetting: {
    name: 'core.tenancy.change_business_setting',
    offline: false,
  },
  changeBranchSetting: {
    name: 'core.tenancy.change_branch_setting',
    offline: false,
  },
} as const;

/**
 * A setting's definition, or how to make it from the business: for a
 * setting that depends on the country, such as the business's details,
 * whose address follows the country's format (ADR 0115). The function is
 * called inside the business's unit of work, once the person is let in.
 */
export type DefinitionSource<Values extends object> =
  | SettingDefinition<Values>
  | ((business: Business) => SettingDefinition<Values>);

export interface SettingsOptions {
  businesses: BusinessRepository;
  branches: BranchRepository;
  settings: SettingsRepository;
  unitOfWork: TenancyUnitOfWork;
  /** Optional: where changes are recorded. */
  audit?: TenancyAudit;
}

export interface SettingsService {
  /**
   * A setting as it applies: for the whole business, or in one branch when
   * `branchId` is given. Every field is present, with where its value came
   * from.
   */
  readSetting<Values extends object>(input: {
    scope: BusinessScope;
    actor: Actor;
    definition: DefinitionSource<Values>;
    branchId?: string | null;
  }): Promise<ResolvedSetting<Values>>;
  /**
   * Changes what the business has chosen. A field given a value is set; a
   * field given null goes back to its default. Returns the setting as it
   * now applies to the business.
   */
  changeBusinessSetting<Values extends object>(input: {
    scope: BusinessScope;
    actor: Actor;
    definition: DefinitionSource<Values>;
    changes: unknown;
  }): Promise<ResolvedSetting<Values>>;
  /**
   * Changes what one branch has chosen for itself. A field given a value
   * overrides the business; a field given null goes back to the
   * business's choice. Returns the setting as it now applies in the branch.
   */
  changeBranchSetting<Values extends object>(input: {
    scope: BusinessScope;
    actor: Actor;
    definition: DefinitionSource<Values>;
    branchId: string;
    changes: unknown;
  }): Promise<ResolvedSetting<Values>>;
}

const branchNotFound = (): DomainError =>
  failure(
    TENANCY_ERRORS.BRANCH_NOT_FOUND,
    'The branch was not found.',
    'not-found',
  );

/** A definition with a malformed key is a mistake in the product, not in the request. */
const checked = <Values extends object>(
  source: DefinitionSource<Values>,
  business: Business,
): SettingDefinition<Values> => {
  const definition = typeof source === 'function' ? source(business) : source;
  if (!isSettingKey(definition.key)) {
    throw new DomainError(
      TENANCY_ERRORS.SETTING_INVALID,
      'A setting key is an owner, a dot and a name, in lower case.',
      { kind: 'invariant' },
    );
  }
  return definition;
};

export const createSettings = (options: SettingsOptions): SettingsService => {
  const { businesses, branches, settings, unitOfWork, audit } = options;

  /** An open branch the person may work in, or the one answer for any other. */
  const ownOpenBranch = async (actor: Actor, branchId: string) => {
    const branch = await branches.findById(branchId);
    if (
      !branch ||
      branch.status !== 'active' ||
      !mayWorkInBranch(actor.branchIds, branch.id)
    ) {
      throw branchNotFound();
    }
    return branch;
  };

  const mayChange = (
    actor: Actor,
    definition: SettingDefinition<object>,
  ): void => {
    if (!actor.isOwner && !actor.permissions.includes(definition.permission)) {
      throw denied();
    }
  };

  const readSetting: SettingsService['readSetting'] = (input) => {
    const branchId = input.branchId ?? null;
    return unitOfWork.tenant(input.scope, async () => {
      const definition = checked(
        input.definition,
        await enterBusiness(businesses, input.actor),
      );
      if (branchId !== null) await ownOpenBranch(input.actor, branchId);
      return resolveSetting(
        definition,
        await settings.read(definition.key, null),
        branchId === null
          ? null
          : await settings.read(definition.key, branchId),
      );
    });
  };

  /**
   * Changes one layer. The steps every change shares are here: the gate,
   * the permission, the lock, the checks, and the record.
   */
  const change = <Values extends object>(
    input: {
      scope: BusinessScope;
      actor: Actor;
      definition: DefinitionSource<Values>;
      changes: unknown;
    },
    branchId: string | null,
  ): Promise<ResolvedSetting<Values>> => {
    const patch = parseSettingPatch(input.changes);
    if (!patch.ok) throw patch.error;

    return unitOfWork.tenant(input.scope, async () => {
      const definition = checked(
        input.definition,
        await enterBusiness(businesses, input.actor),
      );
      mayChange(input.actor, definition as SettingDefinition<object>);
      if (branchId !== null) await ownOpenBranch(input.actor, branchId);

      // One change to a setting at a time: the layer is read, changed and
      // written back, and two doing so at once would lose one's fields.
      await settings.lock(definition.key);
      const business = await settings.read(definition.key, null);
      const branch =
        branchId === null
          ? null
          : await settings.read(definition.key, branchId);
      const stored = branchId === null ? business : branch;

      const next = applySettingPatch(
        definition,
        branchId === null ? 'business' : 'branch',
        stored,
        patch.value,
      );
      if (!next.ok) throw next.error;

      const resolved = resolveSetting(
        definition,
        branchId === null ? next.value : business,
        branchId === null ? null : next.value,
      );
      // The setting as a whole must still make sense where it applies.
      const whole = definition.validate?.(resolved.values);
      if (whole && !whole.ok) throw whole.error;

      const fields = changedSettingFields(stored, next.value);
      if (fields.length === 0) return resolved;

      // A layer with nothing left in it is removed, not kept empty.
      if (Object.keys(next.value).length === 0) {
        await settings.remove(definition.key, branchId);
      } else {
        await settings.write(definition.key, branchId, next.value);
      }
      await audit?.record(input.scope, {
        actorUserId: input.actor.userId,
        action: 'update',
        entityType: 'core.setting',
        entityId: definition.key,
        // Which fields changed and where. Not their values: a setting may
        // hold anything its product chooses to put in it.
        details: { key: definition.key, branchId, fields },
      });
      return resolved;
    });
  };

  return {
    readSetting,
    changeBusinessSetting: (input) => change(input, null),
    changeBranchSetting: (input) => change(input, input.branchId),
  };
};
