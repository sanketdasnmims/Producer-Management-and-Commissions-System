import type { CourseTaken, EducationState } from './education.js';
import type { ExtraContact } from './contacts.js';
import type {
  EligibilityResult,
  ProductLine,
  ProgramLevel,
  ProgramOutcome,
  TraceStep,
} from '@pmc/domain';

/** What the API returns. Amounts are strings, so nothing is rounded on the way (ADR-002). */
export interface Session {
  readonly id: string;
  /** What the carrier calls each commission level, by its code. */
  readonly levels: Readonly<Record<string, string>>;
  /** For a producer: ACTIVE, or TERMINATED once the contract has ended. */
  readonly partyStatus: string | null;
  readonly partyKind: 'PERSON' | 'BUSINESS' | null;
  readonly name: string;
  readonly partyId: string | null;
  readonly role: 'PRODUCER' | 'OPERATIONS';
  readonly roleLabel: string;
  /** May open W-9s, voided checks and background findings. */
  readonly seesSensitive: boolean;
  readonly tenant: {
    readonly name: string;
    readonly slug: string;
    readonly brandColor: string;
    /** A picture as a data address, or empty. */
    readonly logo: string;
    readonly usesSampleData: boolean;
  };
  readonly today: string;
  readonly aiModel: boolean;
  /** The connected AI service, such as Claude. */
  readonly aiName: string;
}

export interface ClearanceCell extends EligibilityResult {
  readonly state: string;
  readonly productLine: ProductLine;
  /** Null when nobody asked to sell there. */
  readonly authority: 'APPROVED' | 'REQUESTED' | 'DECLINED' | 'ENDED' | null;
}

export interface Line {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly policyId: string | null;
  readonly policyNumber: string | null;
  readonly product: string | null;
  readonly sellerName: string | null;
  readonly kind: string;
  readonly status: string;
  readonly amount: string;
  readonly earnedOn: string;
  readonly holdReason: string | null;
  readonly runId: string | null;
  readonly trace: TraceStep[];
}

export interface Payment {
  readonly id: string;
  readonly runId: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly periodEnd: string;
  readonly openingBalance: string;
  readonly activity: string;
  readonly paid: string;
  readonly withheld: string;
  readonly closingBalance: string;
  readonly holdReason: string | null;
  readonly unusual?: string | null;
  readonly breakdown: Record<string, number>;
  /** Where the money went. */
  readonly parts: { readonly holder: string; readonly ending: string; readonly amount: string }[];
}

export interface Run {
  readonly id: string;
  readonly frequency: string;
  readonly periodEnd: string;
  readonly status: 'PREPARED' | 'APPROVED' | 'PAID';
  readonly preparedBy: string;
  readonly preparedById: string;
  readonly approvedBy: string | null;
  readonly people: number;
  readonly paid: string;
  readonly held: number;
  readonly unusual: number;
}

export interface Advance {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly policyNumber: string;
  readonly policyStatus: string;
  readonly advanced: string;
  readonly repaid: string;
  readonly recovered: string;
  readonly balance: string;
  readonly recoveryPct: string;
  readonly pausedUntil: string | null;
  /** At most this much from each payment, when the debt is spread out. */
  readonly perRun: string | null;
  /** True once premium on the policy can no longer earn it back. */
  readonly fromOtherPay: boolean;
  readonly waiting: {
    readonly id: string;
    readonly asked: string;
    readonly askedBy: string;
  } | null;
}

export interface Policy {
  readonly id: string;
  readonly number: string;
  readonly product: string;
  readonly productLine: ProductLine;
  readonly state: string;
  readonly customer: string;
  readonly status: string;
  readonly endReason: string | null;
  readonly saleDate: string;
  readonly annualPremium: string;
  readonly sellers: { readonly name: string; readonly pct: number; readonly plan: string }[];
}

export interface Dispute {
  readonly id: string;
  readonly number: number;
  readonly partyId: string;
  readonly partyName: string;
  readonly lineId: string | null;
  readonly policyNumber: string | null;
  readonly status: 'ANSWERED' | 'WITH_PERSON' | 'CLOSED';
  readonly finding: string;
  readonly proposedAmount: string | null;
  readonly createdAt: string;
  readonly messages: {
    readonly author: 'PRODUCER' | 'AI' | 'PERSON';
    readonly authorName: string;
    readonly body: string;
    readonly steps: TraceStep[];
  }[];
}

