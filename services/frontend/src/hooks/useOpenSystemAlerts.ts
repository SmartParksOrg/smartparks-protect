import { useQuery } from "@tanstack/react-query";

import { api } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { Alert, Page } from "@/api/types";
import { scopeBase } from "@/lib/rules";

const QUERY = { status: "open", limit: 200 };
/** The open system alerts of the server, as the System alerts page reads them (the same query,
 * so both stay in step). Server admins only: the endpoint is theirs. */
export function useOpenSystemAlerts(enabled = true) {
  return useQuery({
    queryKey: queryKeys.alerts("server", QUERY),
    queryFn: () =>
      api.get<Page<Alert>>(`${scopeBase("server")}/alerts`, { query: QUERY }),
    refetchInterval: 60_000,
    enabled,
  });
}
