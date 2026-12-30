import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import * as React from 'react';
import { createRoot } from 'react-dom/client';

const tick = () => new Promise(resolve => setImmediate(resolve));
const summary = (id, fields = {}) => ({ id, blank: false, retainedBy: {}, ...fields });
const sessions = (...rows) => ({ phase: 'ready', ids: rows.map(row => row.id), byId: Object.fromEntries(rows.map(row => [row.id, row])) });
const main = id => summary(id, { retainedBy: { mainView: 1 } });
const workspace = (workspaceId, ...sessionIds) => ({ workspaceId, sessionIds });
const response = value => ({ ok: true, json: async () => ({ ok: true, ...value }) });

function harness(t, { request, draftResult = 'applied', locale = 'en', publishCreated = true, nativeNavigation = false } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'https://qa.test/' });
  dom.window.document.documentElement.lang = locale;
  let plugin;
  const requests = [];
  const opened = [];
  const errors = [];
  const drafts = [];
  const notices = [];
  const retained = new Set();
  let sessionSnapshot = sessions(main('selected'));
  let workspaceSnapshot = { phase: 'ready', items: [], archivedSessionIds: [] };
  const listeners = new Set();
  const subscribe = fn => { const listener = () => fn(); listeners.add(listener); return () => listeners.delete(listener); };
  dom.window.__ModuleLoader__ = { load({ factory }) { plugin = factory(() => React); } };
  runInNewContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), {
    window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
    MutationObserver: dom.window.MutationObserver, queueMicrotask, AbortController, AbortSignal,
    console: { ...console, error: (...args) => errors.push(args) }, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      const result = await (request ? request(url, options) : response({ detached: true, sessionId: 'created' }));
      if (!publishCreated || url !== '/no-workspace/create') return result;
      return { ...result, async json() {
        const body = await result.json();
        if (body.sessionId && !sessionSnapshot.byId[body.sessionId]) {
          sessionSnapshot = sessions(...Object.values(sessionSnapshot.byId), summary(body.sessionId));
          for (const fn of [...listeners]) fn();
        }
        return body;
      } };
    },
  });
  const entry = { options: { priority: 0 }, component: function NativePicker() { return null; } };
  const composer = { options: { priority: 0 }, component: function NativeComposer() {} };
  const nativeSidebar = function NativeSidebar() {};
  const sidebar = { options: { priority: 0 }, component: nativeSidebar };
  const nativeStarts = [];
  const nativeOptions = [];
  const nativeReceivers = [];
  let navigationController = new AbortController();
  const layout = {
    beginNavigation() {
      navigationController.abort();
      navigationController = new AbortController();
      return navigationController.signal;
    },
  };
  const uiWorkspace = Object.create({
    startSession(workspaceId, options) { nativeStarts.push(workspaceId); nativeOptions.push(options); nativeReceivers.push(this); return 'native-result'; },
    openSession(id) {
      opened.push(id);
      navigationController.abort();
    },
    notify(notice) { notices.push(notice); },
  });
  const originalStart = uiWorkspace.startSession;
  // DSH caches these closures before third-party plugins load. Every route
  // resolves the navigation method when invoked, including native IPC commands.
  const routes = {
    sidebar: () => uiWorkspace.startSession(),
    titleBar: () => uiWorkspace.startSession(),
    nativeMenu: () => uiWorkspace.startSession(),
    nativeChord: () => uiWorkspace.startSession(),
    webShortcut: () => uiWorkspace.startSession(),
  };
  const entries = { sidebar, 'shell.leading': sidebar, 'conversation.hero.workspace': entry, 'conversation.composer.bar': composer };
  const ctx = {
    effect(setup) { return setup(); },
    get: name => nativeNavigation && name === 'layout' ? layout : undefined,
    sessions: {
      list: { getSnapshot: () => sessionSnapshot, subscribe },
      retain(id) {
        assert.ok(sessionSnapshot.byId[id], `Cannot retain unknown session ${id}`);
        retained.add(id);
        return { binding: { sessionId: id }, release() { retained.delete(id); } };
      },
    },
    conversation: { input: { requestDraftInitialization(binding, options) {
      assert.ok(retained.has(binding.sessionId));
      drafts.push({ sessionId: binding.sessionId, ...options });
      return draftResult;
    } } },
    workspaces: { list: { getSnapshot: () => workspaceSnapshot, subscribe } },
    uiWorkspace,
    slots: { inject(_name, register) { return register(); }, register: () => () => {}, entries: name => entries[name] ? [entries[name]] : [], subscribe: () => () => {} },
  };
  const disposers = [plugin.apply(ctx)];
  t.after(() => { disposers.reverse().forEach(dispose => dispose()); dom.window.close(); });
  function pickerProps(next) {
    const rendered = entry.component({ useWorkspaces: select => select(workspaceSnapshot), onPick() {}, onClose() {}, ...next });
    return rendered.type === React.Fragment ? rendered.props.children[1].props : rendered.props;
  }
  return {
    requests, opened, listeners, errors, nativeStarts, nativeOptions, nativeReceivers, uiWorkspace, originalStart, routes,
    sidebar, nativeSidebar, composer, drafts, notices, retained, document: dom.window.document,
    dispose: () => disposers[0](),
    reapply() { const dispose = plugin.apply(ctx); disposers.push(dispose); return dispose; },
    start(workspaceId, options) { return uiWorkspace.startSession(workspaceId, options); },
    mountPicker(props) {
      const previous = Object.fromEntries(['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
      Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
      const container = dom.window.document.createElement('div');
      dom.window.document.body.append(container);
      const root = createRoot(container);
      const render = next => React.act(() => root.render(React.createElement(entry.component, {
        useWorkspaces: select => select(workspaceSnapshot), onPick() {}, onClose() {}, ...next,
      })));
      render(props);
      t.after(() => {
        React.act(() => root.unmount());
        for (const [key, descriptor] of Object.entries(previous)) {
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else delete globalThis[key];
        }
      });
      return render;
    },
    pickerProps,
    pick(id, onPick = () => {}) {
      return pickerProps({ onPick }).onPick(id);
    },
    update(nextSessions, nextWorkspaces) {
      if (nextSessions) sessionSnapshot = nextSessions;
      if (nextWorkspaces) workspaceSnapshot = { ...workspaceSnapshot, ...nextWorkspaces };
      for (const fn of [...listeners]) fn();
    },
  };
}

test('No Workspace detaches the main-view conversation while the workspace feed is behind', async t => {
  const h = harness(t);
  h.update(sessions(summary('preview', { retainedBy: { preview: 1 } }), main('selected')));
  await h.pick('::dsh-no-workspace');
  assert.deepEqual(h.requests, [{ url: '/no-workspace/detach', body: { sessionId: 'selected' } }]);
  assert.deepEqual(h.opened, ['selected']);
});

for (const route of ['sidebar', 'titleBar', 'nativeMenu', 'nativeChord', 'webShortcut']) {
  test(`${route} uses the shared navigation action without replacing native components or keyboard dispatch`, async t => {
    const h = harness(t);
    await h.routes[route]();
    assert.deepEqual(h.requests, [{ url: '/no-workspace/create', body: {} }]);
    assert.deepEqual(h.opened, ['created']);
    assert.deepEqual(h.nativeStarts, []);
    assert.equal(h.sidebar.component, h.nativeSidebar);
  });
}

test('explicit workspace creation preserves the native receiver and return value', t => {
  const h = harness(t);
  assert.equal(h.start('workspace'), 'native-result');
  assert.deepEqual(h.nativeStarts, ['workspace']);
  assert.equal(h.nativeReceivers[0], h.uiWorkspace);
  assert.deepEqual(h.requests, []);
});

for (const hasWorkspace of [false, true]) {
  test(`preset and draft creation stays standalone with workspace=${hasWorkspace}`, async t => {
    const h = harness(t);
    h.update(sessions(main('selected'), summary('standalone', { blank: true })),
      { items: hasWorkspace ? [workspace('current', 'selected')] : [] });
    await h.start(undefined, { agentPreset: 'cordis', prompt: 'Prepare this draft', clearPreviousDraft: true });
    assert.deepEqual(h.requests, [{ url: '/no-workspace/create', body: { agentPreset: 'cordis' } }]);
    assert.deepEqual(h.nativeStarts, []);
    assert.deepEqual(h.opened, ['created']);
    assert.deepEqual(h.drafts, [{ sessionId: 'created', prompt: 'Prepare this draft', clearPreviousDraft: true }]);
    assert.equal(h.retained.size, 0);
  });
}

test('preset helper without initial text creates a fresh standalone with the requested preset', async t => {
  const h = harness(t);
  h.update(sessions(summary('other-preset', { blank: true })));
  await h.start(undefined, { agentPreset: 'cordis', clearPreviousDraft: false });
  assert.deepEqual(h.requests, [{ url: '/no-workspace/create', body: { agentPreset: 'cordis' } }]);
  assert.deepEqual(h.opened, ['created']);
  assert.deepEqual(h.drafts, []);
});

for (const clearPreviousDraft of [false, true]) {
  test(`draft-only requests reuse standalone blanks and pass clearPreviousDraft=${clearPreviousDraft}`, async t => {
    const h = harness(t, { draftResult: clearPreviousDraft ? 'applied' : 'preserved' });
    h.update(sessions(summary('attached', { blank: true }), summary('standalone', { blank: true })),
      { items: [workspace('recent', 'attached')] });
    await h.start(undefined, { prompt: 'Requested draft', clearPreviousDraft });
    assert.deepEqual(h.requests, []);
    assert.deepEqual(h.opened, ['standalone']);
    assert.deepEqual(h.drafts, [{ sessionId: 'standalone', prompt: 'Requested draft', clearPreviousDraft }]);
    assert.deepEqual(h.notices, []);
    assert.equal(h.retained.size, 0);
  });
}

for (const whenDraftExists of ['keep', 'replace', 'append']) {
  test(`explicit draft policy ${whenDraftExists} reaches the native input resolver`, async t => {
    const h = harness(t);
    await h.start(undefined, { prompt: 'Next paragraph', clearPreviousDraft: true, whenDraftExists });
    assert.equal(h.drafts[0].whenDraftExists, whenDraftExists);
  });
}

test('replace without a prompt clears the selected standalone draft', async t => {
  const h = harness(t);
  h.update(sessions(summary('selected', { blank: true, retainedBy: { mainView: 1 } })));
  await h.start(undefined, { whenDraftExists: 'replace' });
  assert.equal(h.drafts.length, 1);
  assert.equal(h.drafts[0].whenDraftExists, 'replace');
});

test('different concurrent draft policies are not coalesced', async t => {
  const h = harness(t);
  await Promise.all(['keep', 'replace'].map(whenDraftExists => h.start(undefined, {
    agentPreset: 'cordis', prompt: 'Draft', whenDraftExists,
  })));
  assert.equal(h.requests.length, 2);
  assert.deepEqual(h.drafts.map(d => d.whenDraftExists), ['keep', 'replace']);
});

test('Creator preserves a selected blank that lists a different preset', async t => {
  const h = harness(t);
  h.update(sessions(summary('selected', { blank: true, retainedBy: { mainView: 1 },
    projectionValues: { agentPreset: 'standard' } })));
  await h.start(undefined, { agentPreset: 'cordis', clearPreviousDraft: false });
  assert.deepEqual(h.requests, [{ url: '/no-workspace/create', body: { agentPreset: 'cordis' } }]);
  assert.deepEqual(h.opened, ['created']);
});

test('blocked draft initialization shows a creation refusal and leaves the current view selected', async t => {
  const h = harness(t, { draftResult: 'blocked' });
  await h.start(undefined, { prompt: 'Requested draft' });
  assert.deepEqual(h.opened, []);
  assert.equal(h.notices[0].kind, 'createFailed');
  assert.match(h.notices[0].message, /Could not fill the draft/);
  assert.equal(h.retained.size, 0);
});

test('different concurrent preset requests retain their own creation and draft options', async t => {
  let count = 0;
  const h = harness(t, { request: async () => response({ sessionId: `created-${++count}` }) });
  await Promise.all(['first', 'second'].map(agentPreset => h.start(undefined, { agentPreset, prompt: agentPreset })));
  assert.deepEqual(h.requests.map(r => r.body.agentPreset), ['first', 'second']);
  assert.deepEqual(h.drafts.map(d => [d.sessionId, d.prompt]), [['created-1', 'first'], ['created-2', 'second']]);
});

test('a newly created session opens with its draft after it appears in the client list', async t => {
  const h = harness(t, { publishCreated: false });
  const pending = h.start(undefined, { agentPreset: 'cordis', prompt: 'Keep this draft' });
  await tick();
  assert.equal(h.requests.length, 1);
  assert.equal(h.listeners.size, 1);
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.drafts, []);
  h.update(sessions(main('selected'), summary('created')));
  assert.equal(await pending, 'created');
  assert.deepEqual(h.opened, ['created']);
  assert.equal(h.drafts[0].prompt, 'Keep this draft');
  assert.equal(h.listeners.size, 0);
});

