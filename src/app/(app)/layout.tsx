import { redirect } from "next/navigation";
import { getSession } from "@/lib/server/auth";
import { Shell } from "@/components/shell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession().catch(() => null);
  if (!session) redirect("/login");
  if (session.mustChangePassword) redirect("/change-password");
  return <Shell session={session}>{children}</Shell>;
}
