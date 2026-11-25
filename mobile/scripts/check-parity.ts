import { readdirSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import * as z from "zod/mini"
import inventory from "../parity.json"

const label = z.string().check(z.minLength(1))
const paths = z.array(label).check(z.minLength(1))
const row = z.strictObject({
  name: label,
  delivery: z.enum(["shared", "host-only", "development-only", "native"]),
  surfaces: paths,
  checks: paths,
  boundary: z.optional(label),
  deviceCheck: z.optional(label),
})

// These suites are executed by the web, mobile, or Edge Function CI jobs.
function isCiSuite(path: string) {
  return /^tests\/(?:browser|mobile)\/.+\.spec\.tsx?$/.test(path)
    || /^(?:src|worker|vite-plugins|mobile\/src)\/.+\.test\.tsx?$/.test(path)
    || /^supabase\/functions\/.+(?:\.test|_test)\.ts$/.test(path)
}

export function checkParity(root: string, manifest: unknown) {
  const areas = z.parse(z.array(row), manifest)
  const errors: string[] = []
  const covered = new Set(areas.flatMap(area => area.surfaces))
  const routes = new Bun.Glob("src/routes/**/*.{js,jsx,ts,tsx}").scanSync({ cwd: root, onlyFiles: true })
  for (const route of routes) {
    if (route.split("/").some(part => part.startsWith("-"))) continue
    if (!covered.has(route)) errors.push(`Map route ${route} to its delivery mode and acceptance suite in mobile/parity.json.`)
  }
  for (const dir of readdirSync(join(root, "src/features"), { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    const surface = `src/features/${dir.name}`
    if (covered.has(surface)) continue
    // A shared feature with a matching browser journey needs no duplicate inventory entry.
    const suite = `tests/browser/${dir.name}.spec.ts`
    if (statSync(join(root, suite), { throwIfNoEntry: false })?.isFile()) {
      areas.push({ name: dir.name, delivery: "shared", surfaces: [surface], checks: [suite] })
    } else {
      errors.push(`Map ${surface} in mobile/parity.json or add its shared browser journey at ${suite}.`)
    }
  }

  for (const area of areas) {
    for (const surface of area.surfaces) {
      if (!statSync(join(root, surface), { throwIfNoEntry: false })) errors.push(`${area.name}: replace or remove missing surface ${surface}.`)
    }
    for (const check of area.checks) {
      if (check.split("/").includes("..") || !isCiSuite(check) || !statSync(join(root, check), { throwIfNoEntry: false })?.isFile()) {
        errors.push(`${area.name}: reference an existing CI test suite instead of ${check}.`)
      }
    }
    if (area.delivery === "shared" && !area.checks.some(check => check.startsWith("tests/browser/"))) {
      errors.push(`${area.name}: include the workbench browser journey users rely on.`)
    }
    if (area.delivery === "native" && !area.deviceCheck) errors.push(`${area.name}: describe the device acceptance check.`)
    if (area.delivery.endsWith("-only") && !area.boundary) errors.push(`${area.name}: explain which host or development service this surface requires.`)
  }
  return { areas, errors }
}

const phoneSpec = z.object({
  file: label,
  tests: z.array(z.object({
    projectName: label, expectedStatus: label, results: z.array(z.object({ status: label })),
  })),
})
type PhoneSuite = { specs: z.infer<typeof phoneSpec>[]; suites?: PhoneSuite[] }
const suiteSchema: z.ZodMiniType<PhoneSuite> = z.lazy(() => z.object({ specs: z.array(phoneSpec), suites: z.optional(z.array(suiteSchema)) }))
const reportSchema = z.object({ config: z.object({ rootDir: label }), suites: z.array(suiteSchema) })

/** Only a finished, passing phone run counts toward a shared feature. */
export function checkPhoneResults(root: string, areas: z.infer<typeof row>[], testRoot: string, suites: PhoneSuite[]) {
  const coverage = new Map([["iphone-webkit", new Set<string>()], ["android-chromium", new Set<string>()]])
  function visit(suite: PhoneSuite) {
    for (const spec of suite.specs) {
      const file = relative(root, resolve(testRoot, spec.file))
      for (const test of spec.tests) {
        if (test.expectedStatus !== "passed" || test.results.at(-1)?.status !== "passed") continue
        coverage.get(test.projectName.replace(/-shared$/, ""))?.add(file)
      }
    }
    suite.suites?.forEach(visit)
  }
  suites.forEach(visit)
  const gaps: string[] = []
  for (const area of areas.filter(area => area.delivery === "shared")) {
    for (const [phone, passed] of coverage) {
      if (!area.checks.some(path => passed.has(path))) {
        gaps.push(`${area.name}: no passing ${phone} journey in its listed checks. Add a phone spec or tag a shared browser test @mobile-parity.`)
      }
    }
  }
  return gaps
}

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../..")
  const { areas, errors } = checkParity(root, inventory)
  const flag = Bun.argv.indexOf("--phone-results")
  if (flag !== -1) {
    const report = z.parse(reportSchema, await Bun.file(Bun.argv[flag + 1]).json())
    errors.push(...checkPhoneResults(root, areas, report.config.rootDir, report.suites))
  }
  if (errors.length > 0) {
    for (const message of errors) console.error(message)
    process.exitCode = 1
  } else {
    if (Bun.argv.includes("--list")) {
      for (const area of areas) {
        console.log(`\n[${area.delivery}] ${area.name}\n  ${area.surfaces.join(", ")}\n  ${area.checks.join(", ")}`)
        if (area.boundary) console.log(`  ${area.boundary}`)
        if (area.deviceCheck) console.log(`  On device: ${area.deviceCheck}`)
      }
    }
    console.log(`Mobile parity inventory covers ${areas.length} areas. Browser jobs run the shared suites. Record installed-device results separately.`)
  }
}
