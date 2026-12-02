import {expect, test} from 'bun:test'
import {unzipSync, strFromU8} from 'fflate'
import {buildNotionExport, frozenNotionWorkspace, notionExportName, type NotionWorkspace} from './notionExport'
import type {WorkspaceFile} from '../workbench/workspaceStore'
import {imageObjectKeys} from '../images/types'

const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=='), char => char.charCodeAt(0))
const file = (path: string, content = ''): WorkspaceFile => ({path, content, savedContent: content,
  revision: '1', size: content.length, draft: false, unsynced: false, conflict: false, server: null})

test('Notion ZIP includes current root and child drafts plus byte-exact deduplicated image copies, with no export metadata pages', async () => {
  const reads: string[] = []
  const client: NotionWorkspace = {read: async path => {
    reads.push(path)
    if (path === 'details.md') return file(path, 'Old saved text')
    if (path === 'images/a.png') return {...file(path), kind: 'image'}
    throw new Error(`Unexpected export read: ${path}`)
  }, readImage: async () => new Blob([png], {type: 'image/png'})}
  // The frozen adapter verifies the asset identity before reading by path.
  const asset = {id: 'e16f0557-18dc-4a4b-87e7-2230ac4fb124', ...imageObjectKeys('e81a09f3-5594-4f97-aae5-bcd3d09592fa', 'e16f0557-18dc-4a4b-87e7-2230ac4fb124'),
    media_type: 'image/png' as const, width: 1, height: 1, byte_length: png.length, sha256: 'a'.repeat(64), preview_type: 'image/png' as const, preview_byte_length: png.length}
  const read = client.read
  client.read = async path => {const result = await read(path); return path === 'images/a.png' ? {...result, asset} : result}
  const source = '# Current title\n\n![First](images/a.png)\n\n<Document src="details.md" title="Details" defaultCollapsed />\n\n![Again](images/a.png)'
  const output = await buildNotionExport({path: 'launch.mdx', source, client,
    sources: new Map([['details.md', 'The current child draft.\n\n![Child](images/a.png)']])})
  const zip = unzipSync(output.bytes)
  expect(Object.keys(zip).filter(path => path.endsWith('.html'))).toEqual(['launch.html'])
  expect(Object.keys(zip)).toHaveLength(2)
  const imagePath = Object.keys(zip).find(path => path.startsWith('assets/'))!
  expect(zip[imagePath]).toEqual(png)
  const html = strFromU8(zip['launch.html'])
  expect(html).toContain('<h1>Current title</h1>')
  expect(html).toContain('The current child draft.')
  expect(html).not.toContain('Old saved text')
  expect(html.match(new RegExp(imagePath.replaceAll('.', '\\.'), 'g'))).toHaveLength(3)
  expect(html).not.toContain('data:')
  expect(reads).not.toContain('launch.mdx')
  expect(output).toMatchObject({filename: 'launch-notion.zip', documentCount: 2, assetCount: 1, diagnostics: []})
})

test('circular, missing and computed embeds preserve readable diagnostics without traversing unrelated files', async () => {
  const reads: string[] = []
  const client = {read: async (path: string) => {reads.push(path); if (path === 'root.mdx') return file(path, '<Document src="root.mdx" />'); throw new Error('Missing')}}
  const output = await buildNotionExport({path: 'root.mdx', source: '# Export\n\n<Document src="root.mdx" />\n\n<Document src="missing.md" />\n\n<Document src={secret} />', client})
  expect(output.diagnostics).toHaveLength(3)
  expect(reads).toEqual(['root.mdx', 'missing.md'])
  const html = strFromU8(unzipSync(output.bytes)['root.html'])
  expect(html).toContain('root.mdx')
  expect(html).toContain('missing.md')
  expect(html).toContain('src={secret}')
})

test('snapshot DOM is sanitized, packaged locally and asked for only once per document', async () => {
  const source = '<CustomOne />\n\n<CustomTwo />'
  let captures = 0
  const output = await buildNotionExport({path: 'note.mdx', source, client: {read: async path => file(path)},
    snapshot: async () => {captures++; return [
      {from: 0, to: 13, html: '<h2>Rendered component</h2><script>secret()</script>'},
      {from: 15, to: 28, html: '<p>Second component</p>'},
    ]}})
  expect(captures).toBe(1)
  const html = strFromU8(unzipSync(output.bytes)['note.html'])
  expect(html).toContain('Rendered component')
  expect(html).toContain('Second component')
  expect(html).not.toContain('<script>')
  expect(html).not.toContain('secret()')
})

test('frozen assets read immutable IDs and refuse a replacement race when no immutable reader exists', async () => {
  const first = {...file('a.png'), kind: 'image' as const, asset: {id: 'old'}} as WorkspaceFile
  const second = {...first, asset: {id: 'new'}} as WorkspaceFile
  let current = first
  const client = {read: async () => current, readImage: async () => {current = second; return new Blob([png])}}
  const frozen = frozenNotionWorkspace(client, new Map())
  await frozen.read('a.png')
  await expect(frozen.readImage!('a.png')).rejects.toThrow('changed during export')
  const ids: string[] = []
  const immutable = frozenNotionWorkspace({...client, readImageAsset: async id => {ids.push(id); return new Blob([png])}}, new Map())
  await immutable.readImage!('a.png')
  expect(ids).toEqual(['new'])
})

