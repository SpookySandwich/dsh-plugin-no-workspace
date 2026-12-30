window.__ModuleLoader__.load({
  id: 'dsh-plugin-no-workspace',
  factory: (require) => {
    const React = require('react');
    const styles = {
      insert(css) {
        if (typeof document === 'undefined') return function () {};
        const prev = document.querySelector('style[data-plugin="dsh-plugin-no-workspace"]');
        if (prev) {
          prev.textContent = css;
          return function () { prev.remove(); };
        }
        const tag = document.createElement('style');
        tag.dataset.plugin = 'dsh-plugin-no-workspace';
        tag.textContent = css;
        document.head.appendChild(tag);
        return function () { tag.remove(); };
      }
    };
    return (function () {
// dsh-plugin-no-workspace — client half.
//
// Keep DSH's native components mounted. Wrapping the existing slot entries in
// place preserves their children, stores, actions, locale, and directory flow.

const ROUTE = '/no-workspace';
const NO_WORKSPACE_ID = '::dsh-no-workspace';
const WRAPPED = Symbol.for('dsh-plugin-no-workspace.wrapped');

const CSS = `
:root {
  --dsh-nw-folder-off-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 7v11a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-7l-2-3H5a2 2 0 0 0-2 2v1z'/%3E%3Cpath d='M3 3l18 18'/%3E%3C/svg%3E");
}
button[data-dsh-nw-chip] > svg:first-of-type { display: none; }
button[data-dsh-nw-chip]::before {
  content: '';
  flex: none;
  width: 16px;
  height: 16px;
  opacity: 0.9;
  background-color: currentColor;
  -webkit-mask: var(--dsh-nw-folder-off-mask) center / contain no-repeat;
  mask: var(--dsh-nw-folder-off-mask) center / contain no-repeat;
}

/* DSH's native picker renders every item as a Workspace folder. Restyle only
   the synthetic No Workspace row so it matches the trigger semantics. */
button[data-dsh-nw-picker-item] > span:first-child > svg { display: none; }
button[data-dsh-nw-picker-item] > span:first-child::before {
  content: '';
  display: block;
  width: 16px;
  height: 16px;
  background-color: currentColor;
  -webkit-mask: var(--dsh-nw-folder-off-mask) center / contain no-repeat;
  mask: var(--dsh-nw-folder-off-mask) center / contain no-repeat;
}

/* Keep DSH's native browser and session rows, but remove the redundant
   Ungrouped project-row wrapper around standalone conversations. */
[data-dsh-nw-ungrouped] > [role='treeitem'][aria-expanded] { display: none; }

/* Match the native Workspaces section label. The heading and its spacing keep
   standalone conversations distinct from the last Workspace without a divider.
   Attribute-backed copy follows the picker locale without inserting children
   into DSH's React-owned tree. */
[data-dsh-nw-ungrouped][data-dsh-nw-heading]:not(:first-child) {
  margin-top: 12px;
}
[data-dsh-nw-ungrouped]::before {
  content: attr(data-dsh-nw-heading);
  display: block;
  padding: 8px var(--dsh-sidebar-row-padding, 4px);
  /* DSH 0.2.2-rc.1 shifts its label left 1px; the fallback keeps older
     versions' unshifted 4px inset when the row-padding variable is absent. */
  padding-inline-start: calc(var(--dsh-sidebar-row-padding, 5px) - 1px);
  margin-bottom: 4px;
  font: inherit;
  line-height: 20px;
  color: var(--dsw-alias-label-tertiary, #8a8a8a);
}

/* Keep the native leading status slot, title gap, and overflow-button padding.
   Blank, populated, and running rows then share the same title column, while
   status dots and other native leading decorations remain visible. */
`;

function getLocale() {
  try {
    const lang = document.documentElement.lang || navigator.language || 'en';
    return lang.toLowerCase().startsWith('zh') ? 'zh' : 'en';
  } catch (_) {
    return 'en';
  }
}

async function postJson(path, body) {
  const response = await fetch(ROUTE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) {
    throw new Error(result.error || ('Request failed with status ' + response.status));
  }
  return result;
}

function installStandaloneNavigation(ctx) {
  const navigation = ctx.uiWorkspace;
  const originalStart = navigation.startSession;
  const originalDescriptor = Object.getOwnPropertyDescriptor(navigation, 'startSession');
  let active = true;
  const lifetime = new AbortController();
  const creations = new Map();
  let workspaceSelection = null;

  function currentSessionId() {
    const byId = ctx.sessions.list.getSnapshot().byId;
    return Object.keys(byId).find(function (id) { return (byId[id].retainedBy.mainView || 0) > 0; });
  }

  function reusableStandaloneBlank(currentOnly = false, preset) {
    const sessions = ctx.sessions.list.getSnapshot();
    const workspaces = ctx.workspaces.list.getSnapshot();
    const attached = new Set(workspaces.items.flatMap(function (workspace) { return workspace.sessionIds; }));
    const archived = new Set(workspaces.archivedSessionIds);
    const current = currentSessionId();
    const candidates = currentOnly ? [current] : [current].concat(sessions.ids.filter(id => id !== current));
    return candidates.find(function (id) {
      const summary = sessions.byId[id];
      const listed = summary?.projectionValues?.agentPreset;
      // Reuse only ordinary conversations. Subagent children and side
      // conversations (DSH 0.2.3-alpha.3 /side) belong to their parent session.
      return summary && summary.blank && !summary.origin
        && (preset === undefined || typeof listed !== 'string' || listed === preset)
        && !attached.has(id) && !archived.has(id);
    });
  }

  async function waitForWorkspaceSelection() {
    while (active && workspaceSelection) await workspaceSelection.promise;
  }

  function openPreparedSession(sessionId, options) {
    const initialize = options && (options.prompt !== undefined
      || (options.whenDraftExists ?? (options.clearPreviousDraft === true ? 'replace' : 'keep')) === 'replace');
    if (!initialize) return navigation.openSession(sessionId);
    // Retain before preparing the draft, just as native workspace navigation
    // does. Keep the reference until openSession acquires main-view ownership.
    const reference = ctx.sessions.retain(sessionId, { source: 'controllerOperation' });
    try {
      const input = ctx.conversation?.input;
      if (typeof input?.requestDraftInitialization !== 'function'
        || input.requestDraftInitialization(reference.binding, {
          prompt: options.prompt, clearPreviousDraft: options.clearPreviousDraft,
          ...(options.whenDraftExists === undefined ? {} : { whenDraftExists: options.whenDraftExists }),
        }) === 'blocked') {
        throw new Error(getLocale() === 'zh'
          ? '\u6682\u65f6\u65e0\u6cd5\u586b\u5165\u8349\u7a3f\uff0c\u8bf7\u7a0d\u540e\u91cd\u8bd5'
          : 'Could not fill the draft. Please try again shortly.');
      }
      navigation.openSession(sessionId);
    } finally {
      reference.release();
    }
  }

  async function waitForCreatedSession(sessionId, signal) {
    if (signal.aborted) return false;
    const list = ctx.sessions.list;
    const listed = () => Boolean(list.getSnapshot().byId[sessionId]);
    if (listed()) return true;
    // The HTTP reply can arrive before the session list that makes the ID
    // retainable by the client. Keep waiting while this navigation is active.
    return new Promise(function (resolve) {
      const unsubscribe = list.subscribe(check);
      signal.addEventListener('abort', cancel, { once: true });
      check();
      function finish() {
        unsubscribe();
        signal.removeEventListener('abort', cancel);
      }
      function cancel() {
        finish();
        resolve(false);
      }
      function check() {
        if (signal.aborted) return cancel();
        if (!listed()) return;
        finish();
        resolve(true);
      }
    });
  }

  function beginNavigation() {
    const signal = ctx.get?.('layout')?.beginNavigation?.();
    return signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  }

  function createAndOpen(body, options) {
    const key = options && JSON.stringify([body, options.prompt, options.clearPreviousDraft, options.whenDraftExists]);
    const existing = creations.get(key);
    if (existing && !existing.signal.aborted) return existing.promise;
    const signal = beginNavigation();
    const promise = postJson('/create', body).then(async function ({ sessionId }) {
      if (await waitForCreatedSession(sessionId, signal) && !signal.aborted) openPreparedSession(sessionId, options);
      return sessionId;
    }).catch(function (error) {
      if (!signal.aborted) throw error;
    }).finally(function () {
      if (creations.get(key)?.promise === promise) creations.delete(key);
    });
    creations.set(key, { signal, promise });
    return promise;
  }

  async function openStandaloneSession(options) {
    await waitForWorkspaceSelection();
    if (!active) return;
    const preset = options?.agentPreset;
    // In rc.5, native Creator navigation reuses matching workspace blanks across
    // the workspace. For standalone sessions, intentionally check the current
    // selected blank only (preserving other-mode drafts and avoiding jumps to
    // background standalone blanks).
    const reusable = options !== undefined && reusableStandaloneBlank(preset !== undefined, preset);
    if (reusable && preset === undefined) {
      openPreparedSession(reusable, options);
      return reusable;
    }
    if (options !== undefined) {
      const body = preset === undefined ? {} : { agentPreset: preset };
      if (reusable) {
        body.sessionId = reusable;
        // A detached blank can retain its former workspace's working directory.
        const cwd = ctx.sessions.list.getSnapshot().byId[reusable]?.cwd;
        if (cwd !== undefined) body.cwd = cwd;
      }
      return createAndOpen(body, options);
    }
    // Ordinary New Session asks the host for a fresh default-preset session,
    // never reopening a leftover Creator blank. (Native DSH rc.5 reuses existing
    // workspace blanks; intentional plugin policy keeps standalone chats fresh).
    return createAndOpen({});
  }

  async function selectNoWorkspace(props) {
    if (!active) return;
    if (props.onClose) props.onClose();
    await waitForWorkspaceSelection();
    if (!active) return;
    const current = currentSessionId();
    if (!current) return openStandaloneSession();
    // Membership can lag behind main-view retention; the idempotent host route
    // decides whether the selected conversation still belongs to a workspace.
    const signal = beginNavigation();
    try {
      await postJson('/detach', { sessionId: current });
      if (!signal.aborted) navigation.openSession(current);
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  // The picker changes its optimistic chip before navigation retains the new
  // main conversation. Wait for both feeds before a following standalone action.
  function trackWorkspaceSelection(workspaceId) {
    if (!active) return;
    if (workspaceSelection) workspaceSelection.finish();
    const disposers = [];
    let resolve;
    let reject;
    let timer;
    const transition = { promise: new Promise(function (yes, no) { resolve = yes; reject = no; }), finish: finish };
    workspaceSelection = transition;
    function finish(error) {
      if (workspaceSelection !== transition) return;
      workspaceSelection = null;
      clearTimeout(timer);
      disposers.splice(0).forEach(function (dispose) { dispose(); });
      if (error) reject(error); else resolve();
    }
    function check() {
      const current = currentSessionId();
      const destination = ctx.workspaces.list.getSnapshot().items.find(function (w) { return w.workspaceId === workspaceId; });
      if (current && destination && destination.sessionIds.includes(current)) finish();
    }
    // Failures are reported by the following action, when there is one.
    transition.promise.catch(function () {});
    timer = setTimeout(function () { finish(new Error('Workspace navigation did not complete; please select the workspace again.')); }, 15000);
    disposers.push(ctx.sessions.list.subscribe(check), ctx.workspaces.list.subscribe(check));
    check();
    return finish;
  }

  function startSession(workspaceId, options) {
    if (!active || workspaceId !== undefined) return originalStart.apply(this, arguments);
    return openStandaloneSession(options).catch(function (error) {
      if (active) {
        // Use the same notice channel as DSH's creation/draft refusal path.
        if (typeof navigation.notify === 'function') navigation.notify({ kind: 'createFailed', message: error.message });
        console.error('standalone session creation failed:', error);
      }
    });
  }
  // Buttons, native menus, rebound chords and browser shortcuts all dispatch
  // here, after DSH has applied its own input ownership and composition rules.
  navigation.startSession = startSession;

  return {
    selectNoWorkspace: function (props) {
      return selectNoWorkspace(props).catch(function (error) {
        if (active) console.error('no-workspace selection failed:', error);
      });
    },
    trackWorkspaceSelection: trackWorkspaceSelection,
    dispose: function () {
      if (!active) return;
      active = false;
      if (workspaceSelection) workspaceSelection.finish();
      lifetime.abort();
      // Cordis returns a fresh tracing proxy when a method is read. Compare
      // the stored descriptor so disposal also works for real Service objects.
      if (Object.getOwnPropertyDescriptor(navigation, 'startSession')?.value === startSession) {
        if (originalDescriptor) Object.defineProperty(navigation, 'startSession', originalDescriptor);
        else delete navigation.startSession;
      }
    },
  };
}

const syntheticSnapshots = new WeakMap();
function syntheticWorkspaceSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return snapshot;
  const title = getLocale() === 'zh' ? '\u65e0\u5de5\u4f5c\u533a' : 'No Workspace';
  const cached = syntheticSnapshots.get(snapshot);
  if (cached && cached.items[0].title === title) return cached;
  const synthetic = {
    workspaceId: NO_WORKSPACE_ID,
    title: title,
    path: '',
    sessionIds: [],
  };
  const transformed = Object.assign({}, snapshot, {
    items: [synthetic].concat((snapshot.items || []).filter(function (item) {
      return item && item.workspaceId !== NO_WORKSPACE_ID;
    })),
  });
  syntheticSnapshots.set(snapshot, transformed);
  return transformed;
}

function inMainConversation(element) {
  const content = element?.closest('[data-conversation-content]');
  return !content || content.closest('[data-slot]')?.getAttribute('data-slot') === 'main.conversation';
}

function wrapComposerEntry(entry) {
  if (!entry || entry[WRAPPED]) return function () {};
  const NativeComposer = entry.component;
  function StandaloneComposer(props) {
    const unlock = props.sessionId !== undefined && props.disabled === true && props.occurrence !== 'embedded';
    if (!unlock) return React.createElement(NativeComposer, props);
    return React.createElement(NativeComposer, Object.assign({}, props, {
      disabled: false,
      workspacePickerOpen: false,
      onRequestWorkspace: undefined,
      placeholder: getLocale() === 'zh'
        ? '\u63cf\u8ff0\u4f60\u60f3\u8981\u6784\u5efa\u7684\u5185\u5bb9'
        : 'Send a message to start chatting...',
    }));
  }
  StandaloneComposer.displayName = 'NoWorkspaceComposer(' + (NativeComposer.displayName || NativeComposer.name || 'Native') + ')';
  entry.component = StandaloneComposer;
  entry[WRAPPED] = { kind: 'composer', original: NativeComposer };
  return function () {
    if (entry.component === StandaloneComposer) entry.component = NativeComposer;
    delete entry[WRAPPED];
  };
}

function wrapWorkspacePickerEntry(entry, navigation, ui) {
  if (!entry || entry[WRAPPED]) return function () {};
  const NativePicker = entry.component;
  function WorkspaceChipMarker({ anchorRef, selectedId }) {
    // The native picker owns the chip anchor and the optimistic selection.
    // Neither translated text nor a user's workspace title identifies state.
    React.useLayoutEffect(function () {
      const button = anchorRef?.current;
      if (inMainConversation(button)) ui.markChip(button, selectedId);
    });
    React.useLayoutEffect(function () {
      const button = anchorRef?.current;
      return function () { ui.removeChip(button); };
    }, [anchorRef]);
    return null;
  }
  function NoWorkspacePicker(props) {
    const marker = React.createElement(WorkspaceChipMarker, { anchorRef: props.anchorRef, selectedId: props.selectedId });
    if (!inMainConversation(props.anchorRef?.current)) {
      return React.createElement(React.Fragment, null, marker, React.createElement(NativePicker, props));
    }
    const nativeUseWorkspaces = props.useWorkspaces;
    function useWorkspaces(selector, equality) {
      return nativeUseWorkspaces(function (snapshot) {
        return selector(syntheticWorkspaceSnapshot(snapshot));
      }, equality);
    }
    const nativeOnPick = props.onPick;
    const picker = React.createElement(NativePicker, Object.assign({}, props, {
      useWorkspaces: useWorkspaces,
      selectedId: props.selectedId || NO_WORKSPACE_ID,
      onPick: function (workspaceId) {
        if (workspaceId === NO_WORKSPACE_ID) {
          return navigation.selectNoWorkspace(props);
        }
        const finish = navigation.trackWorkspaceSelection(workspaceId);
        try {
          return nativeOnPick(workspaceId);
        } catch (error) {
          if (finish) finish(error);
          throw error;
        }
      },
    }));
    return React.createElement(React.Fragment, null, marker, picker);
  }
  NoWorkspacePicker.displayName = 'NoWorkspacePicker(' + (NativePicker.displayName || NativePicker.name || 'Native') + ')';
  entry.component = NoWorkspacePicker;
  entry[WRAPPED] = { kind: 'picker', original: NativePicker };
  return function () {
    if (entry.component === NoWorkspacePicker) entry.component = NativePicker;
    delete entry[WRAPPED];
  };
}

function patchNativeEntry(ctx, slotName, patch) {
  const restorers = new Map();
  function reconcile() {
    const entries = ctx.slots.entries(slotName) || [];
    entries.forEach(function (entry) {
      if ((entry.options.priority || 0) !== 0 || restorers.has(entry)) return;
      restorers.set(entry, patch(entry));
    });
  }
  reconcile();
  const unsubscribe = ctx.slots.subscribe(slotName, reconcile);
  return function () {
    if (typeof unsubscribe === 'function') unsubscribe();
    restorers.forEach(function (restore) { restore(); });
    restorers.clear();
  };
}

function markNoWorkspaceUi() {
  if (typeof document === 'undefined') return { dispose() {}, markChip() {}, removeChip() {} };
  let active = true;
  let queued = false;
  const chips = new Map();
  // DSH 0.4 can show other plugins' marks in a span before the folder icon.
  function chipLabel(button) {
    return button.querySelector(':scope > span:last-of-type');
  }
  function captureNativeChanges(records) {
    for (const [button, state] of chips) {
      const label = chipLabel(button);
      if (label !== state.label || records.some(record => label && (record.target === label || label.contains(record.target)))) {
        state.label = label;
        state.text = label?.textContent;
      }
      if (records.some(record => record.target === button && record.attributeName === 'aria-label')) {
        state.aria = button.getAttribute('aria-label');
      }
    }
  }
  function writeChip(button, state, standalone) {
    const text = standalone ? (getLocale() === 'zh' ? '\u65e0\u5de5\u4f5c\u533a' : 'No Workspace') : state.text;
    const label = state.label;
    if (label && text !== undefined && label.textContent !== text) {
      // Keep the native text node mounted for React's later locale/title writes.
      if (label.childNodes.length === 1 && label.firstChild.nodeType === 3) label.firstChild.data = text;
      else label.textContent = text;
    }
    const aria = standalone ? text : state.aria;
    if (aria === null) button.removeAttribute('aria-label');
    else if (button.getAttribute('aria-label') !== aria) button.setAttribute('aria-label', aria);
    if (standalone) button.setAttribute('data-dsh-nw-chip', '');
    else button.removeAttribute('data-dsh-nw-chip');
    // These synchronous writes belong to us, not to the native label baseline.
    observer.takeRecords();
  }
  function update() {
    queued = false;
    if (!active) return;
    captureNativeChanges(observer.takeRecords());
    for (const [button, state] of chips) writeChip(button, state, state.selectedId === undefined);

    // The picker does not expose item ids in its DOM. Mark the one row with our
    // exact localized label; attributes and CSS avoid replacing React nodes.
    document.querySelectorAll('button[role="menuitem"]').forEach(function (button) {
      const text = (button.innerText || button.textContent || '').trim();
      const noWorkspace = text === '\u65e0\u5de5\u4f5c\u533a' || text === 'No Workspace';
      if (noWorkspace) button.setAttribute('data-dsh-nw-picker-item', '');
      else if (button.hasAttribute('data-dsh-nw-picker-item')) button.removeAttribute('data-dsh-nw-picker-item');
    });

    // Ungrouped is an implementation bucket, not a user-facing Workspace.
    // Keep it expanded so its native SessionNodeItems remain mounted, then hide
    // only the project header through CSS. Use its stable empty workspace key,
    // since real Workspaces may also be named "Ungrouped" in any locale.
    document.querySelectorAll('[role="treeitem"][aria-expanded]').forEach(function (row) {
      const ungrouped = row.getAttribute('data-row-key') === 'workspace:';
      const section = row.parentElement;
      if (!section) return;
      if (ungrouped) {
        section.setAttribute('data-dsh-nw-ungrouped', '');
        section.setAttribute('data-dsh-nw-heading', getLocale() === 'zh' ? '\u65e0\u5de5\u4f5c\u533a' : 'No Workspace');
        if (row.getAttribute('aria-expanded') === 'false' && !row.hasAttribute('data-dsh-nw-expanding')) {
          row.setAttribute('data-dsh-nw-expanding', '');
          row.click();
        }
      } else if (section.hasAttribute('data-dsh-nw-ungrouped')) {
        section.removeAttribute('data-dsh-nw-ungrouped');
        section.removeAttribute('data-dsh-nw-heading');
      }
    });
  }
  function schedule() {
    if (queued) return;
    queued = true;
    queueMicrotask(update);
  }
  const observer = new MutationObserver(function (records) {
    captureNativeChanges(records);
    schedule();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['aria-expanded', 'aria-label', 'data-row-key', 'lang'],
  });
  update();
  function removeChip(button) {
    captureNativeChanges(observer.takeRecords());
    const state = chips.get(button);
    if (!state) return;
    writeChip(button, state, false);
    chips.delete(button);
  }
  function dispose() {
    captureNativeChanges(observer.takeRecords());
    for (const button of chips.keys()) removeChip(button);
    active = false;
    observer.disconnect();
    document.querySelectorAll('[data-dsh-nw-ungrouped]').forEach(function (section) {
      section.removeAttribute('data-dsh-nw-ungrouped');
      section.removeAttribute('data-dsh-nw-heading');
    });
  }
  return {
    dispose, removeChip,
    markChip(button, selectedId) {
      if (!active || !button) return;
      captureNativeChanges(observer.takeRecords());
      let state = chips.get(button);
      if (!state) {
        const label = chipLabel(button);
        state = { label, text: label?.textContent, aria: button.getAttribute('aria-label') };
        chips.set(button, state);
      }
      state.selectedId = selectedId;
      schedule();
    },
  };
}

return {
  inject: ['slots', 'sessions', 'workspaces', 'uiWorkspace', 'conversation'],
  apply: function (ctx) {
    const navigation = installStandaloneNavigation(ctx);
    const ui = markNoWorkspaceUi();
    const disposers = [styles.insert(CSS), ui.dispose];
    ctx.slots.inject('conversation.composer.bar', function () {
      const dispose = patchNativeEntry(ctx, 'conversation.composer.bar', wrapComposerEntry);
      disposers.push(dispose);
      return dispose;
    });
    ctx.slots.inject('conversation.hero.workspace', function () {
      const dispose = patchNativeEntry(ctx, 'conversation.hero.workspace', function (entry) {
        return wrapWorkspacePickerEntry(entry, navigation, ui);
      });
      disposers.push(dispose);
      return dispose;
    });

    let disposed = false;
    function dispose() {
      if (disposed) return;
      disposed = true;
      navigation.dispose();
      disposers.splice(0).reverse().forEach(function (dispose) {
        if (typeof dispose === 'function') dispose();
      });
    }
    ctx.effect(function () { return dispose; }, 'no-workspace: client adapters');
    return dispose;
  },
};

    })();
  }
});
