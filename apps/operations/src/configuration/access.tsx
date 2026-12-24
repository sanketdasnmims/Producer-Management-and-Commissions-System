import {
  CheckedForm,
  ConfirmButton,
  Drawer,
  Field,
  Load,
  Page,
  Problem,
  Section,
  Table,
  Tag,
  post,
  showDate,
  useAct,
  useSession,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Sim } from '../preview/parts.js';

interface Colleague {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly seesSensitive: boolean;
}

const NewPersonDrawer = ({ close }: { readonly close: () => void }) => {
  const client = useQueryClient();
  const add = useMutation({
    mutationFn: (form: FormData) =>
      post<{ demoPath: string | null }>('/colleagues', Object.fromEntries(form)),
    onSuccess: () => client.invalidateQueries({ queryKey: ['/colleagues'] }),
  });
  return (
    <Drawer title="Add a person to Operations" close={close}>
      {add.data ? (
        <div className="note accent stack tight">
          <p>They are added. We emailed a link to choose a password. A work account also works.</p>
          {add.data.demoPath ? (
            <p>
              This demo sends no email. <a href={add.data.demoPath}>Open their link</a>
            </p>
          ) : null}
        </div>
      ) : (
        <CheckedForm submit={(form) => add.mutate(form)}>
          <Field label="Name" name="name">
            <input name="name" required minLength={2} />
          </Field>
          <Field label="Work email" name="email">
            <input name="email" type="email" required title="Enter a full email address." />
          </Field>
          <Problem error={add.error} />
          <div>
            <button className="button main" disabled={add.isPending}>
              Add them
            </button>
          </div>
        </CheckedForm>
      )}
    </Drawer>
  );
};

export const AccessPage = () => {
  const session = useSession();
  const [adding, setAdding] = useState(false);
  const act = useAct();
  return (
    <Page
      title="People and access"
      lead="Who works in Operations, and who may open W-9s, tax IDs, voided checks and background findings."
      actions={
        session.seesSensitive ? (
          <button type="button" className="button main" onClick={() => setAdding(true)}>
            Add a person
          </button>
        ) : null
      }
    >
      <Problem error={act.error} />
      <Load<Colleague[]> path="/colleagues">
        {(people) => (
          <Table
            label="People"
            empty="No one yet."
            rows={people}
            rowKey={(person) => person.id}
            columns={[
              { name: 'Name', show: (person) => person.name },
              { name: 'Email', show: (person) => person.email },
              {
                name: 'Sensitive records',
                show: (person) => (
                  <Tag tone={person.seesSensitive ? 'good' : 'plain'}>
                    {person.seesSensitive ? 'Can open them' : 'Cannot open them'}
                  </Tag>
                ),
              },
              {
                name: 'Action',
                show: (person) =>
                  person.name === session.name ? (
                    <span className="quiet">Someone else changes yours</span>
                  ) : session.seesSensitive ? (
                    <button
                      type="button"
                      className="link-button"
                      disabled={act.isPending}
                      onClick={() =>
                        act.mutate({
                          method: 'PUT',
                          path: `/colleagues/${person.id}/sensitive`,
                          body: { allow: !person.seesSensitive },
                          said: 'Access changed',
                        })
                      }
                    >
                      {person.seesSensitive ? 'Take away' : 'Allow'}
                    </button>
                  ) : null,
              },
            ]}
          />
        )}
      </Load>
      <p className="quiet small">Every change here is in History.</p>
      {adding ? <NewPersonDrawer close={() => setAdding(false)} /> : null}
    </Page>
  );
};

interface ApiKey {
  readonly id: string;
  readonly name: string;
  readonly ending: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly lastUsedAt: string | null;
  readonly revokedAt: string | null;
}

