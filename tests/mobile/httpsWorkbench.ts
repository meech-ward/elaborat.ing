import { SUPABASE } from "../browser/fake-supabase.ts"
import { APP_URL } from "../browser/urls.ts"

// The native bridge requires a trusted HTTPS top document. The phone web server runs
// beside the HTTP preview so desktop and phone fixtures can keep separate backend origins.
const url = new URL(APP_URL)
url.protocol = "https:"
url.port = String(Number(url.port) + 3)
export const phoneOrigin = url.origin
export const phoneBackend = SUPABASE.replace("http:", "https:")
