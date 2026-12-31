import { Banner, Button, type ButtonProps } from '@hk/client/design-system';
import type { ReactNode } from 'react';
import {
  useFormState,
  type Control,
  type FieldValues,
  type Path,
  type UseFormReturn,
} from 'react-hook-form';
import { useIntl } from 'react-intl';
import { problemMessage, problemOf } from './problem';

/** Where the form keeps the message for the whole form. */
export const FORM_PROBLEM = 'root.server';

export interface FormProps<Values extends FieldValues, Output> {
  /** From useZodForm. */
  readonly form: UseFormReturn<Values, unknown, Output>;
  /**
   * Gets the checked values. A problem it throws (the API's body, or an
   * error carrying it as `problem`) is shown on the fields it names and
   * above the form; anything else shows a general message.
   */
  readonly onSubmit: (values: Output) => Promise<void> | void;
  /** Hears what was thrown that is not a problem: a bug, a lost connection. */
  readonly onError?: (error: unknown) => void;
  readonly 'aria-label'?: string;
  readonly 'aria-labelledby'?: string;
  readonly children: ReactNode;
}

/**
 * A form: no browser bubbles (the fields say what is wrong themselves),
 * submit by Enter or the submit button, and the API's answer put on the
 * fields it is about.
 */
export function Form<Values extends FieldValues, Output>({
  form,
  onSubmit,
  onError,
  children,
  ...names
}: FormProps<Values, Output>) {
  const intl = useIntl();
  const submit = form.handleSubmit(async (values) => {
    try {
      await onSubmit(values);
    } catch (error) {
      const problem = problemOf(error);
      if (problem === undefined) {
        form.setError(FORM_PROBLEM, {
          type: 'unexpected',
          message: intl.formatMessage({ id: 'forms.problem.unexpected' }),
        });
        onError?.(error);
        return;
      }
      const issues = (problem.errors ?? []).filter(
        (issue) => issue.path !== '',
      );
      issues.forEach((issue, index) =>
        form.setError(
          issue.path as Path<Values>,
          {
            type: 'server',
            message: intl.formatMessage({ id: 'forms.error.invalid' }),
          },
          { shouldFocus: index === 0 },
        ),
      );
      form.setError(FORM_PROBLEM, {
        type: 'server',
        message: problemMessage(intl, problem),
      });
    }
  });
  return (
    <form
      noValidate
      {...names}
      onSubmit={(event) => void submit(event)}
      className="flex flex-col gap-4"
    >
      {children}
    </form>
  );
}

export interface FormProblemProps<Values extends FieldValues, Output> {
  readonly control: Control<Values, unknown, Output>;
}

/**
 * The message for the whole form, when the API refused it. Put it at the
 * top of the form; it is read out as it appears.
 */
export function FormProblem<Values extends FieldValues, Output>({
  control,
}: FormProblemProps<Values, Output>) {
  const { errors } = useFormState({ control });
  const message = errors.root?.['server']?.message;
  if (message === undefined) return null;
  return <Banner tone="danger" title={message} announce />;
}

export interface SubmitButtonProps<
  Values extends FieldValues,
  Output,
> extends Omit<ButtonProps, 'type' | 'isPending' | 'onPress'> {
  readonly control: Control<Values, unknown, Output>;
}

/** The form's main button: busy, with its name kept, while it sends. */
export function SubmitButton<Values extends FieldValues, Output>({
  control,
  variant = 'primary',
  children,
  ...props
}: SubmitButtonProps<Values, Output>) {
  const { isSubmitting } = useFormState({ control });
  return (
    <Button {...props} type="submit" variant={variant} isPending={isSubmitting}>
      {children}
    </Button>
  );
}
