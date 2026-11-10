import { privateMetadata } from "@/lib/seo";
export const metadata = privateMetadata;
import { UIProvider } from "@/components/premium/state";
export default function DesignLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <UIProvider>{children}</UIProvider>;
}
