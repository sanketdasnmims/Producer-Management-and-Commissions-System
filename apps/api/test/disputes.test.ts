import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, type World, createWorld, people } from './helpers.js';

interface Dispute {
  id: string;
  status: string;
  finding: string;
  proposedAmount: string | null;
  partyName: string;
  messages: { author: string; body: string; steps: unknown[] }[];
}

let world: World;
let sam: Client;
let analyst: Client;
beforeAll(async () => {
  world = await createWorld();
  sam = await world.as(people.sam);
  analyst = await world.as(people.analyst);
});
afterAll(() => world.close());

const samLine = async (): Promise<string> => {
  const lines =
    await sam.get<{ id: string; kind: string; status: string; policyNumber: string }[]>(
      '/api/me/lines',
    );
  return lines.find((line) => line.kind === 'COMMISSION' && line.policyNumber === 'NL-100200')!.id;
};

describe('disputes (DSP)', () => {
  it('explains a correct payment step by step, straight away', async () => {
    const dispute = await sam.post<Dispute>('/api/me/disputes', {
      lineId: await samLine(),
      question: 'Is this right?',
    });
    expect(dispute).toMatchObject({ status: 'ANSWERED', finding: 'PAY_RIGHT' });
    expect(dispute.messages[1]).toMatchObject({ author: 'AI', body: /it is right: \$3,840\.00/ });
    expect(dispute.messages[1]!.steps.length).toBeGreaterThan(2);
  });

  it('hands over when the producer is not satisfied, and to nobody twice', async () => {
    const dispute = await sam.post<Dispute>('/api/me/disputes', {
      lineId: await samLine(),
      question: 'Is this right?',
    });
    const again = await sam.post<Dispute>(`/api/me/disputes/${dispute.id}/reply`, {
      body: 'I still think it is wrong',
    });
    expect(again.status).toBe('WITH_PERSON');
    await sam.post(`/api/me/disputes/${dispute.id}/reply`, { body: 'Any news?' });
    const items = await analyst.get<{ subjectId: string }[]>('/api/work-items');
    expect(items.filter((item) => item.subjectId === dispute.id)).toHaveLength(1);
  });

  it('goes straight to a person when asked, or when the topic is legal', async () => {
    for (const question of ['I want to talk to a person', 'My lawyer will hear about this']) {
      const dispute = await sam.post<Dispute>('/api/me/disputes', {
        lineId: await samLine(),
        question,
      });
      expect(dispute).toMatchObject({ status: 'WITH_PERSON', finding: 'NEEDS_PERSON' });
    }
  });

  it('finds a real mistake, and a person posts the exact correction', async () => {
    const all = await analyst.get<Dispute[]>('/api/disputes');
    const maya = all.find((item) => item.partyName === 'Maya Chen')!;
    expect(maya).toMatchObject({ finding: 'PAY_WRONG', proposedAmount: '184.50' });
    await analyst.post(`/api/disputes/${maya.id}/resolve`, {
      reply: 'You were right. It is fixed.',
      amount: maya.proposedAmount,
    });
    const closed = await analyst.get<Dispute & { lineId: string }>(`/api/disputes/${maya.id}`);
    expect(closed.status).toBe('CLOSED');
    const replay = await analyst.get<{ expected: string; posted: string }>(
      `/api/lines/${closed.lineId}/replay`,
    );
    expect(replay.posted).toBe(replay.expected);
  });

  it("refuses a question about someone else's line", async () => {
    const john = await world.as(people.john);
    const response = await john.send('POST', '/api/me/disputes', {
      lineId: await samLine(),
      question: 'What is this?',
    });
    expect(response.status).toBe(404);
  });
});
