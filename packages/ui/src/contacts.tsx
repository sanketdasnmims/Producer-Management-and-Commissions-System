import { useState } from 'react';
import { api, post } from './api.js';
import { FormDrawer, useAct } from './forms.js';
import { Field, Problem } from './ui.js';

export interface ExtraContact {
  readonly id: string;
  readonly kind: 'EMAIL' | 'PHONE' | 'ADDRESS';
  readonly label: string;
  readonly value: string;
}

/** FIX-21: more emails, phones and addresses than the main ones. */
export const ExtraContacts = ({
  path,
  rows,
}: {
  readonly path: string;
  readonly rows: readonly ExtraContact[];
}) => {
  const [adding, setAdding] = useState(false);
  const act = useAct();
  return (
    <>
      <Problem error={act.error} />
      {rows.length > 0 ? (
        <ul className="rows">
          {rows.map((row) => (
            <li key={row.id}>
              <span className="grow">
                <span className="quiet">{row.label}</span> {row.value}
              </span>
              <button
                type="button"
                className="link-button"
                aria-label={`Remove ${row.label} ${row.value}`}
                disabled={act.isPending}
                onClick={() =>
                  act.mutate({
                    method: 'DELETE',
                    path: `${path}/contacts/${row.id}`,
                    said: 'Removed',
                  })
                }
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div>
        <button type="button" className="button text" onClick={() => setAdding(true)}>
          Add another email, phone or address
        </button>
      </div>
      {adding ? (
        <FormDrawer
          title="Add a contact"
          button="Add it"
          close={() => setAdding(false)}
          save={async (form) => {
            await post(`${path}/contacts`, {
              kind: form.text('kind'),
              label: form.text('label'),
              value: form.text('value'),
            });
            return 'Added';
          }}
        >
          <Field label="What is it?">
            <select name="kind">
              <option value="EMAIL">Email</option>
              <option value="PHONE">Phone</option>
              <option value="ADDRESS">Address</option>
            </select>
          </Field>
          <Field label="Name for it" hint="Such as Office or Assistant.">
            <input name="label" required minLength={2} maxLength={40} />
          </Field>
          <Field label="Email, number or address">
            <input name="value" required minLength={3} maxLength={200} />
          </Field>
          <p className="quiet small">We still write to the main email address.</p>
        </FormDrawer>
      ) : null}
    </>
  );
};

/** For the tax number and birth date. What is typed is never shown again. */
export const IdentityDrawer = ({
  id,
  person,
  close,
}: {
  readonly id: string;
  readonly person: { readonly kind: string; readonly birthDate: string | null };
  readonly close: () => void;
}) => (
  <FormDrawer
    title={person.kind === 'PERSON' ? 'SSN and birth date' : 'Tax ID'}
    button="Save"
    close={close}
    save={async (form) => {
      await api('PUT', `/producers/${id}/identity`, {
        ...(person.kind === 'PERSON' ? { birthDate: form.optional('birthDate') } : {}),
        ...(form.text('taxId') ? { taxId: form.text('taxId') } : {}),
      });
      return 'Saved. History records the change, not the number.';
    }}
  >
    <Field
      label={person.kind === 'PERSON' ? 'Social Security number' : 'Federal tax ID'}
      hint="Leave empty to keep the one on file."
    >
      <input
        name="taxId"
        inputMode="numeric"
        autoComplete="off"
        pattern="\d{3}-?\d{2}-?\d{4}|\d{2}-?\d{7}"
        title="9 digits"
      />
    </Field>
    {person.kind === 'PERSON' ? (
      <Field label="Birth date">
        <input name="birthDate" type="date" defaultValue={person.birthDate ?? ''} />
      </Field>
    ) : null}
    <p className="note hold">In the demo, do not enter real details.</p>
  </FormDrawer>
);
