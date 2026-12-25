import type { OnboardingView, PortalSettings } from '@pmc/ui';
import type { ProductLine } from '@pmc/domain';

export interface Carrier {
  readonly tenant: { readonly name: string; readonly usesSampleData: boolean };
  readonly brand: PortalSettings['brand'];
  readonly intro: string;
  readonly support: PortalSettings['support'];
  readonly lines: ProductLine[];
}

export interface Answered {
  readonly key: string;
  readonly answer: boolean;
  readonly explanation: string;
  readonly details: { readonly on?: string; readonly state?: string; readonly outcome?: string };
}

/** Everything an applicant may see of their own application. */
export interface Application extends OnboardingView {
  readonly contact: Readonly<Record<string, string | null>>;
  /** What the license lookup returned, to fill in the form and say where it came from. */
  readonly found: Readonly<Record<string, string>>;
  readonly licenses: {
    readonly state: string;
    readonly authority: string;
    readonly expiresOn: string;
  }[];
  readonly questions: {
    readonly key: string;
    readonly text: string;
    readonly followUp: boolean;
  }[];
  readonly disclosures: Answered[];
  readonly answers: { readonly key: string; readonly question: string; readonly answer: string }[];
  readonly cover: {
    readonly carrier: string;
    readonly limit: string;
    readonly expiresOn: string;
  } | null;
  readonly contract: string;
  /** The last four digits. The rest is never sent back. */
  readonly taxIdEnding: string | null;
  readonly training: {
    readonly course: string;
    readonly provider: string;
    readonly completedOn: string;
    readonly verified: boolean;
    readonly source: string;
  }[];
  readonly terms: {
    readonly level: string;
    readonly advance: string;
    readonly upline: string | null;
    readonly plans: { readonly line: string; readonly plan: string | null }[];
  };
  readonly stages: {
    readonly key: string;
    readonly label: string;
    readonly at: string | null;
    readonly state: 'DONE' | 'CURRENT' | 'AHEAD';
  }[];
  readonly expectBy: string | null;
  readonly reviewDays: number;
  readonly outcome: { readonly state: string; readonly text: string }[];
  readonly hasSignIn: boolean;
  /** Set until the applicant says which of the two names is right. */
  /** The name the contract must be signed in: the applicant's, or an agency principal's. */
  readonly signer: string;
  readonly nameProblem: { readonly invited: string; readonly found: string } | null;
}
export type Step = Application['steps'][number];

/** Which product lines a license covers. */
export const LINES_FOR: Readonly<Record<string, readonly ProductLine[]>> = {
  LIFE: ['LIFE', 'ANNUITY'],
  HEALTH: ['GROUP'],
  PROPERTY_CASUALTY: ['PC'],
};
