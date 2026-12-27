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
