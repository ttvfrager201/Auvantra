import { notFound, redirect } from "next/navigation";
import { viewer, identity } from "@/lib/auth";
import { loadWorkspace } from "@/lib/workspace";
import { Dashboard } from "@/components/dashboard";
export const dynamic = "force-dynamic";
export default async function Page({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const user = await viewer();
  if (!user) redirect((await identity()) ? "/onboarding" : "/login");
  const { id } = await params;
  const w = await loadWorkspace(user);
  if (!w.agents.some((a) => a.id === id)) notFound();
  return (
    <Dashboard
      section="agents"
      employeeId={id}
      initial={{
        agents: w.agents,
        business: w.business,
        viewer: user,
        geminiEnabled: process.env.ENABLE_GEMINI === "true",
      }}
    />
  );
}