test('a later native selection cancels the wait for a draft session', async t => {
  const h = harness(t, { publishCreated: false, nativeNavigation: true });
  const pending = h.start(undefined, { agentPreset: 'cordis', prompt: 'Superseded draft' });
  await tick();
  assert.equal(h.listeners.size, 1);
  h.uiWorkspace.openSession('other');
  assert.equal(await pending, 'created');
  assert.equal(h.listeners.size, 0);
  h.update(sessions(main('other'), summary('created')));
  assert.deepEqual(h.opened, ['other']);
  assert.deepEqual(h.drafts, []);
  assert.deepEqual(h.notices, []);
});

test('a fresh action does not reuse a request cancelled before its reply', async t => {
  const replies = [];
  const h = harness(t, { nativeNavigation: true, request: () => new Promise(resolve => replies.push(resolve)) });
  const first = h.start();
  await tick();
  h.uiWorkspace.openSession('other');
  const second = h.start();
  await tick();
  assert.equal(replies.length, 2);
  replies[0](response({ sessionId: 'old' }));
  assert.equal(await first, 'old');
  const third = h.start();
  await tick();
  assert.equal(replies.length, 2, 'The old reply did not remove the current in-flight request');
  replies[1](response({ sessionId: 'new' }));
  assert.deepEqual(await Promise.all([second, third]), ['new', 'new']);
  assert.deepEqual(h.opened, ['other', 'new']);
  assert.deepEqual(h.notices, []);
});

