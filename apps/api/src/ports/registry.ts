import type { CheckResult, IsoDate } from '@pmc/domain';
import type { Tx } from '../db/database.js';
import type { IdentityGateway } from './identity.js';

/**
 * Every outside service sits behind an interface here. A real adapter replaces one property of
 * Ports and nothing else changes. `simulated` is shown on screen next to whatever came from it.
 */
export interface RegistryLicense {
  readonly state: string;
  readonly number: string;
  readonly lineOfAuthority: string;
  readonly status: 'ACTIVE' | 'LAPSED';
  readonly effectiveFrom: IsoDate;
  readonly expiresOn: IsoDate;
}

/** What NIPR's Producer Database returns for one NPN. */
export interface RegistryRecord {
  readonly name: string;
  readonly licenses: readonly RegistryLicense[];
  /** Appointments the state has ended without us, if any. */
  readonly appointments?: readonly {
    readonly state: string;
    readonly lineOfAuthority: string;
    readonly status: 'ACTIVE' | 'TERMINATED';
  }[];
  readonly regulatoryActions: readonly string[];
  /** Business contact details, when the service gives them. Offered to the applicant to confirm. */
  readonly contact?: {
    readonly phone: string;
    readonly addressLine: string;
    readonly city: string;
    readonly homeState: string;
    readonly postalCode: string;
  };
}

export interface LicenseRegistry {
  readonly source: string;
  readonly simulated: boolean;
  /** Throws when the service cannot be reached. Null means it does not know the NPN. */
  find(npn: string, scope: Tx): Promise<RegistryRecord | null>;
  /** Passes on a new address or phone, which most states ask for within days. */
  updateContact(
    npn: string,
    contact: NonNullable<RegistryRecord['contact']>,
  ): Promise<{ readonly reference: string }>;
}

export interface FilingAnswer {
  readonly outcome: 'ACCEPTED' | 'REJECTED' | 'SUBMITTED';
  readonly reference: string;
  readonly note: string;
}

export interface AppointmentGateway {
  readonly simulated: boolean;
  file(
    request: {
      readonly action: 'APPOINT' | 'RENEW' | 'END';
      readonly npn: string;
      readonly state: string;
      readonly lineOfAuthority: string;
      /** The NAIC code of the appointing company, when the carrier has several. */
      readonly company: string | null;
    },
    scope: Tx,
  ): Promise<FilingAnswer>;
  /** Asks again about a filing the state had not decided. */
  check(reference: string): Promise<FilingAnswer>;
}

/** One thing a screening company found. Shown only to people who may see sensitive records. */
export interface ScreeningFinding {
  readonly what: string;
  readonly where: string;
  readonly on: IsoDate;
  readonly outcome: string;
  readonly caseNumber: string;
  /** Why the company thinks it is the same person. */
  readonly matchedOn: string;
}

export interface ScreeningVendor {
  readonly simulated: boolean;
  order(request: { readonly npn: string; readonly name: string }): Promise<{
    readonly background: {
      readonly result: CheckResult;
      readonly detail: string;
      readonly findings?: readonly ScreeningFinding[];
    };
    readonly sanctions: { readonly result: CheckResult; readonly detail: string };
  }>;
}

/** Keeps bank numbers, so this product never does. It gives back a token to pay with. */
export interface PaymentVault {
  readonly simulated: boolean;
  keep(numbers: { readonly routing: string; readonly account: string }): Promise<{
    readonly token: string;
  }>;
}

export interface Mailer {
  readonly simulated: boolean;
  send(message: {
    readonly to: string;
    readonly subject: string;
    readonly body: string;
  }): Promise<void>;
}

export interface ExportFile {
  readonly name: string;
  readonly mediaType: string;
  readonly body: string;
}

/** Turns a paid run into the files a bank and a general ledger read. */
export interface PayoutFormats {
  readonly simulated: boolean;
  payments(
    periodEnd: IsoDate,
    rows: readonly { readonly payee: string; readonly last4: string; readonly amount: string }[],
  ): ExportFile;
  ledger(
    name: string,
    rows: readonly {
      readonly date: IsoDate;
      readonly account: string;
      readonly debit: string;
      readonly credit: string;
      readonly memo: string;
    }[],
  ): ExportFile;
}

/** Looks up an agency by its federal tax ID, so its registered details need no typing. */
export interface BusinessDirectory {
  readonly source: string;
  readonly simulated: boolean;
  /** Null when the number is not known. Throws when the service cannot be reached. */
  find(taxId: string): Promise<{
    readonly name: string;
    readonly addressLine: string;
    readonly city: string;
    readonly homeState: string;
    readonly postalCode: string;
  } | null>;
}

/** What a training provider says one NPN has finished. */
export interface TrainingProvider {
  readonly source: string;
  readonly simulated: boolean;
  completed(npn: string): Promise<
    readonly {
      readonly course: string;
      readonly provider: string;
      readonly completedOn: IsoDate;
      /** Continuing education hours, and the state they count for. */
      readonly hours?: number;
      readonly state?: string;
      readonly kind?: string;
    }[]
  >;
}

/** Encrypts files before they reach the database. */
export interface FileSealer {
  seal(contents: Buffer): Buffer;
  open(sealed: Buffer): Buffer;
}

export interface Ports {
  readonly registry: LicenseRegistry;
  readonly appointments: AppointmentGateway;
  readonly screening: ScreeningVendor;
  readonly vault: PaymentVault;
  readonly mail: Mailer;
  readonly payouts: PayoutFormats;
  readonly files: FileSealer;
  readonly businesses: BusinessDirectory;
  readonly training: TrainingProvider;
  readonly identity: IdentityGateway;
}
