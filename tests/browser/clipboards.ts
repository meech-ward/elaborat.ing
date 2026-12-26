/** What apps and pages put on the clipboard, by type, in the form each writes it. */
type Clip = Record<string, string>

const clip = (text: string, html: string): Clip => ({ "text/plain": text, "text/html": html })

const docsText = (text: string, style = "") =>
  `<span style="font-size:11pt;font-family:Arial,sans-serif;color:#000000;background-color:transparent;font-weight:400;font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre;white-space:pre-wrap;${style}">${text}</span>`
const docsParagraph = (inner: string) => `<p dir="ltr" style="line-height:1.38;margin-top:0pt;margin-bottom:0pt;">${inner}</p>`
const docsItem = (inner: string, level = 1, type = "disc") =>
  `<li dir="ltr" style="list-style-type:${type};font-size:11pt;font-family:Arial,sans-serif;" aria-level="${level}"><p dir="ltr" style="line-height:1.38;margin-top:0pt;" role="presentation">${inner}</p></li>`
const docsBox = (text: string, checked: boolean) =>
  `<li dir="ltr" role="checkbox" aria-checked="${checked}" style="list-style-type:none;" aria-level="1"><img src="data:image/png;base64,iVBORw0KGgo=" width="18.4px" height="18.4px" alt="${checked ? "" : "un"}checked" aria-roledescription="checkbox" /><p dir="ltr" style="display:inline-block;" role="presentation">${docsText(text)}</p></li>`
const docsList = (tag: "ul" | "ol", ...items: string[]) => `<${tag} style="margin-top:0;margin-bottom:0;padding-inline-start:48px;">${items.join("")}</${tag}>`
/** Google Docs puts everything in a `<b>` that is not bold. */
const docs = (text: string, inner: string) => clip(text, `<meta charset='utf-8'><meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1f0f1f0f">${inner}</b><br class="Apple-interchange-newline">`)

const wordItem = (list: number, level: number, marker: string, text: string) =>
  `<p class=MsoListParagraph style='text-indent:-18.0pt;mso-list:l${list} level${level} lfo${list + 1}'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>${text}<o:p></o:p></p>`

export const googleDocs = docs(
  "My title\nSome bold and italic text with a link.\n\nfirst\nsecond\ndeep\n\none\ntwo\nLast",
  `<h1 dir="ltr" style="line-height:1.38;margin-top:20pt;margin-bottom:6pt;">${docsText("My title", "font-size:20pt;")}</h1>` +
    docsParagraph(docsText("Some ") + docsText("bold ", "font-weight:700;") + docsText("and ") + docsText("italic", "font-style:italic;") + docsText(" text with ") + `<a href="https://example.com/a_b" style="text-decoration:none;">${docsText("a link", "color:#1155cc;text-decoration:underline;")}</a>` + docsText(".")) +
    `<br />${docsList("ul", docsItem(docsText("first")), docsItem(docsText("second")), docsList("ul", docsItem(docsText("deep"), 2, "circle")))}` +
    `<br />${docsList("ol", docsItem(docsText("one"), 1, "decimal"), docsItem(docsText("two"), 1, "decimal"))}${docsParagraph(docsText("Last"))}`,
)
export const googleDocsChecklist = docs("todo\ndone", docsList("ul", docsBox("todo", false), docsBox("done", true)))
export const googleDocsLine = docs("Some bold words", docsText("Some ") + docsText("bold", "font-weight:700;") + docsText(" words"))

export const word = clip(
  "Plan\r\nSome bold text.\r\n·\tfirst\r\no\tdeep\r\n1.\tone\r\n2.\ttwo\r\n",
  `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40"><head><meta name=Generator content="Microsoft Word 15"><style><!-- p.MsoNormal {margin:0cm;} @list l0 {mso-list-id:1;} --></style></head><body lang=EN-GB><!--StartFragment--><h1>Plan<o:p></o:p></h1><p class=MsoNormal>Some <b>bold</b> text.<o:p></o:p></p>${wordItem(0, 1, "·", "first")}${wordItem(0, 2, "o", "deep")}${wordItem(1, 1, "1.", "one")}${wordItem(1, 1, "2.", "two")}<p class=MsoNormal><o:p>&nbsp;</o:p></p><!--EndFragment--></body></html>`,
)

