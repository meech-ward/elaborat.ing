/**
 * Focused tests for the parent/child frame protocol.
 *
 * Invariants under test:
 * - Unknown senders are rejected even with a well-formed message.
 * - Session and revision must match; stale revisions fail visibly.
 * - Malformed shapes are rejected.
 * - `ready` passes before the child knows the session (sender-gated).
 * - The frame takes exactly one port, only from its embedder, only once.
 * - The sandbox constant never grants same-origin or privileged flags.
 */
import { describe, expect, test } from 'bun:test';
import {
  checkChildMessage,
  checkConnectMessage,
  checkEditResource,
  checkParentMessage,
  checkPropEdit,
  checkProseEdit,
  checkViewResource,
  encodePropLiteral,
  literalMatchesKind,
  MAX_CODE_COPY_TEXT_LENGTH,
  MAX_CODE_COPY_REQUEST,
  childMessageSchema,
  parseExpressionLiteral,
  PREVIEW_CHILD_CSP,
  PREVIEW_SANDBOX,
  staleChildMessage,
  matchNotionSnapshotEntries,
  MAX_NOTION_SNAPSHOT_HTML_BYTES,
  MAX_NOTION_SNAPSHOT_TOTAL_BYTES,
  type ChildMessage,
  type SlotRange,
} from './protocol';

const FRAME = { id: 'frame' };
const OTHER = { id: 'other' };

describe('provisional presentation boundary', () => {
  test('allows only exact current image inspection and bounded height without write/export authority', () => {
    const context = {source:FRAME,expectedSource:FRAME,session:'session-1234',revision:-1,presentationRevision:7};
    const image = {kind:'view-image',session:context.session,revision:7,key:'photo.svg'};
    const height = {kind:'document-height',session:context.session,revision:7,height:1200};
    for (const data of [image,height]) {
      expect(checkChildMessage({...context,data}).ok).toBe(true);
      expect(checkChildMessage({...context,data,source:OTHER}).ok).toBe(false);
      expect(checkChildMessage({...context,data,session:'other-session'}).ok).toBe(false);
      // A height is the page's, whatever its text: one sent while an edit is on its way counts.
      expect(checkChildMessage({...context,data,presentationRevision:8}).ok).toBe(data === height);
      expect(checkChildMessage({...context,data,presentationRevision:undefined}).ok).toBe(data === height);
    }
    for (const data of [
      {kind:'fluid-history',session:context.session,revision:7,epoch:1,direction:'undo'},
      {kind:'export-snapshot-result',session:context.session,revision:7,epoch:1,request:'request-1234',entries:[]},
      {kind:'image-edit',session:context.session,revision:7,key:'photo.svg',from:0,action:'remove'},
      {kind:'document-embed-open',session:context.session,revision:7,id:'embed-1234',path:'private.md',from:0},
    ]) {
      expect(childMessageSchema.safeParse(data).success).toBe(true);
      expect(checkChildMessage({...context,data}).ok).toBe(false);
    }
    expect(checkChildMessage({...context,data:{...height,height:2_000_001}}).ok).toBe(false);
  });
});

describe('Notion component snapshot boundary', () => {
  const response = {kind:'export-snapshot-result',session:'session-1234',revision:7,epoch:3,request:'request-1234',entries:[{id:'island:a:0',html:'<p>Shown</p>'}]};
  test('private-port replies remain sender, session and revision checked', () => {
    const valid = {data:response,source:FRAME,expectedSource:FRAME,session:response.session,revision:7};
    expect(checkChildMessage(valid).ok).toBe(true);
    expect(checkChildMessage({...valid,source:OTHER}).ok).toBe(false);
    expect(checkChildMessage({...valid,session:'another-session'}).ok).toBe(false);
    expect(checkChildMessage({...valid,revision:8}).ok).toBe(false);
    expect(staleChildMessage('export-snapshot-result')).toBe('drop');
    for (const invalid of [{...response,epoch:-1},{...response,request:'x'},{...response,entries:undefined,error:undefined},
      {...response,error:'Both result types'}, {...response,entries:[{id:'a',html:'x'},{id:'a',html:'y'}]},
      {...response,entries:[{id:'a',html:'x',from:0,to:99}]}, {...response,entries:Array.from({length:129},(_,i)=>({id:String(i),html:''}))}])
      expect(childMessageSchema.safeParse(invalid).success).toBe(false);
  });
  test('requests cannot add selectors, unknown capabilities or duplicate block identities', () => {
    const request = {kind:'export-snapshot',session:response.session,revision:7,epoch:3,request:response.request,ids:['island:a:0']};
    const check = (data:unknown) => checkParentMessage({data,source:FRAME,activeSession:response.session}).ok;
    expect(check(request)).toBe(true);
    expect(checkParentMessage({data:request,source:FRAME,activeSession:null}).ok).toBe(false);
    for (const invalid of [{...request,selector:'body'},{...request,path:'secret.md'},{...request,visualIds:['other']},{...request,visualIds:[request.ids[0],request.ids[0]]}, {...request,ids:['a','a']}, {...request,epoch:-1}]) expect(check(invalid)).toBe(false);
  });
  test('raw image bytes, dimensions and cumulative response bytes are bounded', () => {
    const raster = {png:new Uint8Array([137,80,78,71]), width:100, height:50, pixelWidth:200, pixelHeight:100};
    const entry = {...response.entries[0], raster};
    const check = (entries:unknown) => childMessageSchema.safeParse({...response, entries}).success;
    expect(check([entry])).toBe(true);
    for (const invalid of [{png:'data:image/png;base64,AAAA'}, {width:0}, {pixelWidth:4097}, {pixelHeight:150}, {png:new Uint8Array(5*1024*1024+1)}])
      expect(check([{...entry,raster:{...raster,...invalid}}])).toBe(false);
    const large = {...entry, raster:{...raster,png:new Uint8Array(4*1024*1024)}};
    expect(check([{...large,id:'a'}, {...large,id:'b'}])).toBe(false);
    expect(matchNotionSnapshotEntries([{id:entry.id,from:11,to:21}],[entry])[0]).toEqual({from:11,to:21,html:entry.html,raster});
  });
  test('snapshot readiness acknowledgements retain their actual projection epoch', () => {
    const ack = {kind:'rendered',session:response.session,revision:7,epoch:3};
    const check = (data:unknown) => checkChildMessage({data,source:FRAME,expectedSource:FRAME,session:response.session,revision:7});
    const result = check(ack);
    expect(result.ok).toBe(true);
    if (result.ok && result.message.kind === 'rendered') expect(result.message.epoch).toBe(3);
    expect(check({...ack,epoch:-1}).ok).toBe(false);
    expect(check({...ack,epoch:1.5}).ok).toBe(false);
    expect(check({...ack,revision:6}).ok).toBe(false);
    // Non-fluid clients may still report ordinary display readiness; the
    // export API additionally requires a matching explicit epoch.
    expect(check({kind:'rendered',session:response.session,revision:7}).ok).toBe(true);
  });
  test('only parent-owned exact source ranges are returned, in requested order', () => {
    const expected = [{id:'a',from:12,to:25},{id:'b',from:30,to:44}];
    expect(matchNotionSnapshotEntries(expected,[{id:'b',html:'Second'},{id:'a',html:'First'}])).toEqual([
      {from:12,to:25,html:'First'},{from:30,to:44,html:'Second'},
    ]);
    expect(() => matchNotionSnapshotEntries(expected,[{id:'a',html:'Only one'}])).toThrow();
    expect(() => matchNotionSnapshotEntries(expected,[{id:'a',html:'First'},{id:'unknown',html:'Outside'}])).toThrow();
    expect(() => matchNotionSnapshotEntries(expected,[{id:'a',html:'First'},{id:'a',html:'Duplicate'}])).toThrow();
  });
  test('payload limits count UTF-8 bytes per island and across the whole response', () => {
    expect(childMessageSchema.safeParse({...response,entries:[{id:'a',html:'😀'.repeat(MAX_NOTION_SNAPSHOT_HTML_BYTES / 3)}]}).success).toBe(false);
    const html = 'x'.repeat(MAX_NOTION_SNAPSHOT_HTML_BYTES);
    const entries = Array.from({length:MAX_NOTION_SNAPSHOT_TOTAL_BYTES / MAX_NOTION_SNAPSHOT_HTML_BYTES + 1},(_,i)=>({id:String(i),html}));
    expect(childMessageSchema.safeParse({...response,entries}).success).toBe(false);
  });
});

