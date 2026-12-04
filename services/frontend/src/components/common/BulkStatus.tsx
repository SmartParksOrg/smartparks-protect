import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * "Set status" for the rows selected in a list (decision D464): one choice, then each row is
 * saved through its own update, so every change is checked and audited as a single one is.
 * Rows that are refused are counted and named in the message; the others keep their change.
 */
export function BulkStatus({
  statuses,
  count,
  save,
  invalidate,
  onDone,
}: {
  statuses: string[];
  count: number;
  /** Save the status for every selected row; resolves to how many were refused. */
  save: (status: string) => Promise<number>;
  invalidate: readonly unknown[][];
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <Select
      value=""
      disabled={busy}
      onValueChange={(status) => {
        setBusy(true);
        void save(status)
          .then((refused) => {
            if (refused > 0)
              toast.error(
                t("{{refused}} of {{count}} could not be changed", {
                  refused,
                  count,
                }),
              );
            else
              toast.success(
                t("{{count}} set to {{status}}", { count, status: t(status) }),
              );
            for (const queryKey of invalidate)
              void client.invalidateQueries({ queryKey });
            onDone();
          })
          .finally(() => setBusy(false));
      }}
    >
      <SelectTrigger className="h-8 w-40" aria-label={t("Set status")}>
        <SelectValue placeholder={busy ? t("Saving…") : t("Set status…")} />
      </SelectTrigger>
      <SelectContent>
        {statuses.map((status) => (
          <SelectItem key={status} value={status}>
            {t(status)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