const NewKeyDrawer = ({ close }: { readonly close: () => void }) => {
  const client = useQueryClient();
  const toast = useToast();
  const make = useMutation({
    mutationFn: (name: string) => post<{ key: string }>('/keys', { name }),
    onSuccess: () => client.invalidateQueries({ queryKey: ['/keys'] }),
  });
  const key = make.data?.key;
  return (
    <Drawer title="Connect a system" close={close}>
      {key ? (
        <div className="note accent stack tight">
          <p>
            <strong>Copy this key now.</strong> It is not shown again.
          </p>
          <p style={{ overflowWrap: 'anywhere' }}>{key}</p>
          <div>
            <button
              type="button"
              className="button"
              onClick={() =>
                void navigator.clipboard.writeText(key).then(() => toast('Key copied'))
              }
            >
              Copy key
            </button>
          </div>
        </div>
      ) : (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            const name = new FormData(event.currentTarget).get('name');
            if (typeof name === 'string') make.mutate(name);
          }}
        >
          <Field label="Name of the system" hint="Such as Policy administration.">
            <input name="name" required minLength={2} />
          </Field>
          <Problem error={make.error} />
          <div>
            <button className="button main" disabled={make.isPending}>
              Make a key
            </button>
          </div>
        </form>
      )}
    </Drawer>
  );
};

/** What each outside service would do, and who answers for it today. */
const SERVICES = [
  ['Producer licenses', 'Licenses, appointments and regulatory actions, such as NIPR'],
  ['State filings', 'Sends appointments, renewals and endings to the states'],
  ['Background and sanctions checks', 'Screens each applicant'],
  ['Bank accounts', 'Keeps full account numbers, so this system never does'],
  ['Training', 'Confirms courses by NPN, such as LIMRA and RegEd'],
  ['Business registry', 'Finds an agency’s registered name and address from its tax ID'],
  ['Email', 'Invitations, reminders and messages to producers'],
  ['Payments', 'Turns a paid run into a bank file'],
] as const;

export const ConnectionsPage = () => {
  const [adding, setAdding] = useState(false);
  const act = useAct();
  return (
    <Page
      title="Connections"
      actions={
        <button type="button" className="button main" onClick={() => setAdding(true)}>
          Connect a system
        </button>
      }
    >
      <Problem error={act.error} />
      <Section
        title="Systems that send us data"
        icon="data"
        about="Policy and billing systems use these keys"
        actions={
          <a className="button" href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
            API description
          </a>
        }
      >
        <Load<ApiKey[]> path="/keys">
          {(keys) => (
            <Table
              label="Keys"
              empty="No system is connected yet."
              rows={keys}
              rowKey={(key) => key.id}
              columns={[
                { name: 'System', show: (key) => key.name },
                { name: 'Key', show: (key) => `Ending ${key.ending}` },
                { name: 'Made by', show: (key) => `${key.createdBy}, ${showDate(key.createdAt)}` },
                { name: 'Last used', show: (key) => showDate(key.lastUsedAt) || 'Never' },
                {
                  name: 'Status',
                  show: (key) =>
                    key.revokedAt ? (
                      <Tag tone="plain">Switched off</Tag>
                    ) : (
                      <ConfirmButton
                        label="Switch off"
                        title={`Switch off the key of ${key.name}?`}
                        className="link-button"
                        busy={act.isPending}
                        act={() =>
                          act.mutate({
                            method: 'DELETE',
                            path: `/keys/${key.id}`,
                            said: 'Key switched off',
                          })
                        }
                      >
                        <p>
                          That system stops sending data at once. This cannot be undone. To connect
                          it again, make a new key.
                        </p>
                      </ConfirmButton>
                    ),
                },
              ]}
            />
          )}
        </Load>
      </Section>
      <Section title="Services we call" icon="gear">
        <ul className="rows">
          {SERVICES.map(([name, about]) => (
            <li key={name}>
              <div className="grow">
                <strong>{name}</strong>
                <p className="quiet small">{about}</p>
              </div>
              <Sim />
            </li>
          ))}
        </ul>
      </Section>
      {adding ? <NewKeyDrawer close={() => setAdding(false)} /> : null}
    </Page>
  );
};
