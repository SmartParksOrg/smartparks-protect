import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { CommandPreview } from "@/api/types";

export type PreviewBody = {
  action_key: string;
  parameters: Record<string, unknown>;
  route_data_source_id?: string | null;
  typed_name?: string | null;
};

/** The value once it has stood still for a moment, so typing does not ask the server per key. */
function useSettled<T>(value: T, ms = 300): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

/**
 * What a command would be before it is sent (decisions D443 to D449): the server encodes it
 * from the table of the device's own firmware, names the risk and says whether the downlink
 * gate lets it through. Nothing is sent or stored.
 */
export function useCommandPreview(deviceId: string, body: PreviewBody | null) {
  const settled = useSettled(body ? JSON.stringify(body) : null);
  return useQuery({
    queryKey: queryKeys.commandPreview(deviceId, settled),
    queryFn: () =>
      api.post<CommandPreview>(`/api/v1/devices/${deviceId}/commands/preview`, {
        body: JSON.parse(settled as string),
      }),
    enabled: settled !== null,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
  });
}
