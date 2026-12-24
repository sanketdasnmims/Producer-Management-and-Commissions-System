import {
  IdentityDrawer,
  BankDrawer,
  ContactDrawer,
  EffectNote,
  Field,
  FormDrawer,
  FormValues,
  LINE_NAMES,
  type PayEffect,
  Problem,
  type Producer,
  UploadDrawer,
  api,
  plural,
  post,
  useSession,
} from '@pmc/ui';
import { useMutation } from '@tanstack/react-query';
import { useRef } from 'react';
import { EducationDrawer } from './credentials.js';
import type { ProductLine } from '@pmc/domain';
import { AuthoritySelect } from './filings.js';
import { EndingDrawer, TransferDrawer } from './leaving.js';

export type Opened =
  | {
      readonly kind:
        | 'transfer'
        | 'ending'
        | 'contact'
        | 'bank'
        | 'hold'
        | 'message'
        | 'education'
        | 'simulate'
        | 'tax'
        | 'identity';
    }
  | {
      readonly kind: 'contract' | 'appoint' | 'authority' | 'training';
      readonly state?: string;
      readonly line?: ProductLine;
    }
  | { readonly kind: 'document'; readonly state?: string; readonly line?: ProductLine }
  | { readonly kind: 'end'; readonly id: string; readonly state: string };

export const TAX_NAMES = {
  REPORTED: 'Reported at year end',
  NOT_REPORTED: 'Not reported, such as a corporation',
  WITHHELD: 'Tax withheld from every payment',
} as const;

/** "0: 0, 5: 50" as steps, or null when nothing is typed. */
const readScale = (text: string): { years: number; pct: number }[] | null => {
  const steps = [...text.matchAll(/(\d+)\s*:\s*(\d+(?:\.\d+)?)/g)].map((step) => ({
    years: Number(step[1]),
    pct: Number(step[2]),
  }));
  return steps.length > 0 ? steps : null;
};

export const LevelSelect = ({ now }: { readonly now: string }) => (
  <select name="level" defaultValue={now}>
    {Object.entries(useSession().levels).map(([code, name]) => (
      <option key={code} value={code}>
        {name}
      </option>
    ))}
  </select>
);

/** The first course a blocked state still asks for, so nobody has to look up its exact name. */
const missingCourse = (producer: Producer): string =>
  (
    producer.clearance
      .filter((cell) => cell.authority === 'APPROVED')
      .flatMap((cell) => cell.requirements)
      .find((rule) => rule.code === 'TRAINING' && !rule.met)?.reason ?? ''
  )
    .replace(/^Still to complete: |\.$/g, '')
    .split(', ')[0] ?? '';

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

