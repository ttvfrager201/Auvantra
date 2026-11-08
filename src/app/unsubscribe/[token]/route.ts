import { decodeUnsubscribe } from "@/lib/campaigns/model";
import { workerDatabase } from "@/lib/workflows/services";
export const runtime = "nodejs";
const secrets = () => [
  process.env.CAMPAIGN_UNSUBSCRIBE_SECRET || "",
  ...(process.env.CAMPAIGN_UNSUBSCRIBE_PREVIOUS_SECRETS || "").split(","),
];
const html = (text: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width"><title>Email preferences</title><body style="background:#100c20;color:#eee;font:18px system-ui;max-width:550px;margin:80px auto;padding:24px">${text}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await params;
    decodeUnsubscribe(token, secrets());
    return html(
      '<h1>Stop receiving these emails?</h1><p>Confirm below to unsubscribe from this business.</p><form method="post"><button>Unsubscribe</button></form>',
    );
  } catch {
    return html(
      "<h1>This link is not valid</h1><p>Contact the sender to request removal.</p>",
      400,
    );
  }
}
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await params,
      value = decodeUnsubscribe(token, secrets());
    const { error } = await workerDatabase().rpc("campaign_suppress", {
      p_org: value.org,
      p_email: value.recipient,
      p_reason: "recipient_unsubscribed",
    });
    if (error)
      return html(
        '<h1>We could not save your preference</h1><p>Please try again.</p><form method="post"><button>Try again</button></form>',
        503,
      );
    return html(
      "<h1>You are unsubscribed</h1><p>This business will exclude your address from future campaign sends. An email already being sent may still arrive.</p>",
    );
  } catch {
    return html(
      "<h1>This link is not valid</h1><p>Contact the sender to request removal.</p>",
      400,
    );
  }
}
