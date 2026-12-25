import { writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Answer, partsOf, respond, together, understand } from '../src/ai/assistant.js';
import type { Ctx } from '../src/modules/context.js';
import { TODAY, type World, createWorld, people } from './helpers.js';

/** The answer must be a "not sure" that offers a person, and nothing else (FIX-51). */
const PERSON = 'a person';

/** Questions as producers type them, with what the answer has to say. */
const QUESTIONS: readonly (readonly [string, RegExp | typeof PERSON])[] = [
  // The contract
  ['What rate am I paid in year 2?', /^In policy year 2 you are paid 5%/],
  ['What happens to my commission if a policy ends early?', /^Commission already paid can be/],
  ['Who is my upline?', /^Your upline is/],
  ['whats the commission on term life', /80% in policy year 1/],
  ['How much commission do I get on renewals?', /year 2 you are paid 5%/],
  ['does my commission go down after the first year?', /80% in policy year 1, 5% in policy year 2/],
  ['What percentage do I get in Florida?', /80%.*No separate rate is set for FL/],
  ['Tell me about my commission schedule', /80% in policy year 1/],
  ['What is my commission level?', /^Your commission level is Producer/],
  ['What is my level and who is my upline?', /level is Producer[\s\S]*Your upline is/],
  ['Do you advance commission, and how many months?', /up to 9 months/],
  ['What is the most I can be advanced?', /no dollar limit/],
  [
    'What happens to an advance if the policy lapses?',
    /^If a policy ends before.*you owe the rest/,
  ],
  [
    'What happens to my renewals if I leave?',
    /^(If your contract ends|Your contract has no vesting)/,
  ],
  [
    'If I get fired do I keep my renewals?',
    /^(If your contract ends|Your contract has no vesting)/,
  ],
  ['Do you pay on written or collected premium?', /premium as it is collected/],
  ['Is commission paid monthly or weekly?', /^Payments are made every month/],
  ["What's the minimum payment amount?", /^Less than \$25\.00 waits/],
  [
    'my client surrendered his whole life policy after 8 months, what do I owe',
    /lasts 8 months: 50% of the commission/,
  ],
  [
    'What happens if my client returns the policy in the free look period?',
    /free-look period, all/,
  ],
  // Pay
  [
    'When is my next payment and how much is it?',
    /ready for the payment around.*before the run\.$/,
  ],
  ['how much commission will i get next friday', /ready for the payment around/],
  ['when did you last pay me', /^The last payment was/],
  ['How much have I been paid this year?', /has been paid so far in 2026/],
  ['what did I earn in August', /for August/],
  ['How much do I still owe on my advances?', /^You (still owe|have no advance)/],
  ['Do I still have a balance?', /^You (still owe|have no advance)/],
  ['How was my pay on NL-100200 worked out?', /NL-100200.*how it was worked out/],
  // Business
  ['Is policy NL-100200 still active?', /^NL-100200 is in force/],
  ['I want to know my split on NL-100200', /Your share is \d+%/],
  ['How many policies do I have in force?', /^You have \d+ policies in force/],
  ['Which of my policies lapsed this year?', /^(None in|\d+ in) 2026/],
  ['How much premium have I written this year?', /^You sold \$/],
  ['What would I earn on Term 20 with $2,400 of premium in TX?', /^An estimate, not a promise/],
  // Where they can sell
  ['Can I sell annuities in Ohio?', /^Not yet\. For Annuities in OH/],
  ['Can I write P&C business in Florida?', /P&C|Property/],
  ['Am I appointed in Texas?', /TX: active/],
  ['When will my Ohio appointment renew?', /OH appointment/],
  ['i need to renew my florida license, when is it due', /FL license/],
  ['How many continuing education hours do I still need?', /more hours by/],
  ['what training am I missing for annuities', /Annuity best interest/],
  // Bonus
  ['How close am I to the next bonus level?', /^You are at Silver/],
  ['how many more policies until platinum', /^Platinum in Life leaders 2026 needs/],
  ['How does the bonus work?', /runs from/],
  // A comparison, a ranking, a period or a second topic is part of the question (FIX-51)
  ['Did I sell more this year than last year?', PERSON],
  ['Are my sales up compared to last year?', PERSON],
  ['Am I selling as much as last year?', PERSON],
  ['How does this month compare with last month for sales?', PERSON],
  ['What was my biggest commission last month?', PERSON],
  ['Which policy paid me the most?', PERSON],
  ['What is the largest payment I ever got?', PERSON],
  ['What was my smallest check last year?', PERSON],
  ['How many policies did I sell last month?', /in November 2026, on \d+ polic/],
  ['How many policies have I written in October?', /in October 2026, on \d+ polic/],
  ['How much premium did I sell last quarter?', /from July to September 2026, on \d+ polic/],
  ['How many sales did I do last year?', /in 2025, on \d+ polic/],
  ['How many policies did I sell in Texas this year?', /in TX in 2026 so far, on \d+ polic/],
  ['How many policies did I sell since my birthday?', /^I can add up sales for a month/],
  ['How many life policies do I have in Texas?', /^You have \d+ life policies in TX in force/],
  ['Do I lose my bonus if policies lapse?', PERSON],
  ['Will a cancelled policy hurt my bonus?', PERSON],
  ['Do chargebacks count against my bonus?', PERSON],
  ['What happens to my Gold level when a client surrenders?', PERSON],
  ['When do I get paid on a Term 20 sale, all at once or over time?', PERSON],
  ['How soon do I get paid after a sale?', PERSON],
  ['When does the commission on a new policy come in?', PERSON],
  ['Is commission on Whole Life 10 paid as a lump sum or spread out?', PERSON],
  ['What was I paid last month?', /^\$[\d,.]+ was paid for November 2026/],
  ['What was I paid last year?', /(was paid for|found no payment for) 2025/],
  ['What was my commission rate last year?', PERSON],
  ['How much was I paid for annuities this year?', PERSON],
  ['Which states did I sell in last year?', PERSON],
  ['How much did my team sell this year?', PERSON],
  ['Is my pay lower because of a chargeback?', PERSON],
  ['Do I lose my license if I miss training?', PERSON],
  ['Will I get paid more next year?', PERSON],
  ['Do I lose commission if a policy lapses?', /^Commission already paid can be/],
  ['How many annuities did I sell this year?', /on \d+ annuity polic/],
  ['how much did i sell', /^You sold .* in 2026 so far/],
  ['When do I get paid?', /ready for the payment around/],
  ['How many policies did I sell in March and April?', /^I can add up sales for a month/],
  ['When does my Term 20 commission start?', PERSON],
  // And these keep the answers they had
  ['Which states can I sell life insurance in?', /^You are cleared for Life in/],
  ['Can I sell life in California?', /CA/],
  ['What rate do I get in year 3?', /^In policy year 3 you are paid 5%/],
  ['What happens to my commission if the client dies?', /^Nothing is taken back after a death/],
  // How to
  ['How do I change my bank account?', /^Open My details/],
  ['Can you send me a copy of my contract?', /^Open My contract/],
  // Nothing in the app answers these, and a near miss would be wrong
  ['How much does John Carter make?', /only look up your own records/],
  ["What is my upline's override?", /only look up your own records/],
  ['Will I get a 1099 this year?', PERSON],
  ['Are you withholding anything from my pay?', PERSON],
  ['How is persistency calculated?', PERSON],
  ["what's the difference between heaped and level commission", PERSON],
  ['what happens if I miss my continuing education', PERSON],
  ['How long does it take to get paid after I submit a policy?', PERSON],
  ['Why was commission taken back from me?', PERSON],
  ['When does my anti-money laundering training expire?', PERSON],
  ['Can my assistant log in to see my pay?', PERSON],
  ['Do I get a commission on policies my team sells?', PERSON],
  ['why is my check less than last month', PERSON],
  ['Tell me a joke', PERSON],
];

