export const PERMISSIONS = [
  'producers.read',
  'producers.write',
  'compliance.decide',
  'hierarchy.write',
  'sales.write',
  'commissions.read',
  'commissions.adjust',
  'commissions.approve',
  'runs.prepare',
  'runs.approve',
  'runs.pay',
  'disputes.work',
  'config.read',
  'config.edit',
  'config.release',
  'audit.read',
  'self',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const READ: readonly Permission[] = ['producers.read', 'commissions.read', 'config.read'];

export const ROLES = {
  PRODUCER: { label: 'Producer', permissions: ['self'] },
  LICENSING: { label: 'Licensing specialist', permissions: [...READ, 'producers.write'] },
  COMPLIANCE: {
    label: 'Compliance officer',
    permissions: [...READ, 'compliance.decide', 'audit.read'],
  },
  COMMISSION_ANALYST: {
    label: 'Commission analyst',
    permissions: [
      ...READ,
      'sales.write',
      'commissions.adjust',
      'runs.prepare',
      'disputes.work',
      'hierarchy.write',
    ],
  },
  COMMISSION_MANAGER: {
    label: 'Commission manager',
    permissions: [
      ...READ,
      'commissions.adjust',
      'commissions.approve',
      'runs.prepare',
      'runs.approve',
      'disputes.work',
      'hierarchy.write',
      'audit.read',
    ],
  },
  FINANCE: { label: 'Finance', permissions: [...READ, 'runs.pay', 'audit.read'] },
  PLAN_ADMIN: {
    label: 'Plan administrator',
    permissions: [...READ, 'config.edit', 'config.release', 'hierarchy.write', 'audit.read'],
  },
  PLAN_DRAFTER: { label: 'Plan drafter', permissions: [...READ, 'config.edit'] },
  AUDITOR: { label: 'Auditor', permissions: [...READ, 'audit.read'] },
} as const satisfies Record<string, { label: string; permissions: readonly Permission[] }>;

export type Role = keyof typeof ROLES;

export const permissionsOf = (roles: readonly string[]): Set<Permission> =>
  new Set(roles.flatMap((role) => (role in ROLES ? ROLES[role as Role].permissions : [])));