test('a committed detach cannot reopen its source after a newer creation', async t => {
  const replies = new Map();
  const h = harness(t, { nativeNavigation: true, request: url => new Promise(resolve => replies.set(url, resolve)) });
  h.update(sessions(summary('selected', { blank: true, retainedBy: { mainView: 1 } })), { items: [workspace('real', 'selected')] });
  const detach = h.pick('::dsh-no-workspace');
  await tick();
  const create = h.start();
  await tick();
  replies.get('/no-workspace/detach')(response({ detached: true }));
  await detach;
  assert.deepEqual(h.opened, []);
  replies.get('/no-workspace/create')(response({ sessionId: 'new' }));
  assert.equal(await create, 'new');
  assert.deepEqual(h.opened, ['new']);
});

test('disposal releases a pending session list subscription', async t => {
  const h = harness(t, { publishCreated: false, nativeNavigation: true });
  const pending = h.start();
  await tick();
  assert.equal(h.listeners.size, 1);
  h.dispose();
  await pending;
  h.update(sessions(summary('created')));
  assert.equal(h.listeners.size, 0);
  assert.deepEqual(h.opened, []);
});

test('late preset creation after disposal cannot prepare a draft or navigate', async t => {
  let complete;
  const h = harness(t, { request: () => new Promise(resolve => { complete = resolve; }) });
  const pending = h.start(undefined, { agentPreset: 'cordis', prompt: 'late' });
  await tick();
  h.dispose();
  complete(response({ sessionId: 'late' }));
  await pending;
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.drafts, []);
});

