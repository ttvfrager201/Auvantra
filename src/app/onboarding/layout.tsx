import { privateMetadata } from "@/lib/seo";
export const metadata = { ...privateMetadata, title: "Set up your workspace" };
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
