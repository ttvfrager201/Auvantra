import { redirect } from "next/navigation";
import { identity, viewer } from "@/lib/auth";
import { loadWorkspace } from "@/lib/workspace";
import { Dashboard } from "@/components/dashboard";
export const dynamic = "force-dynamic";
export default async function Page({
  params,
}: {
  params: Promise<{ section?: string[] }>;
}) {
  const parts = (await params).section || [];
  const user = await viewer();
  if (!user)
    redirect(
      (await identity())
        ? "/onboarding"
        : parts[0] === "billing"
          ? "/login?billing=1"
          : "/login",
    );
  const section = parts[0] || "overview";
  if (
    parts.length > 1 ||
    ![
      "overview",
      "automations",
      "chat",
      "agents",
      "integrations",
      "settings",
      "billing",
    ].includes(section)
  )
    redirect("/dashboard");
  const w = await loadWorkspace(user);
  return (
    <Dashboard
      initial={{
        agents: w.agents,
        business: w.business,
        viewer: user,
        geminiEnabled: process.env.ENABLE_GEMINI === "true",
      }}
      section={section}
    />
  );
}
