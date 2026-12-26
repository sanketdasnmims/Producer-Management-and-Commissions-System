# ADR-010: A carrier chooses its AI service

**Decision.** A carrier can connect Claude, DeepSeek or Qwen with its own key. DeepSeek and Alibaba Cloud Model Studio both document an address that takes Anthropic's kind of call, so one client serves all three. Everything in [ADR-009](009-claude-reads-a-person-acts.md) that says Claude holds for each of them: the same lookups, the same check of every figure, the same fixed steps.

- **Fixed addresses.** Services, addresses and models are a list in the code. A carrier cannot type an address, so a key or a record cannot be sent anywhere else. Qwen's address holds the region and workspace ID, which may only be one plain word.
- **A key goes only to its own service.** Changing the model or region can keep the saved key. Changing the service always needs a new one.
- **Files.** Only Claude is sent files. DeepSeek does not take PDFs in this form, and neither service has been proven on W-9s or checks, so files are read inside the server ([ADR-008](008-read-documents-inside.md)).
- **Small differences.** Prompt caching marks are sent only to Anthropic. Each problem is written in the text of a result, because DeepSeek ignores the mark that says a lookup failed.

**Not proven.** No service has been tried with a real key. How well each one answers is not known. Model names change, and a retired one shows as a problem on the page.

**For the carrier to decide.** DeepSeek and Alibaba Cloud are companies in China. The page says so before a key is added.
