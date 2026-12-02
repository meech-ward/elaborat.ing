/** Named D2 diagnostics for the entry file; other virtual files keep their own names. */
export function d2ErrorLines(path: string, message: string): string[] | null {
  try {
    const errors: unknown = JSON.parse(message)
    if (Array.isArray(errors) && errors.length && errors.every((error) => typeof error?.errmsg === "string")) {
      return errors.map(({ errmsg }: { errmsg: string }) => errmsg.replace(/^index\.d2:/, () => `${path}:`))
    }
  } catch {
    // Runtime and transport failures carry plain messages.
  }
  return null
}
