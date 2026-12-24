import {
  BankDrawer,
  ContactDrawer,
  Field,
  FormDrawer,
  type Producer,
  UploadDrawer,
  api,
  post,
  useSession,
} from '@pmc/ui';
import { EducationDrawer } from './credentials.js';
import { AuthoritySelect } from './filings.js';

export type Opened =
  | {
      readonly kind:
        | 'contract'
        | 'appoint'
        | 'contact'
        | 'bank'
        | 'hold'
        | 'message'
        | 'document'
        | 'education'
        | 'simulate';
    }
  | { readonly kind: 'end'; readonly id: string; readonly state: string };

const SIMULATIONS = {
  EXPIRE: 'A license lapses',
  REGULATORY_ACTION: 'A regulatory action appears',
  FAIL_ON: 'The license service stops answering',
  FAIL_OFF: 'The license service answers again',
  WAIT: 'States take time to answer filings',
  REJECT: 'States refuse filings',
  ACCEPT: 'States accept filings',
  RESTORE: 'Everything is good again',
} as const;

const simulationFor = (choice: string, state: string, text: string): object => {
  switch (choice) {
    case 'EXPIRE':
      return { action: 'EXPIRE', state };
    case 'REGULATORY_ACTION':
      return { action: 'REGULATORY_ACTION', text };
    case 'FAIL_ON':
    case 'FAIL_OFF':
      return { action: 'FAIL_SYNC', on: choice === 'FAIL_ON' };
    case 'RESTORE':
      return { action: 'RESTORE' };
    default:
      return { action: 'FILING', answer: choice };
  }
};

/** Everything a person can change on a producer, each in its own short form. */
export const ProducerDrawer = ({
  producer,
  opened,
  close,
}: {
  readonly producer: Producer;
  readonly opened: Opened;
  readonly close: () => void;
}) => {
  const { today } = useSession();
  const [contract] = producer.contracts;
  const path = `/producers/${producer.id}`;
  switch (opened.kind) {
    case 'contact':
      return <ContactDrawer path={path} person={producer} close={close} />;
    case 'bank':
      return <BankDrawer path={path} person={producer} close={close} />;
    case 'education':
      return <EducationDrawer id={producer.id} close={close} />;
    case 'document':
      return (
        <UploadDrawer
          path={`${path}/documents`}
          kinds={[
            'INSURANCE',
            'W9',
            'VOIDED_CHECK',
            'SIGNED_CONTRACT',
            'TRAINING',
            'BACKGROUND',
            'OTHER',
          ]}
          close={close}
        />
      );
    case 'contract':
      return (
        <FormDrawer
          title="Change contract terms"
          button="Save terms"
          close={close}
          save={async (form) => {
            await post(`${path}/contract`, {
              level: form.text('level').toUpperCase(),
              advanceMonths: Number(form.text('advanceMonths')),
              recoveryPct: Number(form.text('recoveryPct')),
              effectiveFrom: form.text('effectiveFrom'),
            });
            return 'New contract terms saved';
          }}
        >
          <div className="form-grid">
            <Field label="Level">
              <input name="level" required defaultValue={contract?.level ?? ''} />
            </Field>
            <Field label="Starts" hint="Earlier sales keep the old terms.">
              <input name="effectiveFrom" type="date" required defaultValue={today} />
            </Field>
            <Field label="Months of commission paid early">
              <input
                name="advanceMonths"
                type="number"
                min={0}
                max={12}
                required
                defaultValue={contract?.advanceMonths ?? 0}
              />
            </Field>
            <Field label="Most to recover from other pay, percent">
              <input
                name="recoveryPct"
                type="number"
                min={0}
                max={100}
                required
                defaultValue={Number(contract?.recoveryPct ?? 50)}
              />
            </Field>
          </div>
        </FormDrawer>
      );
    case 'appoint':
      return (
        <FormDrawer
          title="Appoint in a state"
          button="Appoint"
          close={close}
          save={async (form) => {
            const body = { state: form.state(), lineOfAuthority: form.text('lineOfAuthority') };
            const answer = form.checked('draft')
              ? await post<{ reason: string }>('/filings/draft', { ...body, partyId: producer.id })
              : await post<{ reason: string }>(`${path}/appointments`, body);
            return answer.reason;
          }}
        >
          <div className="form-grid">
            <Field label="State">
              <input name="state" maxLength={2} required />
            </Field>
            <AuthoritySelect />
          </div>
          <label className="check">
            <input type="checkbox" name="draft" />
            Prepare it only. I will send it later from State filings.
          </label>
        </FormDrawer>
      );
    case 'end':
      return (
        <FormDrawer
          title="End this appointment"
          button="End appointment"
          close={close}
          save={async (form) => {
            await post(`/appointments/${opened.id}/end`, {
              forCause: form.checked('forCause'),
              reason: form.text('reason'),
            });
            return 'Appointment ended';
          }}
        >
          <p>They can no longer sell in {opened.state}. Pay already earned is not touched.</p>
          <Field label="Reason">
            <textarea name="reason" rows={3} required minLength={3} />
          </Field>
          <label className="check">
            <input type="checkbox" name="forCause" />
            For cause. Most states must be told why.
          </label>
        </FormDrawer>
      );
    case 'hold':
      return (
        <FormDrawer
          title="Hold all pay"
          button="Hold pay"
          close={close}
          save={async (form) => {
            await api('PUT', `${path}/pay-hold`, { reason: form.text('reason') });
            return 'Pay is on hold';
          }}
        >
          <p>Commission is still worked out. Nothing is paid until you release the hold.</p>
          <Field label="Reason">
            <textarea name="reason" rows={3} required minLength={3} />
          </Field>
        </FormDrawer>
      );
    case 'message':
      return (
        <FormDrawer
          title={`Email ${producer.name}`}
          button="Send email"
          close={close}
          save={async (form) => {
            await post(`${path}/messages`, {
              subject: form.text('subject'),
              body: form.text('body'),
            });
            return 'Email saved. Demo emails are not really sent.';
          }}
        >
          <Field label="Subject">
            <input name="subject" required minLength={2} maxLength={160} />
          </Field>
          <Field label="Message">
            <textarea name="body" rows={8} required minLength={2} />
          </Field>
        </FormDrawer>
      );
    case 'simulate':
      return (
        <FormDrawer
          title="Simulator"
          button="Change and check"
          close={close}
          save={async (form) => {
            await post(
              `${path}/simulate`,
              simulationFor(form.text('choice'), form.state(), form.text('text')),
            );
            const result = await post<{ ok: boolean; changes: string[]; problem: string | null }>(
              `${path}/sync`,
            );
            return (
              result.problem ?? (result.changes.join(' ') || 'Changed. Nothing new to report.')
            );
          }}
        >
          <p>
            This demo has no real license service or states behind it. Choose what they should
            answer, and see how the system reacts.
          </p>
          <Field label="What happens">
            <select name="choice">
              {Object.entries(SIMULATIONS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="State" hint="Used when a license lapses.">
            <input
              name="state"
              maxLength={2}
              required
              defaultValue={producer.licenses[0]?.state ?? 'TX'}
            />
          </Field>
          <Field label="Regulatory action text" hint="Used when an action appears.">
            <input name="text" required defaultValue="Consent order in Ohio (made up)" />
          </Field>
        </FormDrawer>
      );
  }
};