test('explicit workspace creation forwards DSH draft/preset options', t => {
  const h = harness(t);
  const options = { agentPreset: 'cordis', clearPreviousDraft: false };
  assert.equal(h.start('workspace', options), 'native-result');
  assert.deepEqual(h.nativeStarts, ['workspace']);
  assert.equal(h.nativeOptions[0], options);
  assert.equal(h.nativeReceivers[0], h.uiWorkspace);
  assert.deepEqual(h.requests, []);
});

test('draft requests reuse a standalone blank without reusing attached, archived, subagent or side conversations', async t => {
  const h = harness(t);
  h.update(sessions(
    summary('attached', { blank: true }), summary('archived', { blank: true }),
    summary('child', { blank: true, origin: 'subagent' }),
    summary('side', { blank: true, origin: 'side', parentSessionId: 'standalone', cwd: '/source/project' }),
    summary('standalone', { blank: true }),
  ), { items: [workspace('workspace', 'attached')], archivedSessionIds: ['archived'] });
  await h.start(undefined, { prompt: 'Draft' });
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.opened, ['standalone']);
});

test('preset helper reuses only the current eligible standalone blank through the host', async t => {
  const h = harness(t, { request: async (_url, options) => response({ sessionId: JSON.parse(options.body).sessionId }) });
  h.update(sessions(summary('other-blank', { blank: true }), summary('selected', { blank: true, cwd: '/detached/project', retainedBy: { mainView: 1 } })));
  await h.start(undefined, { agentPreset: 'cordis', clearPreviousDraft: false });
  assert.deepEqual(h.requests, [{ url: '/no-workspace/create', body: { sessionId: 'selected', cwd: '/detached/project', agentPreset: 'cordis' } }]);
  assert.deepEqual(h.opened, ['selected']);
  assert.deepEqual(h.nativeStarts, []);
});

