import type { CheckResult, IsoDate } from '@pmc/domain';

/** What NIPR's Producer Database returns for one NPN. */
export interface RegistryRecord {
  readonly name: string;
  readonly licenses: readonly {
    readonly state: string;
    readonly number: string;
    readonly lineOfAuthority: string;
    readonly status: 'ACTIVE' | 'LAPSED';
    readonly effectiveFrom: IsoDate;
    readonly expiresOn: IsoDate;
  }[];
  readonly regulatoryActions: readonly string[];
}

export interface LicenseRegistry {
  find(npn: string): Promise<RegistryRecord | null>;
}

export interface AppointmentGateway {
  file(request: {
    readonly npn: string;
    readonly state: string;
    readonly lineOfAuthority: string;
  }): Promise<{ readonly accepted: boolean; readonly reference: string; readonly note: string }>;
}

export interface ScreeningVendor {
  order(request: { readonly npn: string; readonly name: string }): Promise<{
    readonly background: { readonly result: CheckResult; readonly detail: string };
    readonly sanctions: { readonly result: CheckResult; readonly detail: string };
  }>;
}

export interface Ports {
  readonly registry: LicenseRegistry;
  readonly appointments: AppointmentGateway;
  readonly screening: ScreeningVendor;
}
