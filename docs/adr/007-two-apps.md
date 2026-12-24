# ADR-007: Two apps, each with two views

**Decision.** The Producer portal and Operations are separate web apps with their own builds, addresses and sign-in cookies. They share one API and one kit of screen parts, `packages/ui`. Each has a **Configuration** view and a **Production preview** view.

- In Operations, Configuration holds plans, rates and rules. Production preview is the day-to-day system.
- In the portal, Configuration holds the look, pages, home layout, onboarding steps and statement. Production preview is the portal as any producer sees it.
- Producers and agencies see neither view. They get the published portal.

**Why.** The two audiences share no screens, and a carrier may want to host or style one without touching the other.

**How the portal preview stays honest.** It runs the real portal in a window, with the settings being edited and a chosen producer's records. The server only allows reading while it is used this way.

**Two roles.** `PRODUCER` and `OPERATIONS`. Finer rights were removed at the owner's request. One control remains because it protects money: the person who prepares a payment run cannot approve it.