test('reading space for floating controls is optional and bounded at the frame boundary', () => {
  const data = {kind: 'reading-preferences', session: 'session-1234',
    preferences: {width: 'standard', textSize: 'default', wideMedia: false, wideTables: false}};
  const check = (message: unknown) => checkParentMessage({data: message, source: FRAME, activeSession: data.session}).ok;
  expect(check(data)).toBe(true);
  for (const bottomInset of [0, 72, 256]) expect(check({...data, bottomInset})).toBe(true);
  for (const bottomInset of [-1, 257, 1.5, Infinity, '72px']) expect(check({...data, bottomInset})).toBe(false);
});

test('a current-selection comment request is bound to its frame session and revision', () => {
  const data = {kind: 'comment-current-selection', session: 'session-1234', revision: 7};
  expect(checkParentMessage({data, source: FRAME, activeSession: data.session}).ok).toBe(true);
  expect(checkParentMessage({data, source: FRAME, activeSession: 'another-session'}).ok).toBe(false);
  for (const revision of [-1, 1.5, Infinity, '7'])
    expect(checkParentMessage({data: {...data, revision}, source: FRAME, activeSession: data.session}).ok).toBe(false);
});

test('embedded document requests and auto-height messages are bounded and revision-checked', () => {
  const data = {kind:'document-embed-open',session:'session-1234',revision:7,id:'embed',path:'child.mdx',from:42};
  expect(checkChildMessage({data,source:FRAME,expectedSource:FRAME,session:data.session,revision:7}).ok).toBe(true);
  expect(checkChildMessage({data,source:FRAME,expectedSource:FRAME,session:data.session,revision:8}).ok).toBe(false);
  for (const invalid of [{...data,id:'x'.repeat(129)},{...data,path:'x'.repeat(513)},{...data,from:-1},{...data,readFile:true}])
    expect(childMessageSchema.safeParse(invalid).success).toBe(false);
  for (const height of [-1,0,2_000_001,Infinity,1.5])
    expect(childMessageSchema.safeParse({kind:'document-height',session:data.session,revision:7,height}).success).toBe(false);
  expect(childMessageSchema.safeParse({kind:'document-height',session:data.session,revision:7,height:2_000_000}).success).toBe(true);
  expect(PREVIEW_CHILD_CSP).toContain('frame-src about:;');
  expect(PREVIEW_CHILD_CSP).toContain("connect-src 'none';");
});

function proseEdit() {
  return {
    kind: 'prose-edit',
    session: 'session-1234',
    revision: 7,
    from: 10,
    to: 15,
    expected: 'Hello',
    value: 'Goodbye',
  };
}

describe('checkConnectMessage', () => {
  test('the frame takes one port from its embedder, once, with nothing else in the message', () => {
    const port = { id: 'port' };
    const valid = { data: { kind: 'connect' }, source: FRAME, parent: FRAME, ports: [port], connected: false };
    expect(checkConnectMessage(valid)).toBe(port);
    for (const invalid of [
      { ...valid, source: OTHER },
      { ...valid, source: null, parent: null },
      { ...valid, connected: true },
      { ...valid, ports: [] },
      { ...valid, ports: [port, { id: 'second' }] },
      { ...valid, data: { kind: 'connect', session: 'session-1234' } },
      { ...valid, data: { kind: 'render' } },
      { ...valid, data: null },
    ]) expect(checkConnectMessage(invalid)).toBeNull();
  });
});

