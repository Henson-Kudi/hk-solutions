import {
  CORE_LEDGER_ROUTES,
  exceptionRetried,
  fiscalYearOpened,
  journalPage,
  journalView,
  listJournalsQuery,
  openFiscalYearRequest,
  openingBalancesPosted,
  openingBalancesView,
  startingMoneyPosted,
  startingMoneyView,
  periodList,
  periodView,
  postJournalRequest,
  postOpeningBalancesRequest,
  postStartingMoneyRequest,
  postingExceptionList,
  reopenPeriodRequest,
  revaluationDone,
  revalueRequest,
  reverseJournalRequest,
  type ExceptionRetried,
  type FiscalYearOpened,
  type JournalPage,
  type JournalView,
  type ListJournalsQuery,
  type OpenFiscalYearRequest,
  type OpeningBalancesPosted,
  type OpeningBalancesView,
  type PeriodList,
  type PeriodView,
  type PostJournalRequest,
  type PostOpeningBalancesRequest,
  type PostStartingMoneyRequest,
  type StartingMoneyPosted,
  type StartingMoneyView,
  type PostingExceptionList,
  type ReopenPeriodRequest,
  type RevaluationDone,
  type RevalueRequest,
  type ReverseJournalRequest,
} from '@hk/contracts/core-api';
import type { Core } from '@hk/core/assembly';
import type { JournalEntry } from '@hk/core/ledger/domain';
import { IDEMPOTENCY_KEY_HEADER } from '@hk/platform/idempotency';
import {
  CurrentPrincipal,
  CurrentStepUp,
  RequirePermission,
  RequireStepUp,
  type UserPrincipal,
} from '@hk/platform/internal-auth';
import { Idempotent, ZodValidationPipe } from '@hk/platform/nest';
import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CORE } from '../app/tokens';
import { inBusiness } from '../business/in-business';

const idParam = new ZodValidationPipe(z.uuid());
const KEY = IDEMPOTENCY_KEY_HEADER.toLowerCase();

const journalOf = (journal: JournalEntry): JournalView =>
  journalView.parse({ ...journal, reversalOf: journal.reversalOf ?? null });

/**
 * The id a posting is kept under in the ledger, where one id gives one
 * journal: asked again after a crash, the request finds its journal.
 *
 * It names the person, so that a key someone else also used never answers
 * with their journal, and it starts with "core:", so that no request can
 * take the id of a product's event and keep that event from being posted.
 */
const requestIdOf = (
  user: UserPrincipal,
  key: string,
  step: 'manual' | 'reversal' | 'revaluation',
): string => `core:journal:${user.userId}:${key}:${step}`;

/**
 * The books of a business (@hk/contracts/core-api, ADR 0105).
 *
 * The permission is checked here from the token, and again by the use case
 * from the membership as it stands, with the branches it is limited to.
 */
@Controller()
export class LedgerController {
  constructor(@Inject(CORE) private readonly core: Core) {}

  @Post(CORE_LEDGER_ROUTES.journals)
  @HttpCode(201)
  @RequirePermission('journals:create')
  @Idempotent({ transactions: 'own' })
  async post(
    @CurrentPrincipal() user: UserPrincipal,
    @Headers(KEY) key: string,
    @Body(new ZodValidationPipe(postJournalRequest)) body: PostJournalRequest,
  ): Promise<JournalView> {
    const { journal } = await this.core.ledger.postManualJournal({
      ...(await inBusiness(this.core, user)),
      requestId: requestIdOf(user, key, 'manual'),
      journal: body,
    });
    return journalOf(journal);
  }

  @Get(CORE_LEDGER_ROUTES.journals)
  @RequirePermission('journals:view')
  async journals(
    @CurrentPrincipal() user: UserPrincipal,
    @Query(new ZodValidationPipe(listJournalsQuery)) query: ListJournalsQuery,
  ): Promise<JournalPage> {
    const { after, ...asked } = query;
    const [postingDate = '', id = ''] = after?.split('_') ?? [];
    const { journals, next } = await this.core.ledger.listJournals({
      ...(await inBusiness(this.core, user)),
      ...asked,
      ...(after === undefined ? {} : { after: { postingDate, id } }),
    });
    return journalPage.parse({
      journals: journals.map((journal) => ({
        ...journal,
        reversalOf: journal.reversalOf ?? null,
      })),
      next: next && `${next.postingDate}_${next.id}`,
    });
  }

