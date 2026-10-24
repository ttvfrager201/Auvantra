export type Agent = {
  id: string;
  name: string;
  role: "Supervisor" | "Sales" | "Booking";
  instructions: string;
  status: "active" | "paused";
  toolLimit: number;
};
export type Business = {
  name: string;
  services: string;
  hours: string;
  pricing: string;
  duration: number;
  timezone: string;
};
export type Event = { id: string; type: string; message: string; at: string };
export type Action = {
  key: "gmail.send" | "calendar.create";
  account: string;
  payload: Record<string, string>;
};
export type Approval = {
  id: string;
  taskId: string;
  actions: Action[];
  hash: string;
  status: "pending" | "approved" | "rejected" | "expired";
  expiresAt: string;
  reviewedAt?: string;
};
export type Task = {
  id: string;
  title: string;
  input: string;
  email: string;
  agentId: string;
  status:
    | "QUEUED"
    | "PLANNING"
    | "RUNNING"
    | "WAITING_APPROVAL"
    | "EXECUTING"
    | "COMPLETED"
    | "FAILED"
    | "REJECTED"
    | "CANCELLED";
  createdAt: string;
  events: Event[];
  approvalId?: string;
  error?: string;
  receipts?: { action: string; id: string; simulated: boolean }[];
  attempt: number;
  appointment?: string;
  model?: string;
};
export type Integration = {
  provider: "gmail" | "calendar";
  status: "connected" | "disconnected";
  account: string;
};
export type Workspace = {
  business: Business;
  agents: Agent[];
  tasks: Task[];
  approvals: Approval[];
  integrations: Integration[];
  plan: "free" | "starter" | "growth";
  audit: { id: string; action: string; at: string }[];
};
export type Viewer = {
  id: string;
  orgId: string;
  name: string;
  email: string;
  role: "owner" | "member";
};
export type Snapshot = Workspace & {
  viewer: Viewer;
  mode: "demo";
  geminiEnabled: boolean;
  limits: { agents: number; tasks: number };
  usage: number;
};
