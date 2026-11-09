import { AuthForm } from "@/components/auth-form";
import { identity, viewer } from "@/lib/auth";
import { redirect } from "next/navigation";
export const dynamic = "force-dynamic";
export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; billing?: string }>;
}) {
  const query = await searchParams;
  const billing = query.billing === "1";
  if (await viewer()) redirect(billing ? "/dashboard/billing" : "/dashboard");
  if (await identity()) redirect("/onboarding");
  const error = query.error;
  const message =
    error === "magic-link"
      ? "This sign-in link is invalid or expired. Choose Forgot password? to request a new magic link."
      : error === "oauth"
        ? "Sign-in could not be completed. Try again, or choose Forgot password? to request a new magic link."
        : error === "confirmation"
          ? "This confirmation link is invalid or expired. Try signing in if you already confirmed your email. Otherwise request another signup email."
          : undefined;
  return <AuthForm initialError={message} billing={billing} />;
}
