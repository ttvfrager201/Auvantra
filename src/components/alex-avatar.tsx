"use client";

import Image from "next/image";

const ROLE_TONES: Record<string, { bg: string; fg: string; ring: string }> = {
  Supervisor: {
    bg: "linear-gradient(135deg, #dcebe2 0%, #c1dccb 100%)",
    fg: "#144330",
    ring: "rgba(23, 76, 53, 0.22)",
  },
  Sales: {
    bg: "linear-gradient(135deg, #e2e8f6 0%, #c9d6f0 100%)",
    fg: "#1e3a6e",
    ring: "rgba(30, 58, 110, 0.2)",
  },
  Finance: {
    bg: "linear-gradient(135deg, #f3eadc 0%, #e5d5bc 100%)",
    fg: "#5e4119",
    ring: "rgba(94, 65, 25, 0.2)",
  },
  Operations: {
    bg: "linear-gradient(135deg, #dfeceb 0%, #c2dedc 100%)",
    fg: "#154946",
    ring: "rgba(21, 73, 70, 0.2)",
  },
  Marketing: {
    bg: "linear-gradient(135deg, #f2e4ea 0%, #e4cad5 100%)",
    fg: "#692844",
    ring: "rgba(105, 40, 68, 0.2)",
  },
  Research: {
    bg: "linear-gradient(135deg, #eae6f4 0%, #d5cceb 100%)",
    fg: "#3e2d6b",
    ring: "rgba(62, 45, 107, 0.2)",
  },
  Booking: {
    bg: "linear-gradient(135deg, #e1eef2 0%, #c4dfe7 100%)",
    fg: "#164959",
    ring: "rgba(22, 73, 89, 0.2)",
  },
  "Customer Support": {
    bg: "linear-gradient(135deg, #e6efe2 0%, #cbe0c2 100%)",
    fg: "#234a1b",
    ring: "rgba(35, 74, 27, 0.2)",
  },
  Custom: {
    bg: "linear-gradient(135deg, #eceae4 0%, #dbd7cd 100%)",
    fg: "#3d3a32",
    ring: "rgba(61, 58, 50, 0.2)",
  },
};

export function isAlexAgent(name?: string, role?: string): boolean {
  if (!name) return true;
  const normalized = name.trim().toLowerCase();
  return normalized === "alex" || (role === "Supervisor" && normalized.startsWith("alex"));
}

export function AlexAvatar({
  name = "Alex",
  role = "Supervisor",
  size = 44,
  status,
  priority = false,
  className = "",
}: {
  name?: string;
  role?: string;
  size?: number;
  status?: "active" | "thinking" | "paused";
  priority?: boolean;
  className?: string;
}) {
  const isAlex = isAlexAgent(name, role);
  const tone = ROLE_TONES[role] || ROLE_TONES.Supervisor;
  const initials = name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0])
    .join("")
    .toUpperCase() || "A";

  return (
    <span
      className={`alex-avatar-frame ${status ? `is-${status}` : ""} ${isAlex ? "is-alex" : "is-teammate"} ${className}`}
      style={{
        width: size,
        height: size,
        ...(isAlex
          ? {}
          : {
              background: tone.bg,
              color: tone.fg,
              boxShadow: `inset 0 0 0 1px ${tone.ring}`,
            }),
      }}
      aria-hidden="true"
    >
      {isAlex ? (
        <Image
          src="/alex-avatar.jpg"
          alt=""
          width={size * 2}
          height={size * 2}
          priority={priority}
          className="alex-portrait-img"
        />
      ) : (
        <span
          className="alex-monogram-text"
          style={{ fontSize: Math.max(11, Math.round(size * 0.36)) }}
        >
          {initials}
        </span>
      )}
      {status && <span className="alex-avatar-dot" />}
    </span>
  );
}