export const googleSheets = clip(
  "Name\tAge\nAda\t36\nBob\t",
  `<meta name="generator" content="Sheets"/><style type="text/css"><!--td {border: 1px solid #cccccc;}--></style><table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" data-sheets-root="1"><colgroup><col width="100"/><col width="100"/></colgroup><tbody><tr style="height:21px;"><td style="font-weight:bold;" data-sheets-value="{&quot;1&quot;:2}">Name</td><td style="text-align:right;">Age</td></tr><tr><td>Ada</td><td style="text-align:right;">36</td></tr><tr><td>Bob</td><td></td></tr></tbody></table>`,
)
export const googleSheetsCell = clip("Ada", `<meta name="generator" content="Sheets"/><style type="text/css"><!--td {border: 1px solid #cccccc;}--></style><span style="font-size:10pt;font-family:Arial;" data-sheets-root="1">Ada</span>`)
export const googleSheetsRow = clip(
  "Ada\t36\tLondon",
  `<meta name="generator" content="Sheets"/><style type="text/css"><!--td {border: 1px solid #cccccc;}--></style><table data-sheets-root="1" border="1"><tbody><tr style="height:21px;"><td>Ada</td><td>36</td><td>London</td></tr></tbody></table>`,
)
export const excel = clip(
  "Item\tCost\r\nTea|Mint\t3\r\n",
  `<html xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta name=ProgId content=Excel.Sheet><style><!--.xl65 {font-weight:700;} --></style></head><body><table border=0 cellpadding=0 cellspacing=0 width=174><!--StartFragment--><col width=87 span=2><tr height=21><td height=21 class=xl65 width=87>Item</td><td class=xl65 width=87>Cost</td></tr><tr height=21><td height=21>Tea|Mint</td><td align=right>3</td></tr><!--EndFragment--></table></body></html>`,
)

const vscodeLine = (text: string) => `<div><span style="color: #cccccc;">${text}</span></div>`
const vscode = (text: string, mode: string): Clip => ({
  ...clip(text, `<meta charset='utf-8'><div style="color: #cccccc;background-color: #1f1f1f;font-family: Menlo, Monaco, 'Courier New', monospace;font-weight: normal;font-size: 12px;line-height: 18px;white-space: pre;">${text.split("\n").map(vscodeLine).join("")}</div>`),
  "vscode-editor-data": JSON.stringify({ version: 1, isFromEmptySelection: false, multicursorText: null, mode }),
})
export const vscodeCode = vscode("const a = {\n  b: 1,\n};", "typescript")
export const vscodeLineOfCode = vscode("const a_b = c_d * 2;", "typescript")
export const vscodeMarkdown = vscode("# Plan\n\n- a\n- b\n", "markdown")
export const editorCode = clip(
  "def f(x):\n    return x * 2\n\nprint(f(2))",
  `<meta charset='utf-8'><div style="font-family: 'JetBrains Mono', monospace; white-space: pre;"><div><span>def</span> f(x):</div><div>    return x * 2</div><br><div>print(f(2))</div></div>`,
)

