export const ROLES = [
  "super_admin",
  "admin",
  "tech",
  "approver",
  "reviewer",
  "writer",
  "translator",
  "analyst",
] as const;
export type Role = (typeof ROLES)[number];

// who may do what. super_admin is allowed everything automatically.
const MATRIX = {
  "users:manage": ["admin"],
  "roles:assign_privileged": [], // Super Admin only
  "film:write": ["admin", "tech"],
  "content:write": ["admin", "writer"],
  "content:translate": ["admin", "translator"],
  "content:delete": ["admin"],
  "placement:edit": ["admin", "tech", "writer"],
  "review:fact_check": ["reviewer"],
  "review:theology": ["reviewer"],
  "content:approve": ["approver"],
  "subtitle:edit_source": ["tech"],
  "subtitle:translate": ["admin", "translator"],
  "audit:read": ["admin"],
  "analytics:read": ["admin", "analyst"],
  "placement:suggest": ["tech"],
  "scripture:manage": ["admin", "tech"],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof MATRIX;

// only a Super Admin may grant or remove these
export const PRIVILEGED_ROLES: Role[] = ["super_admin", "admin"];

export const can = (roles: readonly Role[], permission: Permission): boolean =>
  roles.includes("super_admin") ||
  (MATRIX[permission] as readonly Role[]).some((r) => roles.includes(r));

export const isStaff = (roles: readonly Role[]) => roles.length > 0;

export const permissionsFor = (roles: readonly Role[]) =>
  (Object.keys(MATRIX) as Permission[]).filter((p) => can(roles, p));
