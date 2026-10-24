import { redirect } from "next/navigation";
import { identity, viewer } from "@/lib/auth";
export const dynamic = "force-dynamic";
export default async function Home() {
  redirect(
    (await viewer())
      ? "/dashboard"
      : (await identity())
        ? "/onboarding"
        : "/login",
  );
}