for (const kind of ['attached', 'archived', 'subagent', 'side', 'started']) {
  test(`preset request cannot adopt the current ${kind} session or another blank`, async t => {
    const h = harness(t);
    h.update(sessions(summary('other', { blank: true }), summary('selected', {
      blank: kind !== 'started', origin: ['subagent', 'side'].includes(kind) ? kind : undefined, retainedBy: { mainView: 1 },
    })), { items: kind === 'attached' ? [workspace('current', 'selected')] : [], archivedSessionIds: kind === 'archived' ? ['selected'] : [] });
    await h.start(undefined, { agentPreset: 'cordis' });
    assert.deepEqual(h.requests, [{ url: '/no-workspace/create', body: { agentPreset: 'cordis' } }]);
  });
}

test('host refusal to reuse a stale blank opens the actual returned session', async t => {
  const h = harness(t);
  h.update(sessions(summary('selected', { blank: true, retainedBy: { mainView: 1 } })));
  await h.start(undefined, { agentPreset: 'cordis', prompt: 'New draft' });
  assert.equal(h.requests[0].body.sessionId, 'selected');
  assert.deepEqual(h.opened, ['created']);
  assert.equal(h.drafts[0].sessionId, 'created');
});

test('plain New Session creates a default blank instead of reopening a leftover Creator blank', async t => {
  const h = harness(t);
  h.update(sessions(summary('creator', { blank: true, projectionValues: { agentPreset: 'cordis' }, retainedBy: { mainView: 1 } })));
  await h.start();
  assert.deepEqual(h.requests, [{ url: '/no-workspace/create', body: {} }]);
  assert.deepEqual(h.opened, ['created']);
});

test('identical concurrent preset requests share one host creation and navigation', async t => {
  let complete;
  const h = harness(t, { request: () => new Promise(resolve => { complete = resolve; }) });
  const options = { agentPreset: 'cordis', clearPreviousDraft: false };
  const first = h.start(undefined, options);
  const second = h.start(undefined, { ...options });
  await tick();
  assert.equal(h.requests.length, 1);
  complete(response({ sessionId: 'created' }));
  await Promise.all([first, second]);
  assert.deepEqual(h.opened, ['created']);
});

test('blocked draft initialization reports a localized Chinese notice', async t => {
  const h = harness(t, { draftResult: 'blocked', locale: 'zh-CN' });
  await h.start(undefined, { prompt: 'Draft' });
  assert.equal(h.notices[0].message, '暂时无法填入草稿，请稍后重试');
  assert.deepEqual(h.opened, []);
});

test('No Workspace creates a standalone conversation when no main view is retained', async t => {
  const h = harness(t);
  h.update(sessions(summary('preview', { retainedBy: { preview: 1 } })));
  await h.pick('::dsh-no-workspace');
  assert.deepEqual(h.requests, [{ url: '/no-workspace/create', body: {} }]);
  assert.deepEqual(h.opened, ['created']);
});

for (const first of ['sessions', 'workspaces']) {
  test(`a quick No Workspace pick waits for both feeds when ${first} arrives first`, async t => {
    const h = harness(t);
    h.pick('destination-workspace');
    const picked = h.pick('::dsh-no-workspace');
    await tick();
    assert.equal(h.requests.length, 0);
    const nextSessions = sessions(main('destination-session'));
    const nextWorkspaces = { items: [workspace('destination-workspace', 'destination-session')] };
    h.update(first === 'sessions' ? nextSessions : null, first === 'workspaces' ? nextWorkspaces : null);
    await tick();
    assert.equal(h.requests.length, 0, 'Neither feed alone settles the transition');
    h.update(nextSessions, nextWorkspaces);
    await picked;
    assert.deepEqual(h.requests, [{ url: '/no-workspace/detach', body: { sessionId: 'destination-session' } }]);
    assert.deepEqual(h.opened, ['destination-session']);
    assert.equal(h.listeners.size, 0);
  });
}

test('repeated creation actions share one request and one navigation', async t => {
  let complete;
  const h = harness(t, { request: () => new Promise(resolve => { complete = resolve; }) });
  const first = h.routes.nativeChord();
  const second = h.routes.sidebar();
  await tick();
  assert.equal(h.requests.length, 1);
  complete(response({ sessionId: 'created' }));
  await Promise.all([first, second]);
  assert.deepEqual(h.opened, ['created']);
});

