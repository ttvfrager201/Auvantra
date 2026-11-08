import { identity, AppError } from "./auth";
/** Immutable Supabase subject IDs, never editable user metadata or email domains. */
export async function requireBillingAdmin() {
  const user = await identity();
  const allowed = (process.env.AUVANTRA_ADMIN_USER_IDS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (!user || !allowed.includes(user.id))
    throw new AppError("Administrator authorization required.", 403);
  return user;
}
