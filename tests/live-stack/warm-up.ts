import { API_URL, person, project, PUBLISHABLE_KEY, sleep, switchLive } from "./stack.ts"

/**
 * The first request to an Edge Function on a new stack downloads its packages.
 * Wait here until the two these tests need answer, so that no test measures it.
 */
export default async function warmUp() {
  await switchLive("on")
  const ann = await person("Warm"),
    note = await project(ann, { "note.md": "Warm.\n" }),
    token = await ann.token()
  const call = (name: string, body: unknown) =>
    fetch(`${API_URL}/functions/v1/${name}`, {
      method: "POST",
      headers: { apikey: PUBLISHABLE_KEY, authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(body),
    })
  for (const [name, body] of [
    ["live-notes", { action: "open", project_id: note.project, file_id: note.id }],
    ["mcp-server", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }],
  ] as const) {
    const started = Date.now()
    for (let answer = ""; ; ) {
      const at = Date.now()
      const response = await call(name, body).catch((error: unknown) => String(error))
      if (typeof response !== "string" && response.ok) {
        await response.text()
        console.log(`${name} answered ${at - started} ms after it was first asked, in ${Date.now() - at} ms`)
        break
      }
      answer = typeof response === "string" ? response : `${response.status} ${await response.text()}`
      if (Date.now() - started > 180_000) throw new Error(`${name} does not answer: ${answer.slice(0, 500)}`)
      await sleep(1000)
    }
    const again = Date.now()
    await (await call(name, body)).text()
    console.log(`${name} asked again: ${Date.now() - again} ms`)
  }
}
