/** 4B 浅色骨架屏：与真实空状态严格分离（加载中不出假空文案）。 */
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" data-testid="list-skeleton">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="animate-pulse rounded-xl border border-[var(--color-duo-swan)] bg-white px-4 py-3 shadow-sm">
          <div className="h-4 w-2/5 rounded bg-[var(--color-duo-polar)]" />
          <div className="mt-2 h-3 w-3/4 rounded bg-[var(--color-duo-polar)]" />
          <div className="mt-2 h-3 w-1/3 rounded bg-[var(--color-duo-polar)]" />
        </div>
      ))}
    </div>
  );
}

export function ContractSkeleton() {
  return (
    <div className="space-y-6" aria-busy="true" data-testid="contract-skeleton">
      <div className="animate-pulse rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
        <div className="h-6 w-1/3 rounded bg-[var(--color-duo-polar)]" />
        <div className="mt-3 h-4 w-2/3 rounded bg-[var(--color-duo-polar)]" />
        <div className="mt-2 h-4 w-1/2 rounded bg-[var(--color-duo-polar)]" />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="animate-pulse rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <div className="h-5 w-1/4 rounded bg-[var(--color-duo-polar)]" />
          <div className="mt-4 h-4 w-full rounded bg-[var(--color-duo-polar)]" />
          <div className="mt-2 h-4 w-5/6 rounded bg-[var(--color-duo-polar)]" />
          <div className="mt-2 h-4 w-2/3 rounded bg-[var(--color-duo-polar)]" />
        </div>
        <div className="animate-pulse rounded-3xl border border-[var(--color-duo-swan)] bg-white p-5 shadow-sm">
          <div className="h-5 w-1/4 rounded bg-[var(--color-duo-polar)]" />
          <div className="mt-4 h-4 w-full rounded bg-[var(--color-duo-polar)]" />
          <div className="mt-2 h-4 w-4/6 rounded bg-[var(--color-duo-polar)]" />
          <div className="mt-2 h-4 w-3/6 rounded bg-[var(--color-duo-polar)]" />
        </div>
      </div>
    </div>
  );
}
