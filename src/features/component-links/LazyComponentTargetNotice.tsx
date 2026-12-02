import {lazy, Suspense, type ComponentProps} from 'react'
const Notice = lazy(() => import('./ComponentTargetNotice'))
export function LazyComponentTargetNotice(props: ComponentProps<typeof Notice>) {
  return <Suspense fallback={null}><Notice {...props} /></Suspense>
}
