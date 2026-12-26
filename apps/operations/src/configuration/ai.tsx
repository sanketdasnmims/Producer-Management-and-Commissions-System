import {
  CheckedForm,
  ConfirmButton,
  Field,
  Load,
  Page,
  Pills,
  Problem,
  Section,
  Tag,
  api,
  showDate,
  useAct,
  useSession,
  useToast,
} from '@pmc/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

interface Service {
  readonly key: string;
  readonly name: string;
  readonly company: string;
  readonly keyPage: string;
  readonly models: { readonly id: string; readonly label: string }[];
  readonly regions: { readonly id: string; readonly label: string }[];
  readonly readsFiles: boolean;
  readonly caution: string | null;
}
interface Connection {
  readonly provider: string;
  /** Empty means the model in the server's settings. */
  readonly model: string;
  readonly region: string;
  readonly workspace: string;
  readonly ending: string;
  readonly addedBy: string;
  readonly addedAt: string;
  readonly problem: string;
  readonly problemAt: string | null;
}

/** One form for every service. It is tried before anything is saved. */
const Connect = ({
  services,
  connection,
  chosen,
  choose,
}: {
  readonly services: readonly Service[];
  readonly connection: Connection | null;
  readonly chosen: string;
  readonly choose: (key: string) => void;
}) => {
  const client = useQueryClient();
  const toast = useToast();
  // A new form after each save, so the key does not stay on the screen.
  const [round, setRound] = useState(0);
  const service = services.find((item) => item.key === chosen) ?? services[0];
  const save = useMutation({
    mutationFn: (form: FormData) =>
      api('PUT', '/ai-connection', { provider: chosen, ...Object.fromEntries(form) }),
    onSuccess: async () => {
      setRound(round + 1);
      toast(`${service?.name ?? 'AI'} is connected`);
      await client.invalidateQueries();
    },
  });
  if (!service) return null;
  const same = connection?.provider === service.key ? connection : null;
  return (
    <Section
      title={connection ? 'Change the service, model or key' : 'Connect a service'}
      icon="gear"
      about={`${service.company} bills your own account for what is used.`}
    >
      <Pills
        label="AI service"
        value={service.key}
        choose={(key) => {
          save.reset();
          choose(key);
        }}
        options={services.map((item) => ({ key: item.key, label: item.name }))}
      />
      {service.caution ? <p className="note hold">{service.caution}</p> : null}
      <CheckedForm key={`${service.key}${round}`} submit={(form) => save.mutate(form)}>
        <Field label="Model" name="model">
          <select name="model" defaultValue={same?.model || service.models[0]?.id}>
            {service.models.map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}
              </option>
            ))}
          </select>
        </Field>
        {service.regions.length > 0 ? (
          <div className="form-grid">
            <Field
              label="Region"
              name="region"
              hint="A key works only in the region it was made in."
            >
              <select name="region" defaultValue={same?.region || service.regions[0]?.id}>
                {service.regions.map((region) => (
                  <option key={region.id} value={region.id}>
                    {region.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Workspace ID" name="workspace" hint="Shown in Model Studio.">
              <input
                name="workspace"
                required
                autoComplete="off"
                spellCheck={false}
                defaultValue={same?.workspace}
              />
            </Field>
          </div>
        ) : null}
        <Field
          label={`${service.company} API key`}
          name="key"
          hint={
            same
              ? `Leave it empty to keep the key ending ${same.ending}.`
              : 'It is tried first, then kept sealed. It is never shown again.'
          }
        >
          <input
            name="key"
            type="password"
            required={!same}
            autoComplete="off"
            spellCheck={false}
            placeholder={service.key === 'CLAUDE' ? 'sk-ant-' : 'sk-'}
          />
        </Field>
        <p className="quiet small">
          Make a key at{' '}
          <a href={`https://${service.keyPage}`} target="_blank" rel="noreferrer">
            {service.keyPage}
          </a>
          .
        </p>
        <Problem error={save.error} />
        <div>
          <button className="button main" disabled={save.isPending}>
            {save.isPending ? 'Trying it' : same ? 'Save' : 'Connect'}
          </button>
        </div>
      </CheckedForm>
    </Section>
  );
};

/** The carrier's own key for an AI service. It is tried before it is saved, and never shown again. */
export const AiPage = () => {
  const [picked, setPicked] = useState<string | null>(null);
  const { seesSensitive } = useSession();
  const act = useAct();
  return (
    <Page
      title="AI"
      lead="Connect Claude, DeepSeek or Qwen with your own key. Without one, the assistants use built-in rules."
    >
      <Load<{ connection: Connection | null; onServer: boolean }> path="/ai-connection">
        {({ connection, onServer }) => (
          <Load<Service[]> path="/ai-services">
            {(services) => {
              const inUse = connection?.provider ?? 'CLAUDE';
              const now = services.find((item) => item.key === inUse);
              // What is sent depends on the service being looked at, before a key is added.
              const chosen = picked ?? inUse;
              const shown = services.find((item) => item.key === chosen);
              return (
                <>
                  <Section
                    title={connection || onServer ? (now?.name ?? 'AI') : 'AI service'}
                    icon="spark"
                  >
                    <div className="row between">
                      <span className="row">
                        <Tag
                          tone={
                            connection?.problem ? 'bad' : connection || onServer ? 'good' : 'plain'
                          }
                        >
                          {connection?.problem
                            ? 'Not working'
                            : connection || onServer
                              ? 'Connected'
                              : 'Not connected'}
                        </Tag>
                        {connection
                          ? `${now?.models.find((item) => item.id === connection.model)?.label ?? 'The model set on the server'}. Key ending ${connection.ending}, added by ${connection.addedBy} on ${showDate(connection.addedAt)}.`
                          : onServer
                            ? 'With a key set on the server.'
                            : 'Add a key below.'}
                      </span>
                      {connection && seesSensitive ? (
                        <ConfirmButton
                          label="Remove key"
                          title="Remove this key?"
                          className="button"
                          busy={act.isPending}
                          act={() =>
                            act.mutate({
                              method: 'DELETE',
                              path: '/ai-connection',
                              said: 'Key removed',
                            })
                          }
                        >
                          <p>
                            The assistants go back to{' '}
                            {onServer ? 'the key on the server' : 'built-in rules'}.
                          </p>
                        </ConfirmButton>
                      ) : null}
                    </div>
                    {connection?.problem ? (
                      <p className="note debit">
                        {connection.problem} Until then, built-in rules answer.
                      </p>
                    ) : null}
                    <Problem error={act.error} />
                  </Section>
                  {seesSensitive ? (
                    <Connect
                      services={services}
                      connection={connection}
                      chosen={chosen}
                      choose={setPicked}
                    />
                  ) : (
                    <p className="note">
                      Someone with access to sensitive records can change this.
                    </p>
                  )}
                  <Section
                    title={`What is sent to ${shown?.company ?? 'the service'}`}
                    icon="shield"
                  >
                    <ul className="stack tight">
                      <li>Questions typed to the assistants, in the portal and here.</li>
                      <li>
                        The records needed to answer: names of producers, policies, premium, pay,
                        licenses and tasks. A producer’s question only ever reads their own.
                      </li>
                      <li>For a task: its facts, and the steps that can be taken.</li>
                      <li>
                        For a settings change: your plans, rates, products and producer names.
                      </li>
                      <li>
                        {shown?.readsFiles
                          ? 'Documents people add, such as W-9s, voided checks, certificates and applications. These hold tax and bank numbers.'
                          : 'No documents. W-9s, voided checks, certificates and applications are read inside the server.'}
                      </li>
                    </ul>
                    <p className="quiet small">
                      Answers and tasks leave out customer names, addresses, emails, phone numbers,
                      birth dates, tax and bank numbers and background findings. The AI can only
                      read. A figure it writes must be in your records, or the answer is not shown.
                      Every change waits for a person.
                    </p>
                  </Section>
                </>
              );
            }}
          </Load>
        )}
      </Load>
    </Page>
  );
};
