import { privateMetadata } from "@/lib/seo";
export const metadata = privateMetadata;
import "./dashboard.css";
import "./chat.css";
import "./ai-usage.css";
import "./chat-apps.css";
import "./integrations.css";
import "./motion.css";
import "@/components/workflows.css";
import "../workspace-design.css";
import "./final-dashboard.css";
import "./workspace-tabs.css";
import "../studio.css";
import "./task-desk.css";
import "../aurora.css";
import "@/components/workspace-renewal.css";
import "./talk-to-alex.css";
import "./employees.css";
import "./automations.css";
import "./connected-apps.css";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return children;
}
