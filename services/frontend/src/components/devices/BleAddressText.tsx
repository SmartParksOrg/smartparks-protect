import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

/**
 * A connected device's own Bluetooth address beside its name (decision D494): small and muted,
 * a secondary value. Where it has to be cut, the start goes and the end stays, since the last
 * three bytes are the digits of the SP name: the box runs right to left so the ellipsis falls
 * at the start, and the address itself stays left to right inside it.
 */
export function BleAddressText({
  address,
  className,
}: {
  address: string;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <span
      className={cn(
        "min-w-0 truncate font-mono text-xs text-muted-foreground [direction:rtl]",
        className,
      )}
      title={t("Bluetooth address {{address}}", { address })}
    >
      <bdi dir="ltr">{address}</bdi>
    </span>
  );
}
