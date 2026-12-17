import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Download, FileArchive, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

import { api, downloadFile } from "@/api/client";
import { queryKeys } from "@/api/queryKeys";
import type { FeatureFileListed } from "@/api/types";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useMutationToast } from "@/hooks/useMutationToast";
import { formatTime } from "@/lib/format";

/**
 * The files the project's features were imported from (decision D488): each kept as it was
 * uploaded, to download, or to delete. Deleting takes only the file: the features made from
 * it stay and can still be restored to what it gave them. Shown when there is a file.
 */
export function FeatureFilesCard({
  projectId,
  canWrite,
}: {
  projectId: string;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const key = [...queryKeys.features(projectId), "files"];
  const files = useQuery({
    queryKey: key,
    queryFn: () =>
      api.get<FeatureFileListed[]>(
        `/api/v1/projects/${projectId}/feature-files`,
      ),
  });
  const [removing, setRemoving] = useState<FeatureFileListed | null>(null);
  const remove = useMutationToast({
    mutationFn: (id: string) =>
      api.delete(`/api/v1/projects/${projectId}/feature-files/${id}`),
    invalidate: [queryKeys.features(projectId)],
    success: t("File deleted"),
    onSuccess: () => setRemoving(null),
  });
  const rows = files.data ?? [];
  if (rows.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <FileArchive className="size-4" /> {t("Import files")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="divide-y rounded-md border text-sm">
          {rows.map((file) => (
            <li key={file.id} className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {file.filename}
                </span>
                <span className="text-xs text-muted-foreground">
                  {[
                    t("{{count}} features", { count: file.features }),
                    `${(file.size_bytes / 1024).toFixed(0)} kB`,
                    file.crs,
                    formatTime(file.created_at),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("Download")}
                title={t("Download")}
                onClick={() =>
                  downloadFile(
                    `/api/v1/projects/${projectId}/feature-files/${file.id}/download`,
                    file.filename,
                  ).catch((e: Error) => toast.error(e.message))
                }
              >
                <Download className="size-4" />
              </Button>
              {canWrite && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("Delete file")}
                  title={t("Delete file")}
                  onClick={() => setRemoving(file)}
                >
                  <Trash2 className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t("Delete file")}
        description={t(
          "{{name}} is removed from the server. The features made from it stay, and can still be restored to what the file gave them.",
          { name: removing?.filename ?? "" },
        )}
        confirmLabel={t("Delete")}
        onConfirm={() => removing && remove.mutate(removing.id)}
        pending={remove.isPending}
      />
    </Card>
  );
}
