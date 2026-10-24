import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getServerSupabaseConfig } from "./config";

/** A fresh request-scoped client; user queries remain subject to RLS. */
export async function createClient() {
  const { url, publishableKey } = getServerSupabaseConfig();
  const store = await cookies();
  return createServerClient(url, publishableKey, {
    cookies: {
      getAll() {
        return store.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            store.set(name, value, options),
          );
        } catch {
          // Server Components cannot write cookies. When Auth is enabled,
          // updateSession must run in Next.js Proxy to persist token refreshes.
        }
      },
    },
  });
}