export interface Program {
  readonly id: string;
  readonly name: string;
  readonly productLine: ProductLine | null;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly finalizedOn: string | null;
  readonly paySchedule: 'ONCE' | 'MONTHLY' | 'QUARTERLY';
  readonly finalAfterDays: number;
  readonly paidThrough: string | null;
  readonly filters: {
    readonly levels: string[];
    readonly states: string[];
    readonly productCodes: string[];
    readonly npns: string[];
  };
}

export interface Standing extends Omit<ProgramOutcome, 'payout'> {
  readonly program: Program;
  readonly partyId: string;
  readonly partyName: string;
  readonly premium: string;
  readonly payout: string;
  readonly paidSoFar: string;
  readonly exception: {
    readonly kind: 'LEAVE_OUT' | 'LEVEL' | 'AMOUNT';
    readonly value: string;
    readonly reason: string;
    readonly status: 'WAITING' | 'APPROVED';
    readonly askedBy: string;
  } | null;
}

export interface NextPay {
  readonly amount: string;
  readonly held: string;
  readonly date: string;
  readonly owed: string;
  readonly parts: { readonly kind: string; readonly lines: number; readonly amount: string }[];
}

export interface Producer {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly npn: string | null;
  readonly email: string | null;
  readonly channel: string;
  readonly status: string;
  readonly payFrequency: string;
  readonly bankLast4: string | null;
  readonly phone: string | null;
  readonly addressLine: string | null;
  readonly city: string | null;
  readonly homeState: string | null;
  readonly postalCode: string | null;
  readonly contactBy: 'EMAIL' | 'TEXT' | 'MAIL';
  readonly mailingAddress: string;
  readonly taxIdEnding: string | null;
  readonly endedOn: string | null;
  readonly endedReason?: string | null;
  readonly renewalsEndOn: string | null;
  readonly requests: {
    readonly id: string;
    readonly state: string;
    readonly productLine: ProductLine;
    readonly status: 'REQUESTED' | 'DECLINED';
    readonly reason: string | null;
    readonly askedAt: string;
  }[];
  readonly bankChangedOn: string | null;
  readonly payHold: string | null;
  readonly taxTreatment: 'REPORTED' | 'NOT_REPORTED' | 'WITHHELD';
  readonly syncedAt: string | null;
  readonly syncSource: string | null;
  readonly syncProblem: string | null;
  readonly owed: string;
  readonly since: string | null;
  readonly education: EducationState[];
  readonly courses: CourseTaken[];
  readonly birthDate: string | null;
  readonly contacts: ExtraContact[];
  readonly conditions: {
    readonly id: string;
    readonly step: string;
    readonly label: string;
    readonly dueOn: string;
    readonly met: boolean;
  }[];
  readonly clearance: ClearanceCell[];
  readonly licenses: {
    readonly id: string;
    readonly state: string;
    readonly number: string;
    readonly lineOfAuthority: string;
    readonly status: string;
    readonly expiresOn: string;
  }[];
  readonly appointments: {
    readonly id: string;
    readonly state: string;
    readonly lineOfAuthority: string;
    readonly status: string;
    readonly effectiveFrom: string | null;
    readonly renewsOn: string | null;
    readonly note: string | null;
  }[];
  readonly training: {
    readonly id: string;
    readonly course: string;
    readonly provider: string;
    readonly completedOn: string;
    readonly verified: boolean;
    /** The provider that confirmed it, or empty when a person did. */
    readonly source: string;
  }[];
  readonly checks: {
    readonly kind: 'BACKGROUND' | 'SANCTIONS' | 'INSURANCE';
    readonly result: string;
    readonly detail: string;
    readonly expiresOn: string | null;
    readonly limit: string | null;
    readonly noticeOn: string | null;
  }[];
  readonly contracts: {
    readonly id: string;
    readonly level: string;
    readonly advanceMonths: number;
    readonly recoveryPct: string;
    readonly advanceCap: string | null;
    readonly advanceCapMonths: number;
    readonly vesting: readonly { readonly years: number; readonly pct: number }[] | null;
    readonly vestingLostForCause: boolean;
    readonly effectiveFrom: string;
    readonly effectiveTo: string | null;
  }[];
  readonly uplines: {
    readonly kind: string;
    readonly productLine: string | null;
    readonly name: string;
    readonly from: string;
  }[];
  readonly timeline: {
    readonly at: string;
    readonly actor: string;
    readonly via: string;
    readonly action: string;
    readonly summary: string;
    readonly before: Record<string, unknown> | null;
    readonly after: Record<string, unknown> | null;
  }[];
}

