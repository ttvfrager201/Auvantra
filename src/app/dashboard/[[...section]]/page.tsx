import { redirect, notFound } from "next/navigation";
import { identity, viewer } from "@/lib/auth";
import { loadWorkspace } from "@/lib/workspace";
import { limits, usage } from "@/lib/workflow";
import { Dashboard } from "@/components/dashboard";
export const dynamic = "force-dynamic";
export default async function Page({
  params,
}: {
  params: Promise<{ section?: string[] }>;
}) {
  const user = await viewer();
  if (!user) redirect((await identity()) ? "/onboarding" : "/login");
  const parts = (await params).section || [];
  const section = parts[0] || "overview";
  if (
    parts.length > 1 ||
    ![
      "overview",
      "agents",
      "tasks",
      "approvals",
      "integrations",
      "knowledge",
      "billing",
      "activity",
    ].includes(section)
  )
    notFound();
  const w = await loadWorkspace(user);
  return (
    <Dashboard
      initial={{
        ...w,
        viewer: user,
        mode: "demo",
        geminiEnabled: process.env.ENABLE_GEMINI === "true",
        limits: limits[w.plan],
        usage: usage(w),
      }}
      section={section}
    />
  );
}
