export default function EventRelatedSkeleton({ compactTitle }: { compactTitle: boolean }) {
  return (
    <div aria-hidden="true" className="flex animate-pulse items-center gap-3 rounded-lg p-2 motion-reduce:animate-none">
      <div className="size-[42px] shrink-0 rounded-sm bg-muted" />
      <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="h-3 w-3/4 rounded-sm bg-muted" />
          {!compactTitle && <div className="h-3 w-1/2 rounded-sm bg-muted" />}
        </div>
        <div className="flex min-w-13 shrink-0 justify-end">
          <div className="h-5 w-10 rounded-sm bg-muted" />
        </div>
      </div>
    </div>
  )
}
