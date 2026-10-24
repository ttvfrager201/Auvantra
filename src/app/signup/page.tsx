import { AuthForm } from "@/components/auth-form";
import { identity, viewer } from "@/lib/auth";
import { redirect } from "next/navigation";
export const dynamic = "force-dynamic";
export default async function Signup() {
  if (await viewer()) redirect("/dashboard");
  if (await identity()) redirect("/onboarding");
  return <AuthForm signup />;
}
