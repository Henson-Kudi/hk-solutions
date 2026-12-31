import { zodResolver } from '@hookform/resolvers/zod';
import { useMemo } from 'react';
import {
  useForm,
  type FieldValues,
  type Resolver,
  type UseFormProps,
  type UseFormReturn,
} from 'react-hook-form';
import { useIntl } from 'react-intl';
import type { z } from 'zod';
import { issueMessage, translateErrors } from './error-map';

export type ZodFormSchema = z.ZodType<FieldValues, FieldValues>;

export type ZodForm<Schema extends ZodFormSchema> = UseFormReturn<
  z.input<Schema>,
  unknown,
  z.output<Schema>
>;

export type ZodFormOptions<Schema extends ZodFormSchema> = Omit<
  UseFormProps<z.input<Schema>, unknown, z.output<Schema>>,
  'resolver'
>;

/**
 * A form checked by a Zod schema: often the same one the API checks the
 * request with, from @hk/contracts. Messages come in the person's language.
 *
 * A field is checked when the person leaves it, then on every change, so
 * nobody is told off for an address they are still typing. On submit the
 * first wrong field gets focus. The submit handler gets the schema's
 * output: trimmed, defaults applied.
 */
export function useZodForm<Schema extends ZodFormSchema>(
  schema: Schema,
  options: ZodFormOptions<Schema> = {},
): ZodForm<Schema> {
  const intl = useIntl();
  const resolver = useMemo(() => {
    const translated = new Set<string>();
    const check = zodResolver(schema, {
      error: (issue) => {
        const message = issueMessage(intl, issue as z.core.$ZodRawIssue);
        translated.add(message);
        return message;
      },
    }) as unknown as Resolver<z.input<Schema>, unknown, z.output<Schema>>;
    const translating: Resolver<
      z.input<Schema>,
      unknown,
      z.output<Schema>
    > = async (values, context, resolverOptions) => {
      const result = await check(values, context, resolverOptions);
      return {
        ...result,
        errors: translateErrors(intl, result.errors, translated),
      } as typeof result;
    };
    return translating;
  }, [schema, intl]);

  return useForm<z.input<Schema>, unknown, z.output<Schema>>({
    mode: 'onTouched',
    ...options,
    resolver,
  });
}