test('disposal restores the inherited navigation method and native actions', async t => {
  const h = harness(t);
  h.dispose();
  assert.equal(h.uiWorkspace.startSession, h.originalStart);
  assert.equal(Object.hasOwn(h.uiWorkspace, 'startSession'), false);
  assert.equal(h.routes.nativeMenu(), 'native-result');
  await tick();
  assert.deepEqual(h.requests, []);
});

test('disposal preserves a later wrapper while deactivating the old standalone adapter', async t => {
  const h = harness(t);
  const standalone = h.uiWorkspace.startSession;
  const later = function (...args) { return standalone.apply(this, args); };
  h.uiWorkspace.startSession = later;
  h.dispose();
  assert.equal(h.uiWorkspace.startSession, later);
  assert.equal(h.start(), 'native-result');
  await tick();
  assert.deepEqual(h.requests, []);
});

test('disposal cancels queued standalone actions and releases workspace subscriptions', async t => {
  const h = harness(t);
  h.pick('destination-workspace');
  const selected = h.pick('::dsh-no-workspace');
  const created = h.start();
  assert.equal(h.listeners.size, 2);
  h.dispose();
  await Promise.all([selected, created]);
  assert.equal(h.listeners.size, 0);
  assert.deepEqual(h.requests, []);
  assert.deepEqual(h.opened, []);
  assert.deepEqual(h.errors, []);
});

for (const action of ['create', 'detach']) {
  test(`a late ${action} response after disposal cannot navigate a newly loaded plugin`, async t => {
    let complete;
    const h = harness(t, { request: () => new Promise(resolve => { complete = resolve; }) });
    const pending = action === 'create' ? h.start() : h.pick('::dsh-no-workspace');
    await tick();
    h.dispose();
    h.reapply();
    complete(response({ sessionId: 'late' }));
    await pending;
    assert.deepEqual(h.opened, []);
    assert.deepEqual(h.errors, []);
  });
}

test('native picker failures release navigation subscriptions immediately', t => {
  const h = harness(t);
  assert.throws(() => h.pick('workspace', () => { throw new Error('navigation failed'); }), /navigation failed/);
  assert.equal(h.listeners.size, 0);
});

test('standalone composer remains usable and native enabled composers keep their props', t => {
  const h = harness(t);
  const enabled = { sessionId: 'standalone', disabled: false };
  assert.deepEqual(h.composer.component(enabled).props, enabled);
  const adapted = h.composer.component({ sessionId: 'standalone', disabled: true, workspacePickerOpen: true, onRequestWorkspace() {} }).props;
  assert.equal(adapted.disabled, false);
  assert.equal(adapted.workspacePickerOpen, false);
  assert.equal(adapted.onRequestWorkspace, undefined);
});

test('an embedded conversation composer keeps its native workspace requirement', t => {
  const h = harness(t);
  const locked = { sessionId: 'review', disabled: true, workspacePickerOpen: true, onRequestWorkspace() {} };
  const embedded = { ...locked, occurrence: 'embedded' };
  assert.deepEqual(h.composer.component(embedded).props, embedded);
  assert.equal(h.composer.component({ ...locked, occurrence: 'main' }).props.disabled, false);
  assert.equal(h.composer.component(locked).props.disabled, false, 'Hosts without occurrences render only the main conversation');
});

const conversationChip = slot => `<div data-slot="${slot}"><div data-conversation-content="" data-conversation-session="shown">
  <button aria-haspopup="menu" aria-label="Choose workspace"><svg></svg><span>Choose workspace</span></button></div></div>`;

test('a picker in an embedded conversation stays native and never acts for the main view', async t => {
  const h = harness(t);
  h.update(undefined, { items: [{ ...workspace('real'), title: 'Real' }] });
  h.document.body.innerHTML = conversationChip('forge.review.conversation');
  const button = h.document.querySelector('button');
  const anchorRef = { current: button };
  const picked = [];
  const props = h.pickerProps({ anchorRef, onPick: id => picked.push(id) });
  assert.deepEqual(Array.from(props.useWorkspaces(state => state.items), item => item.workspaceId), ['real']);
  assert.equal(props.selectedId, undefined);
  props.onPick('real');
  assert.deepEqual(picked, ['real']);
  h.mountPicker({ anchorRef, selectedId: undefined });
  await tick();
  assert.equal(button.hasAttribute('data-dsh-nw-chip'), false);
  assert.equal(button.querySelector('span').textContent, 'Choose workspace');
  h.start();
  await tick();
  assert.deepEqual(h.requests.map(request => request.url), ['/no-workspace/create'], 'The embedded pick does not hold main navigation');
});

