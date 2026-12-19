// import type { Role } from "../middleware/auth";

// export async function canWatch(_userId: string, role: Role): Promise<boolean> {
//   if (role === "admin") return true;
//   return true; // TODO: replace with the active-subscription check
// }
import { isStaff, type Role } from "./permissions";

export async function canWatch(
  _userId: string,
  roles: Role[]
): Promise<boolean> {
  if (isStaff(roles)) return true;
  return true; // TODO: replace with the active-subscription check
}
