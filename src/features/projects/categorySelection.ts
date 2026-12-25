import { z } from "zod/mini"

/** The address names one category by its id, never by the ones it is inside, so moving it keeps the address. It grants no access. */
export const categorySelectionSchema = z.catch(z.optional(z.union([z.literal("all"), z.literal("uncategorized"), z.uuid()])), undefined)

export function categorySelection(value: unknown): string | undefined {
  return categorySelectionSchema.parse(value)?.toLowerCase()
}
