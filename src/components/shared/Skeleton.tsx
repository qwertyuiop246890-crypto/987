import { cn } from '../../lib/utils';

export const SkeletonLine = ({ width = 'w-full', height = 'h-4' }: { width?: string; height?: string }) => (
  <div className={cn('animate-pulse bg-ink/10 rounded-xl', width, height)} />
);

export const SkeletonOrderRow = () => (
  <div className="bg-card-white p-4 rounded-2xl card-shadow space-y-2">
    <div className="flex justify-between">
      <SkeletonLine width="w-1/3" height="h-4" />
      <SkeletonLine width="w-1/5" height="h-4" />
    </div>
    <SkeletonLine width="w-2/3" height="h-3" />
    <SkeletonLine width="w-1/2" height="h-3" />
  </div>
);

export const SkeletonCustomerRow = () => (
  <div className="bg-card-white p-4 rounded-2xl card-shadow flex items-center gap-4">
    <div className="animate-pulse bg-ink/10 rounded-full w-10 h-10 flex-shrink-0" />
    <div className="flex-1 space-y-2">
      <SkeletonLine width="w-1/3" height="h-4" />
      <SkeletonLine width="w-1/2" height="h-3" />
    </div>
  </div>
);

export const SkeletonList = ({ type, count = 5 }: { type: 'order' | 'customer'; count?: number }) => (
  <div className="space-y-3">
    {Array.from({ length: count }).map((_, i) => (
      <div key={i}>
        {type === 'order' ? <SkeletonOrderRow /> : <SkeletonCustomerRow />}
      </div>
    ))}
  </div>
);