  @Get(CORE_LEDGER_ROUTES.journal)
  @RequirePermission('journals:view')
  async journal(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('journalId', idParam) journalId: string,
  ): Promise<JournalView> {
    return journalOf(
      await this.core.ledger.getJournal({
        ...(await inBusiness(this.core, user)),
        journalId,
      }),
    );
  }

  @Post(CORE_LEDGER_ROUTES.reverse)
  @HttpCode(201)
  @RequirePermission('journals:reverse')
  @Idempotent({ transactions: 'own' })
  async reverse(
    @CurrentPrincipal() user: UserPrincipal,
    @Headers(KEY) key: string,
    @Param('journalId', idParam) journalId: string,
    @Body(new ZodValidationPipe(reverseJournalRequest))
    body: ReverseJournalRequest,
  ): Promise<JournalView> {
    const { journal } = await this.core.ledger.reverseJournal({
      ...(await inBusiness(this.core, user)),
      requestId: requestIdOf(user, key, 'reversal'),
      journalId,
      postingDate: body.postingDate,
    });
    return journalOf(journal);
  }

  /**
   * No step-up (decided by Henson): like a journal entered by hand, what
   * it posts stays on record and can be reversed.
   */
  @Post(CORE_LEDGER_ROUTES.revaluations)
  @HttpCode(201)
  @RequirePermission('journals:create')
  @Idempotent({ transactions: 'own' })
  async revalue(
    @CurrentPrincipal() user: UserPrincipal,
    @Headers(KEY) key: string,
    @Body(new ZodValidationPipe(revalueRequest)) body: RevalueRequest,
  ): Promise<RevaluationDone> {
    const done = await this.core.ledger.revalue({
      ...(await inBusiness(this.core, user)),
      requestId: requestIdOf(user, key, 'revaluation'),
      asOf: body.asOf,
      rates: body.rates,
    });
    return revaluationDone.parse({
      journals: done.journals.map(journalOf),
      reversals: done.reversals.map(journalOf),
      notRevalued: done.notRevalued,
      replayed: done.replayed,
    });
  }

