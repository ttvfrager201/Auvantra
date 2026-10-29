import { redirect } from "next/navigation";
import { viewer, identity } from "@/lib/auth";
import { loadWorkspace } from "@/lib/workspace";
import { Dashboard } from "@/components/dashboard";
export const dynamic = "force-dynamic";
export default async function Page() {
  const user = await viewer();
  if (!user) redirect((await identity()) ? "/onboarding" : "/login");
  const workspace = await loadWorkspace(user);
  return (
    <Dashboard
      section="workflows"
      initial={{
        agents: workspace.agents,
        business: workspace.business,
        viewer: user,
        geminiEnabled: process.env.ENABLE_GEMINI === "true",
      }}
    />
  );
}
