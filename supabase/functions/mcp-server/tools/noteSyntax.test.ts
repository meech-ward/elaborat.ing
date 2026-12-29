import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1.0.19'

import { noteSyntaxProblems, withSyntaxAdvice } from './noteSyntax.ts'
import { jsonResult } from './result.ts'

const problem = (content: string) => noteSyntaxProblems([{ path: 'a.mdx', content }])[0]?.message ?? null

Deno.test('an MDX note that will not render says why and where, in the words the app uses', () => {
  assertEquals(problem('# Fine\n\n**text**, \\<5ms, `{x}` and <b>bold</b>\n'), null)
  assertStringIncludes(problem('| a |\n| - |\n| <5ms |\n') ?? '', 'Invalid MDX: Unexpected character `5`')
  assertStringIncludes(problem('| a |\n| - |\n| <5ms |\n') ?? '', '(3:4)')
  assertStringIncludes(problem('Set {x here.\n') ?? '', 'closing brace')
  assertEquals(problem('Some <b>bold\n'), 'Invalid MDX: Expected a closing tag for `<b>` (1:6-1:9) before the end of `paragraph`')
})

Deno.test('only MDX notes are checked, and only so much text in one call', () => {
  assertEquals(noteSyntaxProblems([{ path: 'a.md', content: 'Some <b>bold\n' }, { path: 'c.d2', content: '<' }]), [])
  assertEquals(noteSyntaxProblems([{ path: 'long.mdx', content: '<'.padEnd(200_000) }, { path: 'b.mdx', content: '<5\n' }]).map(({ path }) => path), ['b.mdx'])
})

Deno.test('the advice comes after the result, which stays as it was for a client that reads it as JSON', () => {
  const result = withSyntaxAdvice(jsonResult({ status: 'saved' }), [{ path: 'a.mdx', message: 'Invalid MDX: x (1:1)' }])
  const [json, advice] = result.content as { type: 'text'; text: string }[]
  assertEquals(JSON.parse(json.text), { status: 'saved' })
  assertStringIncludes(advice.text, 'a.mdx will not render. Invalid MDX: x (1:1)')
})