/** UX-08: reads the form around it and tries the new terms on the last three months. */
const ContractEffect = ({ path }: { readonly path: string }) => {
  const box = useRef<HTMLDivElement>(null);
  const effect = useMutation({
    mutationFn: (form: FormValues) =>
      post<PayEffect & { openPolicies: number }>(`${path}/contract/preview`, {
        level: form.text('level'),
        advanceCap: form.optional('advanceCap'),
        advanceCapMonths: Number(form.text('advanceCapMonths')),
        advanceMonths: Number(form.text('advanceMonths')),
        recoveryPct: Number(form.text('recoveryPct')),
        effectiveFrom: form.text('effectiveFrom'),
      }),
  });
  return (
    <div ref={box} className="stack tight">
      {effect.data ? (
        <>
          <EffectNote effect={effect.data} />
          <p>
            {plural(effect.data.openPolicies, 'policy', 'policies')} already sold keep the old
            terms.
          </p>
        </>
      ) : null}
      <Problem error={effect.error} />
      <div>
        <button
          type="button"
          className="button"
          disabled={effect.isPending}
          onClick={() => {
            const form = box.current?.closest('form');
            if (form?.reportValidity()) effect.mutate(new FormValues(new FormData(form)));
          }}
        >
          {effect.isPending ? 'Working it out' : 'See the effect on pay'}
        </button>
      </div>
    </div>
  );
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
          wide
          close={close}
          save={async (form) => {
            await post(`${path}/contract`, {
              level: form.text('level'),
              advanceCap: form.optional('advanceCap'),
              advanceCapMonths: Number(form.text('advanceCapMonths')),
              advanceMonths: Number(form.text('advanceMonths')),
              recoveryPct: Number(form.text('recoveryPct')),
              vesting: readScale(form.text('vesting')),
              vestingLostForCause: form.checked('vestingLostForCause'),
              effectiveFrom: form.text('effectiveFrom'),
            });
            return 'New contract terms saved';
          }}
        >
          <p className="quiet">
            Sales from the start date use the new terms. Commission already worked out does not
            change, and money already paid early keeps its own terms.
          </p>
          <div className="form-grid">
            <Field label="Level">
              <LevelSelect now={contract?.level ?? 'STREET'} />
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
            <Field label="Most to pay early, in dollars" hint="Leave empty for no limit.">
              <input
                name="advanceCap"
                inputMode="decimal"
                pattern="\d+(\.\d{1,2})?"
                defaultValue={contract?.advanceCap ?? ''}
              />
            </Field>
            <Field label="Within how many months">
              <input
                name="advanceCapMonths"
                type="number"
                min={1}
                max={60}
                required
                defaultValue={contract?.advanceCapMonths ?? 12}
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
          <Field
            label="Renewals kept after the contract ends"
            hint="Years served and percent kept, such as 0: 0, 5: 50, 10: 100. Leave empty to keep everything."
          >
            <input
              name="vesting"
              pattern="\s*(\d+\s*:\s*\d+(\.\d+)?\s*(,|$)\s*)*"
              title="Such as 0: 0, 5: 50, 10: 100"
              defaultValue={(contract?.vesting ?? [])
                .map((step) => `${step.years}: ${step.pct}`)
                .join(', ')}
            />
          </Field>
          <label className="check">
            <input
              type="checkbox"
              name="vestingLostForCause"
              defaultChecked={contract?.vestingLostForCause ?? true}
            />
            They keep nothing if the contract ends for cause
          </label>
          <ContractEffect path={path} />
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
              <input name="state" maxLength={2} required defaultValue={opened.state} />
            </Field>
            <AuthoritySelect line={opened.line} />
          </div>
          <label className="check">
            <input type="checkbox" name="draft" />
            Prepare it only. I will send it later from State filings.
          </label>
        </FormDrawer>
      );
    case 'authority':
      return (
        <FormDrawer
          title="Approve a state and line"
          button="Approve"
          close={close}
          save={async (form) => {
            await post(`${path}/authority`, {
              state: form.state(),
              productLine: form.text('productLine'),
            });
            return 'Approved. The appointment is filed if the state needs it first.';
          }}
        >
          <div className="form-grid">
            <Field label="State">
              <input name="state" maxLength={2} required defaultValue={opened.state} />
            </Field>
            <Field label="Product line">
              <select name="productLine" defaultValue={opened.line}>
                {Object.entries(LINE_NAMES).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </FormDrawer>
      );
    case 'training':
      return (
        <FormDrawer
          title="Add training you have checked"
          button="Add training"
          close={close}
          save={async (form) => {
            await post(`${path}/training`, {
              course: form.text('course'),
              provider: form.text('provider'),
              completedOn: form.text('completedOn'),
            });
            return 'Training added. Commission that waited for it is released.';
          }}
        >
          <Field label="Course" hint="Use the name in the training rule.">
            <input name="course" required minLength={2} defaultValue={missingCourse(producer)} />
          </Field>
          <div className="form-grid">
            <Field label="Provider">
              <input name="provider" required minLength={2} />
            </Field>
            <Field label="Completed on">
              <input name="completedOn" type="date" required max={today} />
            </Field>
          </div>
        </FormDrawer>
      );
    case 'ending':
      return <EndingDrawer producer={producer} close={close} />;
    case 'transfer':
      return <TransferDrawer producer={producer} close={close} />;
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
    case 'identity':
      return <IdentityDrawer id={producer.id} person={producer} close={close} />;
    case 'tax':
      return (
        <FormDrawer
          title="Tax treatment"
          button="Save"
          close={close}
          save={async (form) => {
            await api('PUT', `${path}/tax`, {
              treatment: form.text('treatment'),
              reason: form.text('reason'),
            });
            return 'Tax treatment saved. It applies from the next payment run.';
          }}
        >
          <p>Your tax adviser decides this. Payments already made stay as they are.</p>
          <Field label="Treatment">
            <select name="treatment" defaultValue={producer.taxTreatment}>
              {Object.entries(TAX_NAMES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Reason">
            <textarea name="reason" rows={2} required minLength={3} />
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