describe('checkChildMessage', () => {
  test('queued edit ids and independent draft-pending state retain sender/session/revision guards', () => {
    const messages = [
      { ...proseEdit(), draftId: 4 },
      { kind: 'prop-edit', session: 'session-1234', revision: 7, draftId: 4, slot: 0, prop: 'title', from: 1, to: 4, expected: '"x"', literal: '"y"' },
      { kind: 'component-value-edit', session: 'session-1234', revision: 7, draftId: 4, slot: 0, prop: 'title', value: 'Title' },
      { kind: 'source-draft-pending', session: 'session-1234', revision: 7, pending: true },
    ];
    for (const data of messages) {
      const valid = { data, source: FRAME, expectedSource: FRAME, session: 'session-1234', revision: 7 };
      const result = checkChildMessage(valid);
      expect(result.ok).toBe(true);
      if (result.ok && 'draftId' in data) expect('draftId' in result.message && result.message.draftId).toBe(4);
      expect(checkChildMessage({ ...valid, source: OTHER }).ok).toBe(false);
      expect(checkChildMessage({ ...valid, session: 'another-session' }).ok).toBe(false);
      expect(checkChildMessage({ ...valid, revision: 8 }).ok).toBe(false);
      if ('draftId' in data) expect(checkChildMessage({ ...valid, data: { ...data, draftId: -1 } }).ok).toBe(false);
    }
  });
  test('nonfatal edit rejection still requires the current sender, session, revision and bounded message', () => {
    const valid = {
      data: { kind: 'edit-rejected', session: 'session-1234', revision: 7, message: 'Selection crosses computed output.' },
      source: FRAME,
      expectedSource: FRAME,
      session: 'session-1234',
      revision: 7,
    };
    expect(checkChildMessage(valid).ok).toBe(true);
    for (const invalid of [
      { ...valid, source: OTHER },
      { ...valid, session: 'another-session' },
      { ...valid, revision: 8 },
      { ...valid, data: { ...valid.data, message: 'x'.repeat(2001) } },
    ]) expect(checkChildMessage(invalid).ok).toBe(false);
  });
  test('what is commented on says where it is and where the text column ends', () => {
    const base = { session: 'session-1234', revision: 7, rect: { top: 1, left: 2, bottom: 3, right: 4 }, edge: 740 };
    const check = (data: object) => checkChildMessage({ data, source: FRAME, expectedSource: FRAME, session: 'session-1234', revision: 7 }).ok;
    for (const message of [
      { ...base, kind: 'comment-selection', range: { from: 1, to: 5 } },
      { ...base, kind: 'comment-heading', pos: 1 },
    ]) {
      const { edge, ...withoutEdge } = message;
      expect(check(message)).toBe(true);
      expect(check({ ...message, rect: null, edge: null })).toBe(true);
      expect(check(withoutEdge)).toBe(false);
      expect(check({ ...message, edge: String(edge) })).toBe(false);
    }
  });
  test('accepts a well-formed edit from the known frame', () => {
    const result = checkChildMessage({
      data: proseEdit(),
      source: FRAME,
      expectedSource: FRAME,
      session: 'session-1234',
      revision: 7,
    });
    expect(result.ok).toBe(true);
  });

  test('rejects messages from an unknown sender', () => {
    const result = checkChildMessage({
      data: proseEdit(),
      source: OTHER,
      expectedSource: FRAME,
      session: 'session-1234',
      revision: 7,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/unknown sender/i);
  });

  test('rejects a stale session', () => {
    const result = checkChildMessage({
      data: proseEdit(),
      source: FRAME,
      expectedSource: FRAME,
      session: 'session-9999',
      revision: 7,
    });
    expect(result.ok).toBe(false);
  });

  test('rejects a stale revision so old frames cannot overwrite', () => {
    const result = checkChildMessage({
      data: proseEdit(),
      source: FRAME,
      expectedSource: FRAME,
      session: 'session-1234',
      revision: 8,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/stale/i);
  });

  test('rejects malformed shapes', () => {
    const result = checkChildMessage({
      data: { kind: 'prose-edit', session: 'session-1234' },
      source: FRAME,
      expectedSource: FRAME,
      session: 'session-1234',
      revision: 7,
    });
    expect(result.ok).toBe(false);
  });

  test('ready passes sender-gated before the session is known', () => {
    const result = checkChildMessage({
      data: { kind: 'ready', session: 'pending' },
      source: FRAME,
      expectedSource: FRAME,
      session: 'session-1234',
      revision: 7,
    });
    expect(result.ok).toBe(true);
  });

  test('activity is input, not an edit: from the frame, for its session, at any revision, and nothing more', () => {
    const valid = { data: { kind: 'activity', session: 'session-1234' }, source: FRAME, expectedSource: FRAME, session: 'session-1234', revision: 7 };
    expect(checkChildMessage(valid).ok).toBe(true);
    expect(checkChildMessage({ ...valid, revision: 8 }).ok).toBe(true);
    expect(checkChildMessage({ ...valid, source: OTHER }).ok).toBe(false);
    expect(checkChildMessage({ ...valid, session: 'another-session' }).ok).toBe(false);
    expect(checkChildMessage({ ...valid, data: { ...valid.data, revision: 7 } }).ok).toBe(false);
    expect(checkChildMessage({ ...valid, data: { ...valid.data, press: true } }).ok).toBe(true);
    expect(checkChildMessage({ ...valid, data: { ...valid.data, press: { x: 1, y: 2 } } }).ok).toBe(false);
  });
});

test('a press that names what it is about counts at any revision of the note, from the frame and its session only', () => {
  const session = 'session-1234';
  for (const data of [
    { kind: 'copy-code', session, revision: 7, request: 4, text: 'const a = 1' },
    { kind: 'open-link', session, revision: 7, href: 'https://example.com' },
    { kind: 'edit-resource', session, revision: 7, path: 'drawings/a.excalidraw' },
    { kind: 'view-resource', session, revision: 7, path: 'drawings/a.excalidraw' },
    { kind: 'comment-open', session, revision: 7, id: 'thread-1' },
    { kind: 'document-embed-action', session, revision: 7, id: 'embed-1234', action: 'open' },
  ]) {
    const valid = { data, source: FRAME, expectedSource: FRAME, session, revision: 7 };
    // No version of the note is ready while the next one is prepared (-1).
    for (const revision of [7, 8, -1]) expect([data.kind, checkChildMessage({ ...valid, revision }).ok]).toEqual([data.kind, true]);
    expect(checkChildMessage({ ...valid, source: OTHER }).ok).toBe(false);
    expect(checkChildMessage({ ...valid, session: 'another-session' }).ok).toBe(false);
  }
  // A place in the text is one in that version only.
  for (const data of [
    { kind: 'comment-shortcut', session, revision: 7, from: 1, to: 4 },
    { kind: 'image-edit', session, revision: 7, key: 'photo.svg', from: 0, action: 'remove' },
  ]) {
    const valid = { data, source: FRAME, expectedSource: FRAME, session, revision: 7 };
    expect(checkChildMessage(valid).ok).toBe(true);
    expect(checkChildMessage({ ...valid, revision: 8 }).ok).toBe(false);
  }
});

describe('frame modules', () => {
  test('the frame asks for a known module of its own code, at any revision of the note', () => {
    const valid = { data: { kind: 'load-module', session: 'session-1234', name: 'charts' }, source: FRAME, expectedSource: FRAME, session: 'session-1234', revision: 7 };
    expect(checkChildMessage(valid).ok).toBe(true);
    expect(checkChildMessage({ ...valid, revision: 8 }).ok).toBe(true);
    expect(checkChildMessage({ ...valid, data: { ...valid.data, name: 'highlighter' } }).ok).toBe(true);
    expect(checkChildMessage({ ...valid, source: OTHER }).ok).toBe(false);
    expect(checkChildMessage({ ...valid, session: 'another-session' }).ok).toBe(false);
    for (const name of ['maps', '../charts', 'constructor']) expect(checkChildMessage({ ...valid, data: { ...valid.data, name } }).ok).toBe(false);
    expect(checkChildMessage({ ...valid, data: { ...valid.data, url: 'https://example.com/x.js' } }).ok).toBe(false);
  });

  test("the parent's answer is the module's code or why it could not load, for the frame's session", () => {
    const answer = { kind: 'module', session: 'session-1a', name: 'charts', code: 'exports.x = 1' };
    expect(checkParentMessage({ data: answer, source: {}, activeSession: 'session-1a' }).ok).toBe(true);
    expect(checkParentMessage({ data: { kind: 'module', session: 'session-1a', name: 'highlighter', error: 'Offline.' }, source: {}, activeSession: 'session-1a' }).ok).toBe(true);
    expect(checkParentMessage({ data: answer, source: {}, activeSession: null }).ok).toBe(false);
    expect(checkParentMessage({ data: answer, source: {}, activeSession: 'session-other' }).ok).toBe(false);
    expect(checkParentMessage({ data: { ...answer, name: 'maps' }, source: {}, activeSession: 'session-1a' }).ok).toBe(false);
  });
});

describe('code copy protocol', () => {
  const request = { kind: 'copy-code', session: 'session-1234', revision: 7, request: 4, text: 'int main() {\n  return 0;\n}\n' };
  const valid = { data: request, source: FRAME, expectedSource: FRAME, session: request.session, revision: 7 };

  test('bounded plain text needs the current sender and session', () => {
    expect(checkChildMessage(valid).ok).toBe(true);
    expect(checkChildMessage({ ...valid, data: { ...request, text: '', request: MAX_CODE_COPY_REQUEST } }).ok).toBe(true);
    expect(checkChildMessage({ ...valid, data: { ...request, text: 'x'.repeat(MAX_CODE_COPY_TEXT_LENGTH) } }).ok).toBe(true);
    for (const invalid of [
      { ...valid, source: OTHER },
      { ...valid, expectedSource: null },
      { ...valid, session: 'session-other' },
      ...[
        { ...request, text: 'x'.repeat(MAX_CODE_COPY_TEXT_LENGTH + 1) },
        { ...request, text: 1 },
        { ...request, request: -1 },
        { ...request, request: 1.5 },
        { ...request, request: MAX_CODE_COPY_REQUEST + 1 },
        { ...request, html: '<b>unexpected</b>' },
      ].map(data => ({ ...valid, data })),
    ]) expect(checkChildMessage(invalid).ok).toBe(false);
  });

  test('the bounded boolean result cannot initialize or change the session', () => {
    const answer = { kind: 'code-copy-result', session: request.session, request: 4, ok: true };
    const valid = { data: answer, source: {}, activeSession: request.session };
    expect(checkParentMessage(valid).ok).toBe(true);
    expect(checkParentMessage({ ...valid, activeSession: null }).ok).toBe(false);
    expect(checkParentMessage({ ...valid, activeSession: 'session-other' }).ok).toBe(false);
    for (const data of [
      { ...answer, request: -1 }, { ...answer, request: MAX_CODE_COPY_REQUEST + 1 },
      { ...answer, ok: 'yes' }, { ...answer, error: 'Raw platform error' },
    ]) expect(checkParentMessage({ ...valid, data }).ok).toBe(false);
  });
});

describe('staleChildMessage', () => {
  test('a message about an older revision is status, dropped, a refusal or a lost edit, never a render error', () => {
    const outcomes: Record<ChildMessage['kind'], ReturnType<typeof staleChildMessage>> = {
      'edits-finished': 'drop',
      'source-draft-pending': 'status',
      'fluid-pending': 'status',
      ready: 'drop',
      'load-module': 'drop',
      rendered: 'drop',
      'render-request': 'drop',
      'component-reveal-result': 'drop',
      'export-snapshot-result': 'drop',
      activity: 'drop',
      'render-error': 'drop',
      'edit-resource': 'drop',
      'view-resource': 'drop',
      'view-image': 'drop',
      shortcut: 'drop',
      'insert-position': 'drop',
      'comment-selection': 'drop',
      'comment-heading': 'drop',
      'comment-open': 'drop',
      'comment-markers': 'drop',
      'open-link': 'drop',
      'copy-code': 'drop',
      'document-embed-open': 'drop',
      'document-embed-release': 'drop',
      'document-embed-visibility': 'drop',
      'document-embed-action': 'drop',
      'document-height': 'drop',
      'comment-shortcut': 'drop',
      place: 'drop',
      'edit-rejected': 'refusal',
      'fluid-transaction': 'lost-edit',
      'fluid-history': 'history',
      'fluid-code-fence': 'lost-edit',
      'fluid-component': 'lost-edit',
      'fluid-paste': 'lost-edit',
      'prose-enter': 'lost-edit',
      'block-edit': 'lost-edit',
      'insert-block': 'lost-edit',
      'insert-image': 'lost-edit',
      'image-edit': 'lost-edit',
      'prose-edit': 'lost-edit',
      'prop-edit': 'lost-edit',
      'component-value-edit': 'lost-edit',
    };
    for (const [kind, outcome] of Object.entries(outcomes)) {
      expect([kind, staleChildMessage(kind as ChildMessage['kind'])]).toEqual([kind, outcome]);
    }
  });
});

describe('checkParentMessage', () => {
  test('draft settlement and acknowledged patches preserve correlation and cannot initialize a session', () => {
    const data = { kind: 'source-draft-settled', session: 'session-1a', revision: 7, draftId: 4, outcome: 'noop' };
    expect(checkParentMessage({ data, source: {}, activeSession: 'session-1a' }).ok).toBe(true);
    expect(checkParentMessage({ data, source: {}, activeSession: null }).ok).toBe(false);
    expect(checkParentMessage({ data, source: {}, activeSession: 'session-other' }).ok).toBe(false);
    for (const invalid of [{ ...data, draftId: -1 }, { ...data, outcome: 'accepted' }, { ...data, reason: 'x'.repeat(2001) }])
      expect(checkParentMessage({ data: invalid, source: {}, activeSession: 'session-1a' }).ok).toBe(false);
    const render = checkParentMessage({
      data: { kind: 'render', session: 'session-1a', revision: 8, code: 'x', slots: [], authoring: { format: 'mdx', boundaries: [], availableResourcePaths: [], editAck: { fromRevision: 7, draftId: 4, patches: [{ from: 2, to: 4, insertLength: 8 }] } } },
      source: {}, activeSession: 'session-1a',
    });
    expect(render.ok).toBe(true);
    if (render.ok && render.message.kind === 'render') expect(render.message.authoring?.editAck?.draftId).toBe(4);
  });
  test('a render can say where the blocks a newer saved version added start, as a document position', () => {
    const fluid = { epoch: 3, operation: 0, reset: true, runtimeKey: 'k', islands: [], doc: { type: 'doc' } };
    const render = (writeIn: unknown) => ({ kind: 'render', session: 'session-1a', revision: 8, code: 'x', slots: [], fluid: { ...fluid, writeIn } });
    const checked = checkParentMessage({ data: render(12), source: {}, activeSession: 'session-1a' });
    expect(checked.ok && checked.message.kind === 'render' ? checked.message.fluid?.writeIn : null).toBe(12);
    expect(checkParentMessage({ data: render(undefined), source: {}, activeSession: 'session-1a' }).ok).toBe(true);
    for (const invalid of [-1, 1.5, '12', null])
      expect(checkParentMessage({ data: render(invalid), source: {}, activeSession: 'session-1a' }).ok).toBe(false);
  });
  test("a render can name the note's code outside its islands, so the frame keeps the islands an edit did not change", () => {
    const fluid = { epoch: 3, operation: 0, reset: false, runtimeKey: 'k', islands: [], doc: { type: 'doc' } };
    const render = (scopeKey: unknown) => ({ kind: 'render', session: 'session-1a', revision: 8, code: 'x', slots: [], fluid: { ...fluid, scopeKey } });
    const checked = checkParentMessage({ data: render('1x2y3z'), source: {}, activeSession: 'session-1a' });
    expect(checked.ok && checked.message.kind === 'render' ? checked.message.fluid?.scopeKey : null).toBe('1x2y3z');
    expect(checkParentMessage({ data: render(undefined), source: {}, activeSession: 'session-1a' }).ok).toBe(true);
    for (const invalid of [3, null, 'k'.repeat(65)])
      expect(checkParentMessage({ data: render(invalid), source: {}, activeSession: 'session-1a' }).ok).toBe(false);
  });

  test("a render can carry the size of each picture whose pixels follow it: a key and a whole width and height, bounded", () => {
    const render = (imageSizes: unknown) => ({ kind: 'render', session: 'session-1a', revision: 8, code: 'x', slots: [], imageSizes });
    const check = (data: unknown, activeSession: string | null = 'session-1a') => checkParentMessage({ data, source: {}, activeSession });
    const sizes = [{ key: 'images/red.png', width: 400, height: 300 }];
    const checked = check(render(sizes), null);
    expect(checked.ok && checked.message.kind === 'render' ? checked.message.imageSizes : null).toEqual(sizes);
    expect(check(render(undefined)).ok).toBe(true);
    for (const invalid of [
      [{ key: '', width: 400, height: 300 }],
      [{ key: 'k'.repeat(2049), width: 400, height: 300 }],
      [{ key: 'a.png', width: 0, height: 300 }],
      [{ key: 'a.png', width: 1.5, height: 300 }],
      [{ key: 'a.png', width: 400 }],
      [{ key: 'a.png', width: 400, height: 300, dataURL: 'data:image/png;base64,AA==' }],
      Array.from({ length: 1025 }, (_, index) => ({ key: `${index}.png`, width: 1, height: 1 })),
    ]) expect(check(render(invalid)).ok).toBe(false);
  });

  test("an edit's ack is the render moved on by the edit: no document, code, modules or catalog, and never a session's first", () => {
    const ack = {
      kind: 'render-ack', session: 'session-1a', revision: 9,
      slots: [{ index: 0, element: 'Counter', supported: true, props: [{ name: 'initial', kind: 'number', syntax: 'braced', from: 30, to: 31, expected: '1', value: 1 }] }],
      fluid: { epoch: 3, operation: 4, runtimeKey: 'k', islands: [{ id: 'island:1', from: 22 }] },
      authoring: { format: 'mdx', boundaries: [{ id: 'b0', offset: 0 }], blockBoundaries: [{ position: 0, boundary: 'b0' }], availableResourcePaths: [], focus: 12, editAck: { fromRevision: 8, patches: [{ from: 2, to: 2, insertLength: 1 }] } },
    };
    const check = (data: unknown, activeSession: string | null = 'session-1a') => checkParentMessage({ data, source: {}, activeSession });
    expect(check(ack).ok).toBe(true);
    expect(check({ ...ack, readOnly: true }).ok).toBe(true);
    expect(check({ ...ack, authoring: undefined }).ok).toBe(true);
    // The first render of a session, and another session's ack, are refused.
    expect(check(ack, null).ok).toBe(false);
    expect(check(ack, 'session-other').ok).toBe(false);
    // What only a whole render carries is no part of an ack.
    for (const invalid of [
      { ...ack, code: 'x' },
      { ...ack, modules: [] },
      { ...ack, fluid: { ...ack.fluid, doc: { type: 'doc' } } },
      { ...ack, fluid: { ...ack.fluid, reset: false } },
      { ...ack, fluid: { ...ack.fluid, nearest: true } },
      { ...ack, fluid: { ...ack.fluid, selection: { anchor: 1, head: 1 } } },
      { ...ack, authoring: { ...ack.authoring, components: [] } },
      { ...ack, fluid: { ...ack.fluid, runtimeKey: undefined } },
      { ...ack, fluid: { ...ack.fluid, operation: -1 } },
    ]) expect(check(invalid).ok).toBe(false);
  });

  test('saved-copy focus handoffs carry only a bounded identity and capture flag in the current session', () => {
    const render = {kind:'render',session:'session-1a',revision:8,code:'x',slots:[]};
    const ack = {kind:'render-ack',session:'session-1a',revision:8,slots:[],fluid:{epoch:3,operation:0,runtimeKey:'k',islands:[]}};
    for (const message of [render,ack]) {
      const check = (focusHandoff:unknown,activeSession='session-1a') => checkParentMessage({data:{...message,focusHandoff},source:{},activeSession});
      expect(check({id:2,capture:true}).ok).toBe(true);
      expect(check({id:2,capture:false}).ok).toBe(true);
      expect(check({id:2,capture:false},'other-session').ok).toBe(false);
      for (const invalid of [{id:-1,capture:true},{id:1.5,capture:true},{id:2,capture:'true'},{id:2},{id:2,capture:true,focus:true},null])
        expect(check(invalid).ok).toBe(false);
    }
  });

  test('the answer to a text edit that changed nothing or was refused names the text as the edit named it', () => {
    const settled = { kind: 'edit-settled', session: 'session-1a', revision: 7, target: { from: 40, to: 41 }, outcome: 'rejected' };
    const check = (data: unknown, activeSession: string | null = 'session-1a') => checkParentMessage({ data, source: {}, activeSession });
    expect(check(settled).ok).toBe(true);
    expect(check({ ...settled, outcome: 'noop' }).ok).toBe(true);
    expect(check({ ...settled, target: { block: 'block-3' } }).ok).toBe(true);
    expect(check(settled, null).ok).toBe(false);
    expect(check(settled, 'session-other').ok).toBe(false);
    for (const invalid of [
      { ...settled, outcome: 'accepted' },
      { ...settled, target: { from: 40 } },
      { ...settled, target: { from: 40, to: 41, block: 'b' } },
      { ...settled, target: { block: 'b'.repeat(101) } },
      { ...settled, value: 'x' },
      { ...settled, revision: -1 },
    ]) expect(check(invalid).ok).toBe(false);
  });

  test('the frame asks for the whole render for its session, and an old request is dropped', () => {
    const request = { kind: 'render-request', session: 'session-1a', revision: 4 };
    const check = (data: unknown, revision = 4) => checkChildMessage({ data, source: FRAME, expectedSource: FRAME, session: 'session-1a', revision });
    expect(check(request).ok).toBe(true);
    expect(check({ ...request, session: 'session-other' }).ok).toBe(false);
    expect(check({ ...request, epoch: 1 }).ok).toBe(false);
    const stale = check(request, 5);
    expect(stale.ok).toBe(false);
    expect(staleChildMessage('render-request')).toBe('drop');
  });

  test('accepts a well-formed render for a fresh child', () => {
    const result = checkParentMessage({
      data: { kind: 'render', session: 'session-1a', revision: 0, code: 'x', slots: [] },
      source: {},
      activeSession: null,
    });
    expect(result.ok).toBe(true);
  });

  test('rejects a stale session once initialised', () => {
    const result = checkParentMessage({
      data: { kind: 'render', session: 'session-old0', revision: 0, code: 'x', slots: [] },
      source: {},
      activeSession: 'session-new0',
    });
    expect(result.ok).toBe(false);
  });

  test('rejects sourceless messages', () => {
    const result = checkParentMessage({
      data: { kind: 'render', session: 'session-1a', revision: 0, code: 'x', slots: [] },
      source: null,
      activeSession: null,
    });
    expect(result.ok).toBe(false);
  });
});

describe('resource messages', () => {
  test('resources validate by shape and never initialise a session', () => {
    const fresh = checkParentMessage({
      data: { kind: 'resources', session: 'session-1a', revision: 0, resources: [] },
      source: {},
      activeSession: null,
    });
    expect(fresh.ok).toBe(false);
    const afterRender = checkParentMessage({
      data: {
        kind: 'resources',
        session: 'session-1a',
        revision: 0,
        resources: [{ path: 'drawings/a.excalidraw', svg: '<svg></svg>' }],
      },
      source: {},
      activeSession: 'session-1a',
    });
    expect(afterRender.ok).toBe(true);
    const malformed = checkParentMessage({
      data: { kind: 'resources', session: 'session-1a', revision: 0, resources: [{ path: 'x' }] },
      source: {},
      activeSession: 'session-1a',
    });
    expect(malformed.ok).toBe(false);
  });

  test('edit-resource from the known frame validates shape; parent allowlists paths', () => {
    const result = checkChildMessage({
      data: { kind: 'edit-resource', session: 'session-1234', revision: 7, path: 'drawings/a.excalidraw' },
      source: FRAME,
      expectedSource: FRAME,
      session: 'session-1234',
      revision: 7,
    });
    expect(result.ok).toBe(true);
    // Forged paths (even from the known frame) are refused by the allowlist.
    expect(checkEditResource(['drawings/a.excalidraw'], 'drawings/a.excalidraw')).toBe(true);
    expect(checkEditResource(['drawings/a.excalidraw'], '/etc/passwd')).toBe(false);
    expect(checkEditResource(['drawings/a.excalidraw'], 'https://evil.example/x.excalidraw')).toBe(false);
    expect(checkEditResource(['drawings/a.excalidraw'], 'other/b.excalidraw')).toBe(false);
  });
});

describe('view-resource requests', () => {
  const view = (path: string) => ({
    kind: 'view-resource',
    session: 'session-1234',
    revision: 7,
    path,
  });
  const args = (data: unknown) => ({
    data,
    source: FRAME,
    expectedSource: FRAME,
    session: 'session-1234',
    revision: 7,
  });

  test('view-resource validates sender/session/shape like edit-resource', () => {
    expect(checkChildMessage(args(view('drawings/a.excalidraw'))).ok).toBe(true);
    expect(checkChildMessage({ ...args(view('drawings/a.excalidraw')), source: OTHER }).ok).toBe(false);
    expect(checkChildMessage({ ...args(view('drawings/a.excalidraw')), session: 'another-session' }).ok).toBe(false);
    expect(checkChildMessage(args({ ...view('drawings/a.excalidraw'), path: '' })).ok).toBe(false);
    expect(checkChildMessage(args({ kind: 'view-resource', session: 'session-1234', revision: 7 })).ok).toBe(false);
  });

  test('viewing needs the source-parsed allowlist AND parent-owned pixels', () => {
    const allowed = ['drawings/a.excalidraw'];
    const pixels = { 'drawings/a.excalidraw': '<svg></svg>' };
    expect(checkViewResource(allowed, pixels, 'drawings/a.excalidraw')).toBe(true);
    // Forged or foreign paths are refused even from the known frame.
    expect(checkViewResource(allowed, pixels, '/etc/passwd')).toBe(false);
    expect(checkViewResource(allowed, pixels, 'https://evil.example/x.excalidraw')).toBe(false);
    expect(checkViewResource(allowed, pixels, 'other/b.excalidraw')).toBe(false);
    // Listed but missing pixels: no broken View action.
    expect(checkViewResource(allowed, {}, 'drawings/a.excalidraw')).toBe(false);
    expect(checkViewResource(allowed, { 'drawings/a.excalidraw': '' }, 'drawings/a.excalidraw')).toBe(false);
    expect(checkViewResource([], pixels, 'drawings/a.excalidraw')).toBe(false);
  });
});

describe('resource-focus replies', () => {
  const focus = { kind: 'resource-focus', session: 'session-1a', path: 'drawings/a.excalidraw' };
  test('focus reply validates shape and session, never initialises one', () => {
    expect(checkParentMessage({ data: focus, source: {}, activeSession: 'session-1a' }).ok).toBe(true);
    expect(checkParentMessage({ data: focus, source: {}, activeSession: null }).ok).toBe(false);
    expect(checkParentMessage({ data: focus, source: {}, activeSession: 'session-other' }).ok).toBe(false);
    expect(checkParentMessage({ data: focus, source: null, activeSession: 'session-1a' }).ok).toBe(false);
    expect(checkParentMessage({ data: { ...focus, path: '' }, source: {}, activeSession: 'session-1a' }).ok).toBe(false);
  });
});

describe('sandbox constants', () => {
  test('sandbox grants scripts and local form events without origin or navigation access', () => {
    expect(PREVIEW_SANDBOX).toBe('allow-scripts allow-forms');
    expect(PREVIEW_SANDBOX).not.toMatch(/allow-same-origin/);
    expect(PREVIEW_SANDBOX).not.toMatch(/allow-top-navigation|allow-popups/);
  });

  test('child CSP forbids network and navigation', () => {
    expect(PREVIEW_CHILD_CSP).toMatch(/connect-src 'none'/);
    expect(PREVIEW_CHILD_CSP).toMatch(/form-action 'none'/);
    expect(PREVIEW_CHILD_CSP).not.toMatch(/http/);
  });

  test('child CSP allows the inline bootstrap and MDX eval, nothing remote', () => {
    expect(PREVIEW_CHILD_CSP).toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(PREVIEW_CHILD_CSP).toMatch(/script-src[^;]*'unsafe-eval'/);
    expect(PREVIEW_CHILD_CSP).not.toMatch(/'self'/);
  });

  test('child CSP allows images from data: only, so a drawing\'s images show and nothing is fetched', () => {
    const img = PREVIEW_CHILD_CSP.split(';').map((part) => part.trim()).filter((part) => part.startsWith('img-src'));
    expect(img).toEqual(['img-src data:']);
    expect(PREVIEW_CHILD_CSP).not.toMatch(/blob:|https?:|\*/);
  });
});

describe('parseExpressionLiteral', () => {
  test('parses numbers, booleans and quoted strings', () => {
    expect(parseExpressionLiteral('3')).toEqual({ kind: 'number', value: 3 });
    expect(parseExpressionLiteral('true')).toEqual({ kind: 'boolean', value: true });
    expect(parseExpressionLiteral('"hi"')).toEqual({ kind: 'string', value: 'hi' });
  });

  test('rejects computed expressions', () => {
    expect(parseExpressionLiteral('count + 1')).toBeNull();
    expect(parseExpressionLiteral('{...settings}')).toBeNull();
    expect(parseExpressionLiteral('')).toBeNull();
  });
});

describe('encodePropLiteral', () => {
  test('quoted strings use entities, never backslash escapes', () => {
    expect(encodePropLiteral('quoted-double', 'string', 'A "Q" & <b>')).toBe(
      '"A &quot;Q&quot; &amp; &lt;b&gt;"',
    );
    expect(encodePropLiteral('quoted-single', 'string', "it's & fine")).toBe(
      "'it&#39;s &amp; fine'",
    );
  });

  test('braced strings use JSON escaping', () => {
    expect(encodePropLiteral('braced', 'string', 'A "Q" & more')).toBe('"A \\"Q\\" & more"');
  });

  test('numbers and booleans encode identically in both contexts', () => {
    expect(encodePropLiteral('braced', 'number', 4)).toBe('4');
    expect(encodePropLiteral('braced', 'boolean', true)).toBe('true');
    expect(() => encodePropLiteral('braced', 'number', '4' as never)).toThrow();
  });
});

describe('literalMatchesKind', () => {
  test('quoted literals keep their quotes', () => {
    expect(literalMatchesKind('quoted-double', 'string', '"hi"')).toBe(true);
    expect(literalMatchesKind('quoted-double', 'string', "'hi'")).toBe(false);
    expect(literalMatchesKind('quoted-double', 'string', 'hi')).toBe(false);
  });

  test('quoted literals must be a single literal in context (no slot escape)', () => {
    // Smuggled attribute + expression: starts/ends with a quote but breaks
    // out of its literal slot when patched into source.
    expect(
      literalMatchesKind('quoted-double', 'string', '"safe" other={dangerous()} title="again"'),
    ).toBe(false);
    expect(
      literalMatchesKind('quoted-single', 'string', "'safe' other={dangerous()} title='again'"),
    ).toBe(false);
    // A backslash does not escape a quote in a quoted attribute: the raw
    // quote still terminates the value, so this is not one literal.
    expect(literalMatchesKind('quoted-double', 'string', '"A \\"note\\""')).toBe(false);
    // Raw markup characters cannot appear in a strictly encoded literal.
    expect(literalMatchesKind('quoted-double', 'string', '"a <b>"')).toBe(false);
    expect(literalMatchesKind('quoted-double', 'string', '"a & b"')).toBe(false);
    // Entity-encoded values are still single literals.
    expect(literalMatchesKind('quoted-double', 'string', '"a &lt;b&gt; &amp; &quot;q&quot;"')).toBe(true);
  });

  test('braced literals must be exactly one literal (no concatenation)', () => {
    expect(parseExpressionLiteral('"safe" + dangerous() + "again"')).toBeNull();
    expect(literalMatchesKind('braced', 'string', '"safe" + dangerous() + "again"')).toBe(false);
    expect(parseExpressionLiteral('"unterminated')).toBeNull();
    expect(parseExpressionLiteral("'it\\'s' + x")).toBeNull();
    expect(parseExpressionLiteral('"ok"')).toEqual({ kind: 'string', value: 'ok' });
    expect(parseExpressionLiteral("'ok'")).toEqual({ kind: 'string', value: 'ok' });
  });

  test('braced literals must parse to the same kind', () => {
    expect(literalMatchesKind('braced', 'number', '4')).toBe(true);
    expect(literalMatchesKind('braced', 'number', '"4"')).toBe(false);
    expect(literalMatchesKind('braced', 'number', 'count + 1')).toBe(false);
    expect(literalMatchesKind('braced', 'string', '"ok"')).toBe(true);
  });
});

const LEAVES = [{ from: 2, to: 10, expected: 'Hi &amp; bye' }];

const SLOTS: SlotRange[] = [
  {
    index: 0,
    supported: true,
    props: [
      { name: 'initial', kind: 'number', syntax: 'braced', from: 30, to: 31, expected: '3' },
      { name: 'title', kind: 'string', syntax: 'quoted-double', from: 50, to: 60, expected: '"A note"' },
    ],
  },
  { index: 1, supported: false, props: [] },
];

describe('checkProseEdit', () => {
  test('accepts the exposed leaf byte-for-byte', () => {
    expect(checkProseEdit(LEAVES, { from: 2, to: 10, expected: 'Hi &amp; bye' })).toBe(true);
  });

  test('rejects forged ranges and decoded-entity expected text', () => {
    // Planted: evaluated document code guessing a range it was not given.
    expect(checkProseEdit(LEAVES, { from: 2, to: 11, expected: 'Hi &amp; bye!' })).toBe(false);
    // Planted: decoded children text instead of the exact source slice.
    expect(checkProseEdit(LEAVES, { from: 2, to: 10, expected: 'Hi & bye' })).toBe(false);
    expect(checkProseEdit([], { from: 2, to: 10, expected: 'Hi &amp; bye' })).toBe(false);
  });
});

describe('checkPropEdit', () => {
  test('accepts the documented literal prop', () => {
    expect(
      checkPropEdit(SLOTS, { slot: 0, prop: 'initial', literal: '4', from: 30, to: 31, expected: '3' }),
    ).toBe(true);
    expect(
      checkPropEdit(SLOTS, {
        slot: 0,
        prop: 'title',
        literal: '"New &quot;title&quot;"',
        from: 50,
        to: 60,
        expected: '"A note"',
      }),
    ).toBe(true);
  });

  test('rejects planted bad messages', () => {
    // Arbitrary JS where a number belongs.
    expect(
      checkPropEdit(SLOTS, {
        slot: 0,
        prop: 'initial',
        literal: 'count + 1',
        from: 30,
        to: 31,
        expected: '3',
      }),
    ).toBe(false);
    // A string literal smuggled into a numeric prop.
    expect(
      checkPropEdit(SLOTS, { slot: 0, prop: 'initial', literal: '"4"', from: 30, to: 31, expected: '3' }),
    ).toBe(false);
    // Forged range outside the exposed literal.
    expect(
      checkPropEdit(SLOTS, { slot: 0, prop: 'initial', literal: '4', from: 0, to: 100, expected: 'x' }),
    ).toBe(false);
    // Unknown slot, unknown prop, unsupported slot.
    expect(
      checkPropEdit(SLOTS, { slot: 9, prop: 'initial', literal: '4', from: 30, to: 31, expected: '3' }),
    ).toBe(false);
    expect(
      checkPropEdit(SLOTS, { slot: 0, prop: 'step', literal: '2', from: 30, to: 31, expected: '3' }),
    ).toBe(false);
    expect(
      checkPropEdit(SLOTS, { slot: 1, prop: 'initial', literal: '4', from: 30, to: 31, expected: '3' }),
    ).toBe(false);
    // A backslash does not escape a quote inside a quoted attribute: the
    // raw quote terminates the value, so this is not a single literal in
    // context and is refused (strict one-literal rule, see above).
    expect(
      checkPropEdit(SLOTS, {
        slot: 0,
        prop: 'title',
        literal: '"A \\"note\\""',
        from: 50,
        to: 60,
        expected: '"A note"',
      }),
    ).toBe(false);
    expect(
      checkPropEdit(SLOTS, {
        slot: 0,
        prop: 'title',
        literal: 'A note',
        from: 50,
        to: 60,
        expected: '"A note"',
      }),
    ).toBe(false);
  });
});


test('runtime errors preserve a bounded projection epoch independently of source revision', () => {
  const data = {kind:'render-error',session:'session-runtime',revision:7,epoch:12,message:'Component failed.'};
  const valid = {data,source:FRAME,expectedSource:FRAME,session:data.session,revision:7};
  const result = checkChildMessage(valid);
  expect(result.ok).toBe(true);
  if (result.ok && result.message.kind === 'render-error') expect(result.message.epoch).toBe(12);
  expect(checkChildMessage({...valid,data:{...data,epoch:undefined}}).ok).toBe(true);
  for (const epoch of [-1,0.5,'12',null]) expect(checkChildMessage({...valid,data:{...data,epoch}}).ok).toBe(false);
  expect(checkChildMessage({...valid,source:OTHER}).ok).toBe(false);
  expect(checkChildMessage({...valid,session:'another-session'}).ok).toBe(false);
  expect(checkChildMessage({...valid,revision:8}).ok).toBe(false);
});
