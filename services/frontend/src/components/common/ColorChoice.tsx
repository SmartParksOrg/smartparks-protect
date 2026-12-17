import { Dices, RotateCcw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { featureColor, randomFeatureColor } from "@/lib/featureColors";

/**
 * A feature's colour as a swatch (decision D487): a tap opens the picker, a random colour and
 * the usual one. `null` is the usual colour. Without `onChange` the swatch only shows. The
 * picker's colour is held while the popover is open and given once when it closes, since the
 * browser reports every step of a drag; the dice and the reset are given at once.
 */
export function ColorChoice({
  value,
  onChange,
  disabled,
}: {
  value: string | null;
  onChange?: (color: string | null) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? value;
  const swatch = (
    <span
      className="block size-4 rounded-full border border-black/20"
      style={{ background: featureColor(shown) }}
    />
  );
  if (!onChange) return swatch;
  const give = (color: string | null) => {
    setDraft(null);
    if (color !== value) onChange(color);
  };
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open && draft !== null) give(draft);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          disabled={disabled}
          aria-label={t("Colour")}
          title={t("Colour")}
        >
          {swatch}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex w-auto items-center gap-1 p-2"
      >
        <input
          type="color"
          className="h-8 w-10 cursor-pointer rounded-md border bg-transparent p-0.5"
          aria-label={t("Pick a colour")}
          title={t("Pick a colour")}
          value={featureColor(shown)}
          onChange={(e) => setDraft(e.target.value.toLowerCase())}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          aria-label={t("Random colour")}
          title={t("Random colour")}
          onClick={() => give(randomFeatureColor())}
        >
          <Dices className="size-4" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-8"
          disabled={shown === null}
          aria-label={t("Usual colour")}
          title={t("Usual colour")}
          onClick={() => give(null)}
        >
          <RotateCcw className="size-4" />
        </Button>
      </PopoverContent>
    </Popover>
  );
}