test('a picker in the main conversation slot keeps the standalone option', t => {
  const h = harness(t);
  h.document.body.innerHTML = conversationChip('main.conversation');
  const props = h.pickerProps({ anchorRef: { current: h.document.querySelector('button') } });
  assert.equal(props.selectedId, '::dsh-no-workspace');
  assert.equal(props.useWorkspaces(state => state.items[0].workspaceId), '::dsh-no-workspace');
});

for (const [locale, expected] of [['en', 'No Workspace'], ['zh-CN', '无工作区'], ['ZH-tw', '无工作区'], ['fr', 'No Workspace'], ['', 'No Workspace']]) {
  test(`standalone section heading follows locale ${JSON.stringify(locale)} and updates in place`, async t => {
    const h = harness(t, { locale });
    const doc = h.document;
    doc.body.innerHTML = `<div id="real"><div role="treeitem" aria-expanded="true" data-row-key="workspace:real">Ungrouped</div></div>
      <div id="standalone"><div role="treeitem" aria-expanded="true" data-row-key="workspace:">Ungrouped</div>
      <div role="treeitem" aria-selected="true"><span></span><span>Standalone session</span></div></div>`;
    const section = doc.getElementById('standalone');
    const children = [...section.childNodes];
    await tick();
    assert.equal(section.getAttribute('data-dsh-nw-heading'), expected);
    assert.equal(doc.getElementById('real').hasAttribute('data-dsh-nw-ungrouped'), false);
    assert.equal(doc.getElementById('real').hasAttribute('data-dsh-nw-heading'), false);
    const header = section.firstElementChild;
    assert.equal(doc.defaultView.getComputedStyle(header).display, 'none');
    doc.documentElement.lang = expected === 'No Workspace' ? 'zh-CN' : 'en-US';
    await tick();
    assert.equal(section.getAttribute('data-dsh-nw-heading'), expected === 'No Workspace' ? '无工作区' : 'No Workspace');
    assert.deepEqual([...section.childNodes], children, 'Native React children stay mounted');
    h.dispose();
    assert.equal(section.hasAttribute('data-dsh-nw-heading'), false);
    assert.notEqual(doc.defaultView.getComputedStyle(header).display, 'none');
  });
}

test('a collapsed standalone section expands once and releases its heading when reused as a workspace', async t => {
  const h = harness(t);
  const doc = h.document;
  doc.body.innerHTML = '<div><div role="treeitem" aria-expanded="false" data-row-key="workspace:">未分组</div></div>';
  const row = doc.querySelector('[role="treeitem"]');
  let clicks = 0;
  row.addEventListener('click', () => { clicks++; row.setAttribute('aria-expanded', 'true'); });
  await tick();
  assert.equal(clicks, 1);
  assert.equal(row.parentElement.getAttribute('data-dsh-nw-heading'), 'No Workspace');
  row.setAttribute('data-row-key', 'workspace:real');
  row.textContent = 'Actual workspace';
  await tick();
  assert.equal(row.parentElement.hasAttribute('data-dsh-nw-ungrouped'), false);
  assert.equal(row.parentElement.hasAttribute('data-dsh-nw-heading'), false);
});

test('standalone chip follows semantic picker state through all host locales and native text updates', async t => {
  const h = harness(t, { locale: 'ja' });
  h.document.body.innerHTML = '<button aria-haspopup="menu" aria-label="ワークスペースを選択"><svg></svg><span>ワークスペースを選択</span><svg></svg></button>';
  const button = h.document.querySelector('button');
  const label = button.querySelector('span');
  const anchorRef = { current: button };
  const render = h.mountPicker({ anchorRef, selectedId: undefined });
  await tick();
  assert.equal(label.textContent, 'No Workspace');
  assert.equal(button.getAttribute('aria-label'), 'No Workspace');
  assert.equal(button.hasAttribute('data-dsh-nw-chip'), true);
  for (const locale of ['en', 'zh-CN', 'ja', 'es', 'fr', 'de', 'ru', 'pt', 'en']) {
    h.document.documentElement.lang = locale;
    // Simulate the native locale seat updating both label and accessible name.
    label.firstChild.data = `Native prompt (${locale})`;
    button.setAttribute('aria-label', `Native prompt (${locale})`);
    render({ anchorRef, selectedId: undefined });
    await tick();
    const expected = locale === 'zh-CN' ? '无工作区' : 'No Workspace';
    assert.equal(label.textContent, expected, locale);
    assert.equal(button.getAttribute('aria-label'), expected, locale);
    assert.equal(button.hasAttribute('data-dsh-nw-chip'), true, locale);
  }
  h.dispose();
  assert.equal(label.textContent, 'Native prompt (en)');
  assert.equal(button.getAttribute('aria-label'), 'Native prompt (en)');
  assert.equal(button.hasAttribute('data-dsh-nw-chip'), false);
});

