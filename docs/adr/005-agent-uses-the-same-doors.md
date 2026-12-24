# ADR-005: The agent uses the same doors as a person

**Decision.** The configuration agent has no private API. It plans typed steps, performs them on the visible screen, and every step goes through the same endpoint, validation, permission check and change set as a manual edit. The user sets its autonomy, up to going live without another question.

**Why.** A second path would need a second set of controls. This way the agent cannot do anything its user cannot (AGT-13), every action is logged and undoable (AGT-12), and the user can watch and stop it (AGT-6, AGT-7).

**Never available as tools** (AGT-14): releasing payments, changing bank details, granting rights, altering the audit log.

**Cost.** A setting needs a typed step before the agent can change it. New screens should ship with theirs.
