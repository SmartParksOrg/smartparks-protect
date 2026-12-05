import type { ReactNode } from "react";

export function PageHeader({ title, description, actions, leading }: { title: string; description?: string; actions?: ReactNode; leading?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3 short:gap-2 short:py-1.5 md:px-6">
      <div className="flex min-w-0 items-center gap-3">
        {leading}
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">{title}</h1>
          {/* on a phone on its side the line under the title gives its height to the page */}
          {description && <p className="text-sm text-muted-foreground short:hidden">{description}</p>}
        </div>
      </div>
      {/* one row that scrolls sideways on a phone on its side: two rows of buttons took a third of its height */}
      {actions && <div className="flex flex-wrap items-center gap-2 short:max-w-full short:flex-nowrap short:overflow-x-auto short:[scrollbar-width:none] short:[&>*]:shrink-0">{actions}</div>}
    </div>
  );
}

export function Page({ children }: { children: ReactNode }) {
  return <div className="space-y-4 px-4 py-4 short:space-y-3 short:py-2 md:px-6">{children}</div>;
}