export interface Rate {
  readonly id: string;
  readonly planCode: string;
  readonly productCode: string | null;
  readonly state: string | null;
  readonly level: string;
  readonly yearFrom: number;
  readonly yearTo: number;
  readonly ageFrom: number | null;
  readonly ageTo: number | null;
  readonly amountFrom: string | null;
  readonly amountTo: string | null;
  readonly value: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

export interface Configuration {
  readonly plans: {
    readonly code: string;
    readonly name: string;
    readonly method: string;
    readonly basis: string;
    readonly bands: { readonly upTo: string | null; readonly ratePct: string }[];
    readonly renewalHierarchy: 'AT_ISSUE' | 'CURRENT';
    readonly advanceCap: string | null;
  }[];
  readonly assignments: Assignment[];
  readonly policiesByPlan: { readonly planCode: string; readonly policies: number }[];
  readonly rates: Rate[];
  readonly products: {
    readonly code: string;
    readonly name: string;
    readonly productLine: ProductLine;
    readonly advanceMonths: number | null;
    readonly entityCode: string | null;
  }[];
  /** The carrier's insurance companies. Empty while it is one. */
  readonly entities: {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly naic: string;
  }[];
  readonly stateRules: {
    readonly state: string;
    readonly appointmentRule: string;
    readonly filingDays: number;
    readonly appointmentFee: string | null;
    readonly renewalFee: string | null;
    readonly educationHours: number | null;
    readonly educationMonths: number;
    readonly educationKinds: Readonly<Record<string, number>>;
  }[];
  readonly profitPrograms: {
    readonly id: string;
    readonly name: string;
    readonly periodStart: string;
    readonly periodEnd: string;
    readonly rules: {
      readonly method: 'LOSS_RATIO' | 'PROFIT_SHARE';
      readonly minimumPremium: string;
      readonly bands: readonly {
        readonly lossRatioUpTo: string;
        readonly growthAtLeast: string | null;
        readonly pct: string;
      }[];
      readonly expensePct: string;
      readonly sharePct: string;
      readonly carriesLoss: boolean;
      readonly mostPaid: string | null;
    };
  }[];
  readonly holdRules: {
    readonly code: string;
    readonly kind: string;
    readonly value: number | null;
    readonly states: string[];
    readonly levels: string[];
    readonly reason: string;
    readonly isOn: boolean;
  }[];
  readonly programs: (Program & { readonly levels: ProgramLevel[] })[];
  readonly trainingRules: {
    readonly id: string;
    readonly productLine: ProductLine;
    readonly state: string | null;
    readonly course: string;
  }[];
  readonly parameters: {
    readonly key: string;
    readonly label: string;
    readonly unit: string;
    readonly value: number | boolean | number[];
  }[];
}

/** One setting to change. The server owns the exact shape and checks every value. */
export type Change = { readonly type: string } & Readonly<Record<string, unknown>>;

export interface ChangeSet {
  readonly id: string;
  readonly number: number;
  readonly title: string;
  readonly status: 'DRAFT' | 'TESTED' | 'LIVE' | 'UNDONE';
  readonly changes: Change[];
  readonly descriptions: string[];
  readonly effect: {
    readonly events: number;
    readonly people: number;
    readonly total: string;
    readonly perMonth: string;
    readonly biggest: {
      readonly name: string;
      readonly before: string;
      readonly after: string;
      readonly difference: string;
    }[];
    readonly correctsPast: boolean;
    readonly note: string;
  } | null;
  readonly byAgent: boolean;
  /** True when whoever made it cannot also put it live. */
  readonly needsSecond: boolean;
  readonly prompt: string | null;
  readonly createdBy: string;
  readonly releasedBy: string | null;
  readonly createdAt: string;
}

export interface AgentPlan {
  readonly title: string;
  readonly steps: {
    readonly change: Change;
    readonly say: string;
    readonly screen: string;
    readonly anchor: string;
  }[];
  readonly questions: string[];
  readonly refused: string[];
  /** What the plan does beyond its words, such as an upline left without an override. */
  readonly warnings: string[];
  readonly plannedBy: 'MODEL' | 'RULES';
  /** The wish that was planned, with the answers given to questions about it. */
  readonly request: string;
  readonly answers: string[];
}

export interface Assignment {
  readonly id: string;
  readonly partyId: string;
  readonly partyName: string;
  readonly productLine: ProductLine;
  readonly planCode: string;
  readonly effectiveFrom: string;
  readonly effectiveTo: string | null;
}

export type StepInput = 'TEXT' | 'YES_NO' | 'DATE';

/** Everything a carrier can change about its portal. The server owns the rules. */
export interface PortalSettings {
  readonly brand: {
    readonly displayName: string;
    readonly color: string;
    readonly welcome: string;
    readonly logo: string;
  };
  readonly pages: readonly {
    readonly key: string;
    readonly label: string;
    readonly visible: boolean;
  }[];
  readonly home: readonly {
    readonly key: string;
    readonly title: string;
    readonly visible: boolean;
    readonly wide: boolean;
  }[];
  readonly statement: {
    readonly columns: readonly {
      readonly key: string;
      readonly label: string;
      readonly visible: boolean;
    }[];
    readonly footnote: string;
  };
  readonly onboarding: {
    readonly intro: string;
    readonly disclosures: readonly {
      readonly key: string;
      readonly text: string;
      readonly agencyText: string;
      readonly who: 'EVERYONE' | 'PERSON' | 'BUSINESS';
      readonly states: readonly string[];
      readonly lines: readonly ProductLine[];
      readonly followUp: boolean;
    }[];
    readonly steps: readonly {
      readonly key: string;
      readonly kind: 'BUILT_IN' | 'QUESTION';
      readonly label: string;
      readonly help: string;
      readonly input: StepInput | null;
      readonly visible: boolean;
      readonly lines: readonly ProductLine[];
      readonly who: 'EVERYONE' | 'PERSON' | 'BUSINESS';
    }[];
  };
  readonly progress: { readonly ranking: boolean; readonly names: boolean };
  readonly assistant: { readonly enabled: boolean; readonly suggestions: readonly string[] };
  readonly support: { readonly email: string; readonly phone: string };
}

export interface PortalState {
  readonly draft: PortalSettings;
  readonly live: PortalSettings;
  readonly changed: boolean;
  readonly versions: {
    readonly number: number;
    readonly publishedBy: string;
    readonly publishedAt: string;
  }[];
}

export interface OnboardingView {
  readonly id: string;
  readonly partyId: string;
  readonly status: string;
  readonly source: 'LINK' | 'INVITATION';
  readonly ownerId: string | null;
  readonly owner: string | null;
  readonly startedAt: string;
  readonly submittedAt: string | null;
  readonly decidedAt: string | null;
  readonly decisionReason: string | null;
  readonly daysOpen: number;
  readonly waitingOn: 'PRODUCER' | 'CARRIER' | 'NO_ONE';
  readonly nextAction: string;
  readonly name: string;
  readonly npn: string;
  readonly states: string[];
  readonly lines: ProductLine[];
  readonly steps: {
    readonly key: string;
    readonly label: string;
    readonly state: 'DONE' | 'WAITING' | 'TODO';
    readonly who: string;
    readonly detail: string;
    readonly help: string;
    readonly optional: boolean;
    readonly input: StepInput | null;
  }[];
  readonly kind: 'PERSON' | 'BUSINESS';
  readonly principal: string | null;
  /** Sections a reviewer sent back, with what they need. */
  readonly corrections: { readonly step: string; readonly note: string }[];
}

export interface WorkItem {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly detail: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly amount: string;
  readonly dueOn: string;
  readonly assignee: string | null;
  readonly assigneeId: string | null;
  /** Only people who may open sensitive records can have it. */
  readonly restricted: boolean;
  readonly why: string;
}

/** One thing that needs someone, ranked, whether or not it is a task yet. */
export interface Priority {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly reasons: string[];
  readonly money: string;
  readonly dueOn: string | null;
  readonly urgency: 'LATE' | 'NOW' | 'SOON' | 'LATER';
  readonly difficulty: 'EASY' | 'MEDIUM' | 'HARD';
  readonly score: number;
  readonly assignee: string | null;
  readonly path: string;
}

/** One step the server prepared. Nothing happens until a person presses it. */
export interface WorkStep {
  readonly id: string;
  readonly label: string;
  readonly because: string;
  readonly path: string;
  readonly body: Record<string, unknown>;
  readonly draft: { readonly field: string; readonly label: string; readonly text: string } | null;
  readonly amount: string | null;
}

export interface Work {
  readonly key: string;
  readonly title: string;
  readonly done: boolean;
  readonly found: string[];
  readonly facts: { readonly label: string; readonly value: string }[];
  readonly steps: WorkStep[];
  readonly advised: boolean;
  readonly place: { readonly label: string; readonly path: string };
  readonly yours: string | null;
  readonly by: 'MODEL' | 'RULES';
}

/** The facts behind one task, already looked up. */
export interface Evidence {
  readonly facts: { readonly label: string; readonly value: string }[];
  readonly blockers: { readonly text: string; readonly fix: string; readonly to: string }[];
  readonly documentId: string | null;
  readonly partyId: string | null;
  readonly noticeOn: string | null;
  readonly refuseFrom: string | null;
}
