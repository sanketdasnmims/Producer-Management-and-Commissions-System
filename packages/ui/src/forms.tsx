import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from './api.js';
import { Drawer, Problem, useToast } from './ui.js';
import { readUpload } from './upload.js';

/** What a person typed, read by field name. */
export class FormValues {
  constructor(private readonly form: FormData) {}
  /** The form itself, for fields whose names are not known ahead. */
  get data(): FormData {
    return this.form;
  }
  text(name: string): string {
    const value = this.form.get(name);
    return typeof value === 'string' ? value.trim() : '';
  }
  /** Null when the field was left empty. */
  optional(name: string): string | null {
    return this.text(name) || null;
  }
  state(name = 'state'): string {
    return this.text(name).toUpperCase();
  }
  checked(name: string): boolean {
    return this.form.get(name) !== null;
  }
  async file(name = 'file'): Promise<Awaited<ReturnType<typeof readUpload>>> {
    const file = this.form.get(name);
    if (!(file instanceof File) || file.size === 0) throw new Error('Choose a file.');
    if (file.size > 5_000_000) throw new Error('Use a file under 5 MB.');
    return readUpload(file);
  }
}

/** Runs one action, says what happened and refreshes what is on the screen. */
export const useAct = (after?: () => void) => {
  const client = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: ({
      method = 'POST',
      path,
      body,
    }: {
      readonly method?: 'POST' | 'PUT' | 'DELETE';
      readonly path: string;
      readonly body?: object;
      readonly said: string;
    }) => api(method, path, body),
    onSuccess: async (_, { said }) => {
      toast(said);
      after?.();
      await client.invalidateQueries();
    },
  });
};

/** A form in a side sheet. It closes and refreshes the page once the save has worked. */
export const FormDrawer = ({
  title,
  button,
  save,
  close,
  done = close,
  wide = false,
  children,
}: {
  readonly title: string;
  readonly button: string;
  /** Saves, and returns what to tell the person. */
  readonly save: (form: FormValues) => Promise<string>;
  readonly close: () => void;
  /** After a good save. Closes unless the page has something to show first. */
  readonly done?: () => void;
  readonly wide?: boolean;
  readonly children: ReactNode;
}) => {
  const client = useQueryClient();
  const toast = useToast();
  const act = useMutation({
    mutationFn: save,
    onSuccess: async (said) => {
      toast(said);
      done();
      await client.invalidateQueries();
    },
  });
  return (
    <Drawer title={title} close={close} wide={wide}>
      <form
        className="stack"
        onSubmit={(event) => {
          event.preventDefault();
          act.mutate(new FormValues(new FormData(event.currentTarget)));
        }}
      >
        {children}
        <Problem error={act.error} />
        <div>
          <button className="button main" disabled={act.isPending}>
            {button}
          </button>
        </div>
      </form>
    </Drawer>
  );
};
