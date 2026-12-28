/** Everything a live note adds to its header. Loads when the first note goes live. */
import { useEffect, useRef } from "react"
import "./live.css"
import { ChangesButton } from "./Changes"
import type { LiveControlProps } from "./header"
import { PeopleButton } from "./People"
import { NativeMenu, PhoneTitle, StateButton } from "./StateMenu"

export { LiveNotice } from "./LiveNotice"
export { PhoneTitle }

/** Before the view switch on the tab line: what changed, who is here, and how the text is saved. */
export function LineControls(props: LiveControlProps) {
  useCloseOnLeave(props)
  const { binding } = props.note.live
  return (
    <>
      <ChangesButton {...props} />
      {binding && <PeopleButton binding={binding} tight={props.saves} open={props.open} setOpen={props.setOpen} />}
      <StateButton {...props} />
    </>
  )
}
/** Beside the name on a phone. */
export function PhoneControls(props: LiveControlProps) {
  useCloseOnLeave(props)
  const { binding } = props.note.live
  return (
    <>
      <ChangesButton {...props} round />
      {binding && <PeopleButton binding={binding} round tight={props.saves} open={props.open} setOpen={props.setOpen} />}
    </>
  )
}
/** The phone app has a header of its own: only what is opened from its file menu shows here. */
export function NativeControls(props: LiveControlProps) {
  useCloseOnLeave(props)
  return (
    <>
      <NativeMenu {...props} />
      <div hidden={props.open !== "changes"}>{props.open === "changes" && <ChangesButton {...props} round />}</div>
    </>
  )
}
function useCloseOnLeave({ setOpen }: LiveControlProps) {
  const close = useRef(setOpen)
  useEffect(() => {
    const now = close.current
    return () => now(null)
  }, [])
}
