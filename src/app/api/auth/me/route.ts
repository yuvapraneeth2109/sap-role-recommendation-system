import { route, ok } from "@/lib/server/http";
import { getSession } from "@/lib/server/auth";
import { HttpError } from "@/lib/server/db";

export const GET = route(async () => {
  const s = await getSession();
  if (!s) throw new HttpError(401, "Not signed in");
  return ok({ username: s.username, displayName: s.displayName, roles: s.roles });
});