let world: World;
let answers: Answer[];
beforeAll(async () => {
  world = await createWorld();
  const [me] = await world.db.system((tx) =>
    tx.query<{ id: string; name: string; partyId: string; tenantId: string }>(
      'SELECT id, name, party_id AS "partyId", tenant_id AS "tenantId" FROM app_user WHERE email = $1',
      [people.sam],
    ),
  );
  if (!me) throw new Error('Sam Rivera is missing.');
  answers = await world.db.tenant(me.tenantId, async (tx) => {
    const ctx = {
      tx,
      today: TODAY,
      via: 'UI',
      actor: { id: me.id, name: me.name, partyId: me.partyId, role: 'PRODUCER' },
    } as unknown as Ctx;
    const all: Answer[] = [];
    for (const [text] of QUESTIONS) {
      const parts: Answer[] = [];
      for (const part of partsOf(text))
        parts.push(await respond(ctx, await understand(part, null)));
      all.push(together(parts));
    }
    return all;
  });
}, 120_000);
afterAll(() => world.close());

describe('the assistant answers the question that was asked (FIX-51)', () => {
  it.each(QUESTIONS.map(([text, expected], index) => ({ text, expected, index })))(
    '$text',
    ({ expected, index }) => {
      const answer = answers[index];
      if (expected === PERSON) {
        expect(answer).toMatchObject({ offerPerson: true, quote: null });
        expect(answer?.text).toMatch(/not sure/);
      } else expect(answer?.text).toMatch(expected);
    },
  );

  it('shows the contract term behind every rate', () => {
    expect(answers[0]?.quote).toMatch(/policy year 2 and later: 5%/);
  });

  it('writes the sheet a person checks, when asked to', () => {
    if (!process.env['WRITE_SHEET']) return;
    const cell = (text: string): string => text.replaceAll('\n', '<br>').replaceAll('|', '\\|');
    writeFileSync(
      new URL('../../../docs/ASSISTANT_QUESTIONS.md', import.meta.url),
      `# Portal assistant: questions and answers to check

Made by \`WRITE_SHEET=1 npx vitest run apps/api/test/assistant-questions.test.ts\`, as Sam Rivera in the demo data, without an AI model connected.
Someone who knows the contract reads each row and fills in the last column. **No person has checked it yet.**

| Question | Answer | Term shown | Offers a person | Right? (you fill in) |
| --- | --- | --- | --- | --- |
${QUESTIONS.map(([text], index) => {
  const answer = answers[index];
  return `| ${cell(text)} | ${cell(answer?.text ?? '')} | ${cell(answer?.quote ?? '')} | ${answer?.offerPerson ? 'Yes' : ''} | |`;
}).join('\n')}
`,
    );
  });
});