test('another plugin\'s workspace mark is never taken for the chip label', async t => {
  const h = harness(t);
  h.document.body.innerHTML = '<button aria-haspopup="menu" aria-label="Choose workspace"><svg></svg><span>Choose workspace</span><svg></svg></button>';
  const button = h.document.querySelector('button');
  const label = button.querySelector('span');
  const anchorRef = { current: button };
  const render = h.mountPicker({ anchorRef, selectedId: undefined });
  await tick();
  assert.equal(label.textContent, 'No Workspace');
  // DSH 0.4 puts marks in a span before the folder. The real title equals the
  // native placeholder, so React does not write the label again.
  const mark = h.document.createElement('span');
  mark.innerHTML = '<span><i></i><span>Build machine</span></span>';
  const content = mark.innerHTML;
  button.prepend(mark);
  render({ anchorRef, selectedId: 'real-workspace' });
  await tick();
  assert.equal(label.textContent, 'Choose workspace');
  assert.equal(button.hasAttribute('data-dsh-nw-chip'), false);
  // While the workspace list loads, DSH can show a mark with nothing selected.
  render({ anchorRef, selectedId: undefined });
  await tick();
  assert.equal(label.textContent, 'No Workspace');
  assert.equal(mark.innerHTML, content, 'The mark keeps its own nodes');
  mark.remove();
  render({ anchorRef, selectedId: undefined });
  await tick();
  assert.equal(label.textContent, 'No Workspace');
  h.dispose();
  assert.equal(label.textContent, 'Choose workspace');
});

test('the synthetic picker row follows a live locale switch over an unchanged workspace list', t => {
  const h = harness(t);
  h.update(undefined, { items: [{ ...workspace('real'), title: 'Real' }] });
  const list = () => h.pickerProps().useWorkspaces(state => state);
  const titles = () => Array.from(list().items, item => item.title);
  const english = list();
  assert.deepEqual(titles(), ['No Workspace', 'Real']);
  assert.equal(list(), english, 'An unchanged list and locale keep one snapshot identity');
  h.document.documentElement.lang = 'zh-CN';
  assert.deepEqual(titles(), ['无工作区', 'Real']);
  assert.equal(list(), list());
});

for (const title of ['No Workspace', 'Choose workspace', '无工作区', '选择工作区', '研究資料']) {
  test(`a real workspace named ${JSON.stringify(title)} is never marked standalone`, async t => {
    const h = harness(t);
    h.document.body.innerHTML = '<button aria-haspopup="menu" aria-label="Choose workspace"><svg></svg><span>Choose workspace</span><svg></svg></button><button id="other" aria-haspopup="menu"><span>No Workspace</span></button>';
    const button = h.document.querySelector('button');
    const label = button.querySelector('span');
    const anchorRef = { current: button };
    const render = h.mountPicker({ anchorRef, selectedId: undefined });
    await tick();
    // React skips a text write when the real title equals its prior virtual
    // placeholder. Otherwise it writes the real title, even if it happens to
    // equal the plugin's current replacement.
    if (title !== 'Choose workspace') label.firstChild.data = title;
    render({ anchorRef, selectedId: 'real-workspace' });
    await tick();
    assert.equal(label.textContent, title);
    assert.equal(button.getAttribute('aria-label'), 'Choose workspace');
    assert.equal(button.hasAttribute('data-dsh-nw-chip'), false);
    assert.equal(h.document.querySelector('#other').hasAttribute('data-dsh-nw-chip'), false);
    label.firstChild.data = 'Choose workspace';
    render({ anchorRef, selectedId: undefined });
    await tick();
    assert.equal(label.textContent, 'No Workspace', 'Detachment restores the standalone label');
    assert.equal(button.hasAttribute('data-dsh-nw-chip'), true);
  });
}
