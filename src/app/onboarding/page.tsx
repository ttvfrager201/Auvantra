import { redirect } from "next/navigation";
import { identity, viewer } from "@/lib/auth";
import { businessName } from "@/lib/supabase/workspace";
import { OnboardingForm } from "@/components/onboarding-form";
export const dynamic = "force-dynamic";
export default async function Onboarding() {
  const user = await identity();
  if (!user) redirect("/login");
  if (await viewer()) redirect("/dashboard");
  return <OnboardingForm business={businessName(user)} />;
}
