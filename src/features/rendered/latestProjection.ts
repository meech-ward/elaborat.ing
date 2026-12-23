/** Presentation only: one running task and one newest waiting input per view. */
export function latestProjection<A extends unknown[], R>(run: (...args: A) => Promise<R>) {
  type Job = { args: A; resolve: (value: R | null) => void; reject: (error: unknown) => void }
  let running = false
  let pending: Job | null = null
  const start = async (job: Job) => {
    running = true
    try { job.resolve(await run(...job.args)) } catch (error) { job.reject(error) }
    finally {
      running = false
      const next = pending
      pending = null
      if (next) void start(next)
    }
  }
  return {
    request(...args: A): Promise<R | null> {
      return new Promise((resolve, reject) => {
        const job = { args, resolve, reject }
        if (running) { pending?.resolve(null); pending = job }
        else void start(job)
      })
    },
    cancel() { pending?.resolve(null); pending = null },
  }
}
