import {
  CORE_CONTACT_ROUTES,
  accountNumberingList,
  accountNumberingView,
  contactAccountRole,
  contactOpeningBalancePosted,
  contactOpeningBalanceRequest,
  contactPage,
  contactUpdated,
  contactView,
  createContactRequest,
  duplicateList,
  findDuplicatesRequest,
  listContactsQuery,
  setAccountPrefixRequest,
  setCollectiveRequest,
  updateContactRequest,
  type AccountNumberingList,
  type AccountNumberingView,
  type ContactOpeningBalancePosted,
  type ContactOpeningBalanceRequest,
  type ContactPage,
  type ContactUpdated,
  type ContactView,
  type CreateContactRequest,
  type DuplicateList,
  type FindDuplicatesRequest,
  type ListContactsQuery,
  type SetAccountPrefixRequest,
  type SetCollectiveRequest,
  type UpdateContactRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import { nameKeyOf, type AccountRole } from '@hk/core/contacts/domain';
import {
  CurrentPrincipal,
  RequirePermission,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import {
  Idempotent,
  IdempotencyExempt,
  ZodValidationPipe,
} from '@hk/platform/nest';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  type StreamableFile,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';
import { fileResponse } from '../files/file-response';

const idParam = new ZodValidationPipe(z.uuid());
const roleParam = new ZodValidationPipe(contactAccountRole);

/** A contact as the routes give it: without the times each field changed. */
const viewOf = (contact: object): ContactView => {
  const shown: Record<string, unknown> = { ...contact };
  delete shown['fieldTimes'];
  return contactView.parse(shown);
};

/** The page after a contact, kept by its name as compared and its id. */
const cursorOf = (contact: { id: string; name: string }): string =>
  Buffer.from(
    JSON.stringify([nameKeyOf(contact.name), contact.id]),
    'utf8',
  ).toString('base64url');

const afterOf = (
  cursor: string | undefined,
): { nameKey: string; id: string } | null => {
  if (cursor === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(cursor, 'base64url').toString('utf8'),
    );
    const [nameKey, id] = z
      .tuple([z.string().max(200), z.uuid()])
      .parse(parsed);
    return { nameKey, id };
  } catch {
    // A mark this server did not give: the first page, as with none.
    return null;
  }
};

/**
 * The business's contacts (ADR 0033, ADR 0107). Every business has them:
 * no product is asked for. The contacts use cases check each permission
 * again, and keep identity documents from whoever lacks `contacts:kyc`.
 *
 * The numbering routes are declared first, so that "numbering" is never
 * read as a contact's id.
 */
@Controller()
export class ContactsController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Get(CORE_CONTACT_ROUTES.numbering)
  @RequirePermission('contacts:view')
  async numbering(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<AccountNumberingList> {
    return accountNumberingList.parse({
      numbering: await this.core.contacts.getAccountNumbering(
        await inBusiness(this.core, user),
      ),
    });
  }

  @Put(CORE_CONTACT_ROUTES.numberingRole)
  @RequirePermission('contacts:configure')
  @Idempotent({ transactions: 'own' })
  async setPrefix(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('role', roleParam) role: AccountRole,
    @Body(new ZodValidationPipe(setAccountPrefixRequest))
    body: SetAccountPrefixRequest,
  ): Promise<AccountNumberingView> {
    return accountNumberingView.parse(
      await this.core.contacts.setAccountPrefix({
        ...(await inBusiness(this.core, user)),
        role,
        prefix: body.prefix,
      }),
    );
  }

  @Post(CORE_CONTACT_ROUTES.duplicates)
  @HttpCode(200)
  @RequirePermission('contacts:view')
  @IdempotencyExempt('a question: it changes nothing')
  async duplicates(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(findDuplicatesRequest))
    body: FindDuplicatesRequest,
  ): Promise<DuplicateList> {
    return duplicateList.parse({
      duplicates: await this.core.contacts.findPossibleDuplicates({
        ...(await inBusiness(this.core, user)),
        fields: body.fields,
        ...(body.exceptId === undefined ? {} : { exceptId: body.exceptId }),
      }),
    });
  }

  @Get(CORE_CONTACT_ROUTES.contacts)
  @RequirePermission('contacts:view')
  async list(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(listContactsQuery)) query: ListContactsQuery,
  ): Promise<ContactPage> {
    // One more than asked: whether there is a next page.
    const found = await this.core.contacts.listContacts({
      ...(await inBusiness(this.core, user)),
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.role === undefined ? {} : { role: query.role }),
      ...(query.search === undefined ? {} : { search: query.search }),
      after: afterOf(query.after),
      limit: query.limit + 1,
    });
    const page = found.slice(0, query.limit);
    const last = page[page.length - 1];
    return contactPage.parse({
      contacts: page.map(viewOf),
      next: found.length > query.limit && last ? cursorOf(last) : null,
    });
  }

  @Post(CORE_CONTACT_ROUTES.contacts)
  @RequirePermission('contacts:create')
  @Idempotent({ transactions: 'own' })
  async create(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(createContactRequest))
    body: CreateContactRequest,
  ): Promise<ContactView> {
    return viewOf(
      await this.core.contacts.createContact({
        ...(await inBusiness(this.core, user)),
        contactId: body.contactId,
        fields: body.fields,
        occurredAt: body.occurredAt ?? new Date().toISOString(),
      }),
    );
  }

  @Get(CORE_CONTACT_ROUTES.contact)
  @RequirePermission('contacts:view')
  async get(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('contactId', idParam) contactId: string,
  ): Promise<ContactView> {
    return viewOf(
      await this.core.contacts.getContact({
        ...(await inBusiness(this.core, user)),
        contactId,
      }),
    );
  }

  /**
   * A scan or photo of the contact's identity document (ADR 0112): only one
   * its KYC names, and only for whoever may see the KYC.
   */
  @Get(CORE_CONTACT_ROUTES.kycFile)
  @RequirePermission('contacts:kyc')
  async kycFile(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('contactId', idParam) contactId: string,
    @Param('fileId', idParam) fileId: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    return fileResponse(
      await this.core.files.kycFile({
        ...(await inBusiness(this.core, user)),
        contactId,
        fileId,
      }),
      response,
    );
  }

  @Patch(CORE_CONTACT_ROUTES.contact)
  @HttpCode(200)
  @RequirePermission('contacts:update')
  @Idempotent({ transactions: 'own' })
  async update(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('contactId', idParam) contactId: string,
    @Body(new ZodValidationPipe(updateContactRequest))
    body: UpdateContactRequest,
  ): Promise<ContactUpdated> {
    const updated = await this.core.contacts.updateContact({
      ...(await inBusiness(this.core, user)),
      contactId,
      changes: body.changes,
      occurredAt: body.occurredAt ?? new Date().toISOString(),
    });
    return contactUpdated.parse({
      ...updated,
      contact: viewOf(updated.contact),
    });
  }

  @Post(CORE_CONTACT_ROUTES.archive)
  @HttpCode(200)
  @RequirePermission('contacts:archive')
  @Idempotent({ transactions: 'own' })
  async archive(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('contactId', idParam) contactId: string,
  ): Promise<ContactView> {
    return viewOf(
      await this.core.contacts.archiveContact({
        ...(await inBusiness(this.core, user)),
        contactId,
      }),
    );
  }

  @Post(CORE_CONTACT_ROUTES.restore)
  @HttpCode(200)
  @RequirePermission('contacts:archive')
  @Idempotent({ transactions: 'own' })
  async restore(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('contactId', idParam) contactId: string,
  ): Promise<ContactView> {
    return viewOf(
      await this.core.contacts.restoreContact({
        ...(await inBusiness(this.core, user)),
        contactId,
      }),
    );
  }

  @Put(CORE_CONTACT_ROUTES.collective)
  @RequirePermission('contacts:configure')
  @Idempotent({ transactions: 'own' })
  async setCollective(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('contactId', idParam) contactId: string,
    @Param('role', roleParam) role: AccountRole,
    @Body(new ZodValidationPipe(setCollectiveRequest))
    body: SetCollectiveRequest,
  ): Promise<ContactView> {
    return viewOf(
      await this.core.contacts.setCollectiveAccount({
        ...(await inBusiness(this.core, user)),
        contactId,
        role,
        collectiveAccountId: body.collectiveAccountId,
      }),
    );
  }

  @Post(CORE_CONTACT_ROUTES.openingBalance)
  @HttpCode(200)
  @RequirePermission('contacts:opening_balance')
  @Idempotent({ transactions: 'own' })
  async openingBalance(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('contactId', idParam) contactId: string,
    @Body(new ZodValidationPipe(contactOpeningBalanceRequest))
    body: ContactOpeningBalanceRequest,
  ): Promise<ContactOpeningBalancePosted> {
    const { journalNumber, replayed } =
      await this.core.contacts.recordOpeningBalance({
        ...(await inBusiness(this.core, user)),
        contactId,
        ...body,
      });
    return contactOpeningBalancePosted.parse({ journalNumber, replayed });
  }
}
