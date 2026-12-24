import { Fragment, useState } from 'react';
import { api, post } from './api.js';
import { CheckReader, type DocumentReading } from './documents.js';
import { FormDrawer } from './forms.js';
import type { Producer } from './types.js';
import { Field, Load } from './ui.js';
import { formatMoney } from '@pmc/domain';
import { showDate } from './format.js';

type Person = Pick<
  Producer,
  | 'email'
  | 'phone'
  | 'addressLine'
  | 'city'
  | 'homeState'
  | 'postalCode'
  | 'contactBy'
  | 'mailingAddress'
  | 'name'
>;

/** `path` is the producer the change is for: /producers/ID for operations, /me for themselves. */
interface Props {
  readonly path: string;
  readonly person: Person;
  readonly close: () => void;
}

/** Most people get mail where they live, so the second address stays out of the way. */
export const MailingAddress = ({ now }: { readonly now?: string | null | undefined }) => {
  const [same, setSame] = useState(!now);
  return (
    <>
      <label className="check">
        <input
          name="sameAddress"
          type="checkbox"
          checked={same}
          onChange={(event) => setSame(event.target.checked)}
        />
        Send mail to the same address
      </label>
      {same ? null : (
        <Field label="Mailing address">
          <input name="mailingAddress" required maxLength={200} defaultValue={now ?? ''} />
        </Field>
      )}
    </>
  );
};

export const ContactDrawer = ({ path, person, close }: Props) => (
  <FormDrawer
    title="Change contact details"
    button="Save details"
    close={close}
    save={async (form) => {
      const { sent } = await api<{ sent: boolean | null }>('PUT', `${path}/contact`, {
        tellRegistry: form.checked('tellRegistry'),
        email: form.text('email'),
        phone: form.text('phone'),
        addressLine: form.text('addressLine'),
        city: form.text('city'),
        homeState: form.state('homeState'),
        postalCode: form.text('postalCode'),
        contactBy: form.text('contactBy'),
        mailingAddress: form.checked('sameAddress') ? '' : form.text('mailingAddress'),
      });
      return sent === null
        ? 'Contact details saved'
        : sent
          ? 'Saved, and sent to the license registry'
          : 'Saved. The license registry did not answer, so we send it again later.';
    }}
  >
    <Field label="Email">
      <input name="email" type="email" required defaultValue={person.email ?? ''} />
    </Field>
    <Field label="Phone">
      <input name="phone" type="tel" defaultValue={person.phone ?? ''} />
    </Field>
    <Field label="Street address">
      <input name="addressLine" defaultValue={person.addressLine ?? ''} />
    </Field>
    <div className="form-grid">
      <Field label="City">
        <input name="city" defaultValue={person.city ?? ''} />
      </Field>
      <Field label="State">
        <input name="homeState" maxLength={2} defaultValue={person.homeState ?? ''} />
      </Field>
      <Field label="ZIP code">
        <input name="postalCode" defaultValue={person.postalCode ?? ''} />
      </Field>
    </div>
    <MailingAddress now={person.mailingAddress} />
    <label className="check">
      <input type="checkbox" name="tellRegistry" />
      Also send the address and phone to the states, through the license registry
    </label>
    <Field label="Best way to reach them">
      <select name="contactBy" defaultValue={person.contactBy}>
        <option value="EMAIL">Email</option>
        <option value="TEXT">Text message</option>
        <option value="MAIL">Post</option>
      </select>
    </Field>
  </FormDrawer>
);

export const BankFields = ({
  holder,
  readPath,
}: {
  readonly holder: string;
  /** Where a voided check is read, to fill these in. */
  readonly readPath: string;
}) => {
  const [read, setRead] = useState<Readonly<Record<string, string>>>({});
  return (
    <>
      <CheckReader read={(file) => post<DocumentReading>(readPath, file)} found={setRead} />
      <Fragment key={JSON.stringify(read)}>
        <Field label="Name on the account">
          <input name="holder" required minLength={2} defaultValue={read.holder ?? holder} />
        </Field>
        <div className="form-grid">
          <Field label="Bank">
            <input name="bankName" required minLength={2} defaultValue={read.bankName} />
          </Field>
          <Field label="Type">
            <select name="accountType">
              <option value="CHECKING">Checking</option>
              <option value="SAVINGS">Savings</option>
            </select>
          </Field>
        </div>
        <div className="form-grid">
          <Field label="Routing number">
            <input
              name="routing"
              defaultValue={read.routing}
              inputMode="numeric"
              autoComplete="off"
              pattern="\d{9}"
              title="9 digits"
              required
            />
          </Field>
          <Field label="Account number">
            <input
              name="account"
              defaultValue={read.account}
              inputMode="numeric"
              autoComplete="off"
              pattern="\d{4,17}"
              title="4 to 17 digits"
              required
            />
          </Field>
        </div>
      </Fragment>
    </>
  );
};

/** BNK-1: the numbers go straight to the payment provider. The app keeps the last four digits. */
export const BankDrawer = ({ path, person, close }: Props) => (
  <FormDrawer
    title="Change bank account"
    button="Save account"
    close={close}
    save={async (form) => {
      await api('PUT', `${path}/bank`, {
        bankName: form.text('bankName'),
        holder: form.text('holder'),
        accountType: form.text('accountType'),
        routing: form.text('routing'),
        account: form.text('account'),
      });
      return 'Bank account changed. The next payment waits for a safety check.';
    }}
  >
    <p className="note hold">
      Only the last four digits are kept here. In the demo, do not enter a real account.
    </p>
    <BankFields holder={person.name} readPath={path === '/me' ? '/me/read-check' : '/read-check'} />
    <Load<{ amount: string; date: string; heldUntil: string }> path={`${path}/bank-effect`}>
      {(effect) => (
        <p className="note accent">
          The next payment, about <strong>{formatMoney(effect.amount)}</strong> around{' '}
          {showDate(effect.date)}, goes to the new account. Any payment prepared before{' '}
          {showDate(effect.heldUntil)} waits until then. We email the current address, in case this
          was not {path === '/me' ? 'you' : 'them'}.
        </p>
      )}
    </Load>
  </FormDrawer>
);
