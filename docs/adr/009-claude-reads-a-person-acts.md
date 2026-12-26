# ADR-009: Claude reads and prepares, a person acts

**Decision.** With a key, Claude answers open questions and works tasks through a fixed list of lookups. Each lookup runs as the person asking, for their carrier only, in a transaction the database keeps read-only. A producer's lookups have no way to name anyone else.

- **Answers.** Claude writes them in its own words. Every amount, percentage, date and policy number must be in a lookup result, or come from the exact calculator, which only takes figures from results. An answer that fails is sent back twice, then dropped, and the built-in rules answer. Links come from the lookups, never from Claude.
- **Ranking.** Fixed rules score open work: 40 parts urgency, 35 money, 25 difficulty. The same facts give the same order with or without Claude.
- **Tasks.** The server finds the cause and prepares the steps from a fixed list. Each is an ordinary request to an ordinary endpoint. Claude can choose among them, explain them and draft a message. It cannot make up a step. Nothing is sent before a person presses the button, and History says the agent did it in that person's name.

**Never prepared as a step:** decisions about a person, payees, what someone owes, approving anything, releasing payments, and answers to legal questions. The facts are laid out, and a person goes on.

**Never sent in a lookup:** customer names, contact details, birth dates, tax and bank numbers, background findings, and the names of people under a restricted check. Record ids are swapped for short codes.

**Why.** This replaces the earlier rule that a model only sorts questions and never writes the answer. That rule was safe, but left most questions unanswered. Checking every figure keeps the part that mattered.

**What it does not catch.** The check proves that a figure exists in the records, not that the sentence around it is right. Links to the records stay under each answer for that reason. A name or a word such as "cleared" is not checked. The text of a question or a message a producer typed is sent as they typed it.

**Cost.** One question takes two to six calls and may take up to a minute. Newer models refuse to be forced to use a tool, so the tool is asked for and the result is checked.
