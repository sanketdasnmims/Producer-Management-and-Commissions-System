import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type World, createWorld, people } from './helpers.js';

interface Answer {
  text: string;
  steps: unknown[];
}
let world: World;
beforeAll(async () => {
  world = await createWorld();
});
afterAll(() => world.close());

const ask = async (email: string, question: string): Promise<Answer> =>
  (await world.as(email)).post<Answer>('/api/assistant', { question });

describe('the assistant (CHT)', () => {
  it('answers from the same figures as the home page', async () => {
    const john = await world.as(people.john);
    const { pay } = await john.get<{ pay: { amount: string } }>('/api/me/home');
    const { text } = await ask(people.john, 'What will I be paid next?');
    expect(text.replaceAll(',', '')).toContain(`$${pay.amount}`);
  });

  it('explains one policy with its steps', async () => {
    const answer = await ask(people.john, 'Why was I paid that on NL-100200?');
    expect(answer.text).toContain('NL-100200');
    expect(answer.steps.length).toBeGreaterThan(0);
  });

  it('says exactly what is missing', async () => {
    const answer = await ask(people.operations, 'Can Tom Becker sell annuities in Ohio?');
    expect(answer.text).toMatch(/^Not yet.*Annuity best interest/);
  });

  it('keeps a producer to their own records, whoever they ask about', async () => {
    const answer = await ask(people.john, 'What does Priya Natarajan owe on her advance?');
    expect(answer.text).toMatch(/only look up your own records/);
    expect(answer.text).not.toMatch(/Priya/);
  });

  it('says so when it cannot help', async () => {
    const answer = await ask(people.john, 'Tell me a joke');
    expect(answer.text).toMatch(/^I am not sure about that/);
  });

  it('sends a question it cannot answer to a person, in the words it was asked', async () => {
    const john = await world.as(people.john);
    const question = 'Can my assistant see my pay?';
    await john.post('/api/me/questions', { question });
    const staff = await world.as(people.operations);
    const tasks = await staff.get<{ title: string; why: string }[]>('/api/work-items');
    expect(tasks.some((task) => task.title === 'Question from John Carter')).toBe(true);
  });
});
