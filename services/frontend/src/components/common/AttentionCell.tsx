import { TriangleAlert } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

export interface AttentionFlag {
  code: string;
  text: string;
}

/**
 * What about a device or an entity wants a person's action, as a small amber sign in a list
 * (decision D464): a tap says what, in a sentence each. Nothing is drawn for a row in order.
 */
export function AttentionCell({
  flags,
}: {
  flags: AttentionFlag[] | undefined;
}) {
  const { t } = useTranslation();
  if (!flags || flags.length === 0) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t("{{count}} things need attention", {
            count: flags.length,
          })}
          title={flags.map((f) => f.text).join("\n")}
          className="inline-flex items-center gap-1 rounded px-1 text-amber-600 hover:bg-amber-500/10"
          onClick={(e) => e.stopPropagation()}
        >
          <TriangleAlert className="size-4" />
          {flags.length > 1 && <span className="text-xs">{flags.length}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent
        className="max-w-xs space-y-1.5 text-sm"
        onClick={(e) => e.stopPropagation()}
      >
        {flags.map((flag) => (
          <p key={flag.code + flag.text}>{flag.text}</p>
        ))}
      </PopoverContent>
    </Popover>
  );
}
