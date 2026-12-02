import "server-only";
import { z } from "zod";
import { HttpError } from "./db";
import { getConfig } from "./config-store";

export const RoleList = z.array(z.enum(["security_admin", "app_admin", "auditor"])).min(1).max(3);

/** Segregation of duties: administrators do not automatically get approval authority. */
export async function checkSod(roles: string[]) {
  const { config } = await getConfig();
  if (!config.sod.allowCombinedAdminAndApprover && roles.includes("app_admin") && roles.includes("security_admin"))
    throw new HttpError(422, "Segregation of duties: one user cannot be both Application Administrator and Security Administrator (approver). Create two separate accounts.");
}
