import Image from "next/image";

export function BrandLogo({ size = 40 }: { size?: number }) {
  return (
    <Image
      src="/auvantra-mark.svg"
      alt=""
      width={size}
      height={size}
      style={{ display: "block", flexShrink: 0, objectFit: "contain" }}
    />
  );
}