test('metadata-free images need an explicit revision-bound reader and never weaken private asset identity reads', async () => {
  const image = {...file('a.png'), kind: 'image' as const, revision: 'shared-file-version-3'}
  const client: NotionWorkspace = {read: async () => image, readImage: async () => {throw new Error('An unbound image read must not run')}}
  await expect(frozenNotionWorkspace(client, new Map()).readImage!('a.png')).rejects.toThrow('unavailable')
  const revisions: Array<[string, string | null, boolean | undefined]> = []
  const bound = {...client, readImageRevision: async (path: string, revision: string | null, preview?: boolean) => {
    revisions.push([path, revision, preview]); return new Blob([png], {type: 'image/png'})
  }}
  const shared = frozenNotionWorkspace(bound, new Map())
  await shared.readImage!('a.png', true)
  expect(revisions).toEqual([['a.png', 'shared-file-version-3', true]])
  const immutable = frozenNotionWorkspace({...bound,
    read: async () => ({...image, asset: {id: 'private-asset'}} as WorkspaceFile),
    readImageAsset: async id => {expect(id).toBe('private-asset'); return new Blob([png])},
  }, new Map())
  await immutable.readImage!('a.png')
  expect(revisions).toHaveLength(1)
  const controller = new AbortController()
  const canceled = frozenNotionWorkspace({...bound, readImageRevision: async () => {
    controller.abort(); return new Blob([png])
  }}, new Map(), controller.signal)
  await expect(canceled.readImage!('a.png')).rejects.toHaveProperty('name', 'AbortError')
})

test('unsafe names, oversized sources and cancellation are bounded before doing export work', async () => {
  expect(notionExportName('folder/.odd:name.mdx')).toBe('odd-name')
  const client = {read: async (path: string) => file(path)}
  await expect(buildNotionExport({path: '../secret.mdx', source: '', client})).rejects.toThrow('Choose')
  await expect(buildNotionExport({path: 'note.md', source: 'x'.repeat(2 * 1024 * 1024 + 1), client})).rejects.toThrow('source limit')
  const controller = new AbortController(); controller.abort()
  await expect(buildNotionExport({path: 'note.md', source: '', client, signal: controller.signal})).rejects.toHaveProperty('name', 'AbortError')
  await expect(frozenNotionWorkspace(client, new Map()).read('../secret.mdx')).rejects.toThrow('not a project file')
})

test('only opted-in exports link each embedded instance and drafts fall back to the saved root', async () => {
  const {parseComponentFragment} = await import('../component-links/target')
  const rootPath = 'root.mdx', childPath = 'child.mdx', widget = '<CustomForm />'
  const root = '# Root\n\n<Document src="child.mdx" />\n\nOther section.\n\n<Document src="child.mdx" />'
  const child = '# Child\n\n' + widget
  const ids = {root: crypto.randomUUID(), child: crypto.randomUUID()}
  const client: NotionWorkspace = {read: async path => ({...file(path, path === rootPath ? root : child),
    server: {id: path === rootPath ? ids.root : ids.child, version: 4}})}
  let captures = 0
  const workspace = {path: rootPath, source: root, client, snapshot: async () => {
    captures++
    return [{from:child.indexOf(widget), to:child.length, html:'',raster:{png,width:1,height:1,pixelWidth:1,pixelHeight:1}}]
  }}
  const html = async (options: Parameters<typeof buildNotionExport>[0]) =>
    strFromU8(unzipSync((await buildNotionExport(options)).bytes)['root.html'])
  expect(await html(workspace)).not.toContain('Open interactive component')
  const componentLinkRoot = 'https://example.test/s/' + 'a'.repeat(64)
  const linked = unzipSync((await buildNotionExport({...workspace, componentLinkRoot})).bytes)
  const images = Object.keys(linked).filter(key => key.startsWith('assets/'))
  expect(images).toHaveLength(1)
  expect(linked[images[0]]).toEqual(png)
  const output = strFromU8(linked['root.html'])
  expect(output.split(images[0])).toHaveLength(3)
  expect(captures).toBe(2) // One child capture in each of the two exports.
  const links = [...output.matchAll(/<a href="([^"]+)">Open interactive component<\/a>/g)].map(match => new URL(match[1]))
  expect(links).toHaveLength(2)
  const steps = links.map(link => parseComponentFragment(link.hash))
  expect(steps.map(chain => chain?.map(step => step[0]))).toEqual([[ids.root, ids.child], [ids.root, ids.child]])
  expect(steps[0]![0][3]).not.toBe(steps[1]![0][3])
  const draft = await html({...workspace, componentLinkRoot, sources: new Map([[childPath, child + '\nDraft']])})
  expect(draft).toContain('Open saved document')
  expect(draft).not.toContain('#component=')
})
