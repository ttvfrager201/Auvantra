import { privateMetadata } from "@/lib/seo";
export const metadata = { ...privateMetadata, title: "Create your workspace" };
export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
