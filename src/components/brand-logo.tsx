import Image from "next/image";

export function BrandLogo({ size = 40 }: { size?: number }) {
  return (
    <Image
      src="/android-chrome-192x192.png"
      alt=""
      width={size}
      height={size}
      style={{ display: "block", flexShrink: 0, objectFit: "contain" }}
    />
  );
}
