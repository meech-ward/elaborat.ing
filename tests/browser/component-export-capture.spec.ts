import {readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {expect, test} from './fixtures.ts'
import {PREVIEW_CHILD_CSP} from '../../src/features/rendered/protocol.ts'
import type {captureComponent} from '../../src/preview/modules/capture.ts'

const require = createRequire(import.meta.url)
const ns = join(process.cwd(), 'dist-sandbox')
const versions = JSON.parse(readFileSync(join(ns, 'frame/versions.json'), 'utf8')) as {versions: Array<{folder:string}>}
const moduleCode = readFileSync(join(ns,versions.versions[0].folder,'capture.js'),'utf8').replace(/<\/script/gi,'<\\/script')
const bytes = readFileSync(require.resolve('@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2')).toString('base64')
const css = `@font-face{font-family:'Probe Face';font-weight:300 700;font-style:normal;font-display:swap;src:url(data:font/woff2;base64,${bytes}) format('woff2')}`
const fixture = `<style data-export-fonts>${css}</style><style>
body{margin:0}.card{background:white;position:relative;width:360px;height:120px}.font{font:18px "Probe Face"}
.row{display:flex;gap:8px;position:absolute;top:40px}.row>*{display:block;width:16px;height:16px;flex:none}
.mask{background:rgb(226,130,39);mask-image:linear-gradient(90deg,black 50%,transparent 50%)}
.decoration:before{content:"";display:block;width:16px;height:16px;background:rgb(59,81,174)}
.modern{background:oklch(70% .14 128)}.controls{position:absolute;left:0;bottom:0;display:flex}.controls>*{width:100px;height:24px;box-sizing:border-box}
</style><article class="card"><span class="font">Wavy visual 1234</span><div class="row"><canvas width="16" height="16"></canvas><img alt=""><svg viewBox="0 0 16 16"><rect width="16" height="16" fill="#b32262"/></svg><span class="decoration"></span><span class="mask"></span><span class="modern"></span></div>
<div class="controls"><textarea>default private value</textarea><select><option>First private option</option><option>Another private option</option></select></div>
<aside hidden style="position:absolute;background:black;inset:0">Hidden</aside></article>`

test('the shipped frame capture stays origin-clean and private at desktop and phone widths offline', async ({page, context}) => {
  const requests: string[] = []
  page.on('request',request => {if (/^https?:/.test(request.url())) requests.push(request.url())})
  await context.setOffline(true)
  await page.setContent('<iframe sandbox="allow-scripts allow-forms" title="Capture"></iframe>')
  const source = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${PREVIEW_CHILD_CSP}">${fixture}<script>window.elaboratingFrameModule=(_name, load)=>{const module={exports:{}}; load(undefined,module,module.exports);window.capture=module.exports.captureComponent};${moduleCode}</script>`
  await page.locator('iframe').evaluate((element, src) => {(element as HTMLIFrameElement).srcdoc=src}, source)
  const frame = page.frames()[1]
  await frame.waitForFunction(()=>'capture' in window)
  const result = await frame.evaluate(async () => {
    const capture = (window as unknown as {capture:typeof captureComponent}).capture
    const root = document.querySelector<HTMLElement>('.card')!
    const font = root.querySelector<HTMLElement>('.font')!
    await document.fonts.load('18px "Probe Face"')
    const icon = root.querySelector('canvas')!
    const pen = icon.getContext('2d')!
    pen.fillStyle='#3f83bb';pen.fillRect(0,0,16,16)
    const image = root.querySelector('img')!
    image.src=icon.toDataURL();await image.decode()
    const field=root.querySelector('textarea')!
    field.focus()
    const scroll=window.scrollY
    const take=async () => {
      const result=await capture(root,()=>{})
      if (!result) throw new Error('Fixture did not create a visual capture.')
      const read=new FileReader()
      const data=await new Promise<string>((resolve,reject)=>{
        read.onload=()=>resolve(String(read.result));read.onerror=()=>reject(read.error)
        read.readAsDataURL(new Blob([result.png],{type:'image/png'}))
      })
      const decoded=new Image()
      decoded.src=data;await decoded.decode()
      const canvas=document.createElement('canvas')
      canvas.width=decoded.width;canvas.height=decoded.height
      const ctx=canvas.getContext('2d')!
      ctx.drawImage(decoded,0,0)
      return {data, width:result.width, pixels:result.pixelWidth,
        row:[...ctx.getImageData(0,0,decoded.width,50).data].join(','),
        samples:[8,32,56,80,99,109,126].map(x=>[...ctx.getImageData(x*2,96,1,1).data])}
    }
    const before=await take()
    field.value='Edited private draft'
    root.querySelector('select')!.selectedIndex=1
    const edited=await take()
    font.style.fontFamily='serif'
    const alternate=await take()
    root.style.width='240px'
    const narrow=await take()
    const cancel=new AbortController()
    const pending=capture(root,()=>cancel.signal.throwIfAborted(),cancel.signal)
    cancel.abort()
    let aborted=false
    try {await pending} catch {aborted=cancel.signal.aborted}
    return {origin:self.origin,bytesEqual:before.data===edited.data,fontChanged:before.row!==alternate.row,
      focus:document.activeElement===field&&window.scrollY===scroll,samples:before.samples,
      widths:[before.width,before.pixels,narrow.width,narrow.pixels],aborted}
  })
  expect(result).toEqual({origin:'null',bytesEqual:true,fontChanged:true,focus:true,aborted:true,widths:[360,720,240,480],
    samples:[[63,131,187,255],[63,131,187,255],[179,34,98,255],[59,81,174,255],[226,130,39,255],[255,255,255,255],[133,174,71,255]]})
  expect(requests).toEqual([])
})
