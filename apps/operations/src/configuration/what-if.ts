import type { TraceStep } from '@pmc/domain';
import { type Configuration, type Producer, get, post } from '@pmc/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useDraft } from './draft.js';

export interface WhatIfLine {
  readonly partyId: string;
  readonly partyName: string;
  readonly kind: string;
  readonly amount: string;
  readonly basisAmount: string;
  readonly rate: string;
  readonly planCode: string;
  readonly holdReason: string | null;
  readonly trace: TraceStep[];
}
interface Outcome {
  readonly lines: WhatIfLine[];
  readonly total: string;
}
export interface WhatIfResult {
  readonly now: Outcome;
  readonly withChanges: Outcome | null;
  readonly notes: string[];
}

export interface Sale {
  readonly productCode: string;
  readonly state: string;
  readonly premium: string;
  readonly employees: string;
  readonly policyYear: number;
  readonly insuredAge?: number | null;
  readonly faceAmount?: string;
  readonly sellers: readonly {
    readonly partyId: string;
    readonly planCode: string;
    readonly pct: string;
  }[];
}

export interface Seller {
  readonly id: string;
  readonly name: string;
  readonly level: string | null;
}

/** Everyone with a contract, so any of them can be tried on any plan. */
export const useSellers = (): readonly Seller[] =>
  useQuery({
    queryKey: ['/producers?search='],
    queryFn: () => get<Seller[]>('/producers?search='),
    select: (rows) => rows.filter((row) => row.level !== null),
  }).data ?? [];

/** Starts with a sale that suits the plan: a producer on it, and a product they sell. */
export const useSale = (
  config: Configuration,
  planCode: string,
): {
  readonly sale: Sale | null;
  readonly loading: boolean;
  readonly change: (next: Partial<Sale>) => void;
} => {
  const [edited, setEdited] = useState<Partial<Sale>>({});
  const plan = config.plans.find((item) => item.code === planCode);
  const assignment = config.assignments.find((item) => item.planCode === planCode);
  const sellers = useSellers();
  const partyId = assignment?.partyId ?? sellers[0]?.id;
  const product =
    config.products.find((item) => item.productLine === assignment?.productLine) ??
    config.products[0];
  // A state where this producer can sell the product today, so the first example is a normal sale.
  const producer = useQuery({
    queryKey: [`/producers/${partyId ?? ''}`],
    queryFn: () => get<Producer>(`/producers/${partyId ?? ''}`),
    enabled: partyId !== undefined,
  });
  const cleared = producer.data?.clearance.find(
    (cell) => cell.cleared && cell.productLine === product?.productLine,
  );
  if (producer.isLoading) return { sale: null, loading: true, change: () => undefined };
  const sale: Sale | null =
    partyId && product
      ? {
          productCode: product.code,
          state: cleared?.state ?? config.stateRules[0]?.state ?? 'TX',
          premium: plan?.basis === 'ACCOUNT_VALUE' ? '250000' : '12000',
          employees: '120',
          policyYear: 1,
          sellers: [{ partyId, planCode, pct: '100' }],
          ...edited,
        }
      : null;
  return {
    sale,
    loading: false,
    change: (next: Partial<Sale>) => setEdited((before) => ({ ...before, ...next })),
  };
};

export const useWhatIf = (sale: Sale | null) => {
  const { set } = useDraft();
  const changeSetId = set && set.changes.length > 0 ? set.id : null;
  return useQuery({
    queryKey: ['/what-if', sale, changeSetId, set?.changes.length],
    queryFn: () => post<WhatIfResult>('/what-if', { ...sale, changeSetId }),
    enabled: sale !== null && Number(sale.premium) >= 0 && sale.premium !== '',
    placeholderData: keepPreviousData,
  });
};
