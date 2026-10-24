/** Public project configuration only. Never put a service-role key here. */
export function getSupabaseConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) {
    throw new Error(
      "Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY in .env.local.",
    );
  }
  return { url, publishableKey };
}

/** Server-only consumers read at runtime so Docker images remain reusable. */
export function getServerSupabaseConfig() {
  const {
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY,
    NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
  } = process.env;
  const url = SUPABASE_URL || NEXT_PUBLIC_SUPABASE_URL;
  const publishableKey =
    SUPABASE_PUBLISHABLE_KEY || NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey)
    throw new Error(
      "Configure SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (or their NEXT_PUBLIC_ equivalents).",
    );
  return { url, publishableKey };
}
