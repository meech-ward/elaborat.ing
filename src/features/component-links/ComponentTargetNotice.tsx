import {useEffect, useRef, useState, type RefObject} from 'react'
import type {RenderedEditorApi} from '../rendered'
import {parseComponentFragment} from './target'
import {revealComponentChain} from './reveal'

/** Navigation scrolls without moving the caret. Focus requires a separate user action. */
export default function ComponentTargetNotice({hash, revision, api}: {
  hash: string; revision: string | number; api: RefObject<RenderedEditorApi | null>
}) {
  const [focusRequest, setFocusRequest] = useState(0)
  const [status, setStatus] = useState<'loading'|'shown'|'hidden'|'missing'>('loading')
  const lastFocus = useRef(focusRequest)
  useEffect(() => {
    let live = true
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
    const steps = parseComponentFragment(hash)
    const focus = focusRequest !== lastFocus.current
    lastFocus.current = focusRequest
    const run = async () => {
      const state = steps ? await revealComponentChain(() => api.current?.componentSurface?.(), steps, focus, signal) : 'missing'
      if (live) setStatus(state)
    }
    void run().catch(() => {if (live) setStatus('missing')})
    return () => {live = false; controller.abort()}
  }, [api, hash, revision, focusRequest])
  return <div role="status" className="shrink-0 border-b border-border bg-panel px-3 py-2 text-sm">
    {status === 'shown' ? <>Linked component in view. <button type="button" className="underline" onClick={() => setFocusRequest(value => value + 1)}>Focus component</button></> :
      status === 'loading' ? 'Finding the linked component…' :
      status === 'hidden' ? 'The linked content is hidden in this component. Its container is in view.' :
        'This component link could not be matched in the current document.'}
  </div>
}