/** A web page's README, with the bar a page puts over its code. */
export const webPage = clip(
  "Install\nRun this:\n\nbun install\nThen see the docs.\n\nfast\nsmall",
  `<meta charset='utf-8'><div class="markdown-heading" style="font-size: 16px; font-style: normal; font-weight: 400;"><h2 class="heading-element" style="font-weight: 600;">Install</h2><a class="anchor" aria-label="Permalink: Install" href="https://example.com/#install"><svg aria-hidden="true"><path d="m7 0z"></path></svg></a></div><p dir="auto">Run <strong>this</strong>:</p><div class="highlight highlight-source-shell"><pre class="notranslate">bun install</pre><div><clipboard-copy aria-label="Copy" role="button"><svg aria-hidden="true"></svg></clipboard-copy></div></div><p>Then see the <a href="https://example.com/docs/x.md">docs</a>.</p><blockquote><p>Quoted</p></blockquote><ul><li><strong>fast</strong></li><li class="task-list-item"><input type="checkbox" disabled checked> small</li></ul><hr>`,
)
/** An answer in a chat, copied from the page: its text says nothing of what it shows. */
export const chatPage = clip(
  "Steps\nFirst do this:\nbash\nnpm i\nThen that.",
  `<meta charset='utf-8'><h3 style="font-weight: 600;">Steps</h3><ol><li><p>First <strong>do</strong> this:</p><pre class="overflow-visible!"><div class="contain-inline-size"><div class="flex text-xs">bash</div><div><button aria-label="Copy">Copy code</button></div><div class="overflow-y-auto p-4"><code class="whitespace-pre! language-bash"><span><span>npm i\n</span></span></code></div></div></pre></li><li><p>Then that.</p></li></ol>`,
)
/** The same with a button that copies Markdown beside what it shows. */
export const chatAnswer = clip(
  "## Steps\n\n1. First **do** this:\n\n   ```bash\n   npm i\n   ```\n\n2. Then that.\n\n| a | b |\n|---|---|\n| 1 | 2 |",
  `<h2>Steps</h2><ol><li><p>First <strong>do</strong> this:</p><pre><code class="language-bash">npm i\n</code></pre></li><li><p>Then that.</p></li></ol><table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>`,
)
/** Nothing here runs, loads or opens anything. */
export const unsafe = clip(
  "a b c d",
  `<p><a href="javascript:alert(1)">a</a> <a href="data:text/html,x">b</a> <a href="file:///etc/passwd">c</a> <a href="mailto:a@b.co">d</a></p><script>window.ran = 1</script><style>p{display:none}</style><p onclick="window.ran = 1">{e} &lt;Drawing src="x" /&gt;</p><img src="https://example.com/cat.png" alt="A cat" onerror="window.ran = 1"><img src="data:image/png;base64,iVBORw0KGgo=" alt="inline"><iframe src="https://example.com/"></iframe>`,
)
/** An email or an old page, laid out in tables, with a table of data in it. */
export const layout = clip(
  "Hi\nYour order\nTea\t1\nThanks",
  `<table width="100%" role="presentation"><tr><td><table width="600"><tr><td><p>Hi</p></td></tr><tr><td><h2>Your order</h2><table><tr><th>Item</th><th>How many</th></tr><tr><td>Tea</td><td>1</td></tr></table></td></tr><tr><td><p>Thanks</p></td></tr></table></td></tr></table>`,
)
/** Slack has each level of a list after the one before it, and a picture for each emoji. */
export const slack = clip(
  "Hey team, the deploy is done.\nfirst thing\nsub thing\ndeeper\nsecond thing\nThanks :smile: :party:",
  `<span style="font-family: Slack-Lato;">Hey team, the<span> </span></span><b data-stringify-type="bold">deploy</b><span><span> </span>is done.</span><ul data-stringify-type="unordered-list" class="p-rich_text_list" data-indent="0"><li data-stringify-indent="0">first thing</li></ul><ul data-stringify-type="unordered-list" data-indent="1"><li data-stringify-indent="1">sub thing</li></ul><ol data-stringify-type="ordered-list" data-indent="2"><li data-stringify-indent="2">deeper</li></ol><ul data-stringify-type="unordered-list" data-indent="0"><li data-stringify-indent="0">second thing</li></ul><span>Thanks<span> </span></span><span class="c-emoji"><img data-stringify-type="emoji" data-stringify-emoji=":smile:" src="https://a.slack-edge.com/production/emoji/apple-medium/1f604.png" alt=":smile:"></span><span><span> </span></span><span class="c-emoji"><img data-stringify-type="emoji" data-stringify-emoji=":party:" src="https://emoji.slack-edge.com/T0/party/0a1b2c.gif" alt=":party:"></span>`,
)
