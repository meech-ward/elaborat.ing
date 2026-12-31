import { useEffect, useState } from "react"

/** True once `value` was true for `ms` without a break. With 0 it is `value` itself. */
export function useStays(value: boolean, ms: number): boolean {
  const [stayed, setStayed] = useState(false)
  if (!value && stayed) setStayed(false)
  useEffect(() => {
    if (!value || !ms) return
    const timer = setTimeout(() => setStayed(true), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return value && (stayed || !ms)
}

/** True while `value` is, and until it was false for `ms` without a break. */
export function useLingers(value: boolean, ms: number): boolean {
  const [lingers, setLingers] = useState(value)
  if (value && !lingers) setLingers(true)
  useEffect(() => {
    if (value || !lingers) return
    const timer = setTimeout(() => setLingers(false), ms)
    return () => clearTimeout(timer)
  }, [value, lingers, ms])
  return value || lingers
}