  @Post(CORE_LEDGER_ROUTES.fiscalYears)
  @HttpCode(201)
  @RequirePermission('periods:close')
  @Idempotent({ transactions: 'own' })
  async openFiscalYear(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(openFiscalYearRequest))
    body: OpenFiscalYearRequest,
  ): Promise<FiscalYearOpened> {
    const { fiscalYear, periods } = await this.core.ledger.openFiscalYear({
      ...(await inBusiness(this.core, user)),
      startDate: body.startDate,
    });
    return fiscalYearOpened.parse({ ...fiscalYear, periods });
  }

  @Get(CORE_LEDGER_ROUTES.periods)
  @RequirePermission('periods:view')
  async periods(@CurrentPrincipal() user: UserPrincipal): Promise<PeriodList> {
    return periodList.parse({
      periods: await this.core.ledger.listPeriods(
        await inBusiness(this.core, user),
      ),
    });
  }

  @Post(CORE_LEDGER_ROUTES.softClose)
  @HttpCode(200)
  @RequirePermission('periods:soft_close')
  @Idempotent({ transactions: 'own' })
  softClose(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('periodId', idParam) periodId: string,
  ): Promise<PeriodView> {
    return this.change(user, periodId, 'SOFT_CLOSED');
  }

  @Post(CORE_LEDGER_ROUTES.open)
  @HttpCode(200)
  @RequirePermission('periods:soft_close')
  @Idempotent({ transactions: 'own' })
  open(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('periodId', idParam) periodId: string,
  ): Promise<PeriodView> {
    return this.change(user, periodId, 'OPEN');
  }

  @Post(CORE_LEDGER_ROUTES.close)
  @HttpCode(200)
  @RequirePermission('periods:close')
  @Idempotent({ transactions: 'own' })
  close(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('periodId', idParam) periodId: string,
  ): Promise<PeriodView> {
    return this.change(user, periodId, 'CLOSED');
  }

  @Post(CORE_LEDGER_ROUTES.reopen)
  @HttpCode(200)
  @RequirePermission('periods:reopen')
  @RequireStepUp('core.periods.reopen')
  @Idempotent({ transactions: 'own' })
  reopen(
    @CurrentPrincipal() user: UserPrincipal,
    @CurrentStepUp() stepUpId: string,
    @Param('periodId', idParam) periodId: string,
    @Body(new ZodValidationPipe(reopenPeriodRequest)) body: ReopenPeriodRequest,
  ): Promise<PeriodView> {
    return this.change(user, periodId, body.to, stepUpId);
  }

  /** Without a step-up, a closed period stays closed. */
  private async change(
    user: UserPrincipal,
    periodId: string,
    to: PeriodView['status'],
    stepUpId?: string,
  ): Promise<PeriodView> {
    return periodView.parse(
      await this.core.ledger.changePeriodStatus({
        ...(await inBusiness(this.core, user)),
        periodId,
        to,
        ...(stepUpId === undefined ? { keepClosed: true } : { stepUpId }),
      }),
    );
  }

  @Get(CORE_LEDGER_ROUTES.openingBalances)
  @RequirePermission('accounts:view')
  async openingBalances(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<OpeningBalancesView> {
    const opening = await this.core.openingBalances.getOpeningBalances(
      await inBusiness(this.core, user),
    );
    return openingBalancesView.parse({
      opening: opening && { ...opening, journal: journalOf(opening.journal) },
    });
  }

  @Put(CORE_LEDGER_ROUTES.openingBalances)
  @RequirePermission('accounts:opening_balances')
  @Idempotent({ transactions: 'own' })
  async postOpeningBalances(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(postOpeningBalancesRequest))
    body: PostOpeningBalancesRequest,
  ): Promise<OpeningBalancesPosted> {
    const posted = await this.core.openingBalances.postOpeningBalances({
      ...(await inBusiness(this.core, user)),
      ...body,
    });
    return openingBalancesPosted.parse({
      ...posted,
      journal: journalOf(posted.journal),
      reversal: posted.reversal && journalOf(posted.reversal),
    });
  }

  @Get(CORE_LEDGER_ROUTES.startingMoney)
  @RequirePermission('accounts:view')
  async startingMoney(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<StartingMoneyView> {
    const found = await this.core.startingMoney.getStartingMoney(
      await inBusiness(this.core, user),
    );
    return startingMoneyView.parse({
      startingMoney: found && { ...found, journal: journalOf(found.journal) },
    });
  }

  /** The starting money (ADR 0142): for every business, with or without Accounting. */
  @Post(CORE_LEDGER_ROUTES.startingMoney)
  @RequirePermission('accounts:opening_balances')
  @Idempotent({ transactions: 'own' })
  async postStartingMoney(
    @CurrentPrincipal() user: UserPrincipal,
    @Body(new ZodValidationPipe(postStartingMoneyRequest))
    body: PostStartingMoneyRequest,
  ): Promise<StartingMoneyPosted> {
    const posted = await this.core.startingMoney.postStartingMoney({
      ...(await inBusiness(this.core, user)),
      ...body,
    });
    return startingMoneyPosted.parse({
      ...posted,
      journal: journalOf(posted.journal),
      reversal: posted.reversal && journalOf(posted.reversal),
    });
  }

  @Get(CORE_LEDGER_ROUTES.exceptions)
  @RequirePermission('journals:view')
  async exceptions(
    @CurrentPrincipal() user: UserPrincipal,
  ): Promise<PostingExceptionList> {
    const open = await this.core.ledger.listOpenExceptions(
      await inBusiness(this.core, user),
    );
    return postingExceptionList.parse({
      // What of the event a person needs to find the document, no more.
      exceptions: open.map(({ intent, ...one }) => ({ ...intent, ...one })),
    });
  }

  @Post(CORE_LEDGER_ROUTES.retryException)
  @HttpCode(200)
  @RequirePermission('journals:create')
  @Idempotent({ transactions: 'own' })
  async retryException(
    @CurrentPrincipal() user: UserPrincipal,
    @Param('exceptionId', idParam) exceptionId: string,
  ): Promise<ExceptionRetried> {
    const result = await this.core.ledger.retryException({
      ...(await inBusiness(this.core, user)),
      exceptionId,
    });
    return exceptionRetried.parse({
      outcome: result.outcome,
      journalId:
        result.outcome === 'posted'
          ? result.journal.id
          : result.outcome === 'duplicate'
            ? result.journalId
            : null,
      reason: result.outcome === 'exception' ? result.reason : null,
    });
  }
}
