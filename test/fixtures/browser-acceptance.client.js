window.__ModuleLoader__.load({
  id: 'no-workspace-qa-client',
  factory: () => ({
    inject: ['uiWorkspace', 'sessions', 'workspaces', 'conversation', 'slots', 'locale', 'configForms', 'loader'],
    apply(ctx) {
      let resumeWorkspace;
      let releaseCreatedSession;
      let hiddenSessionIds;
      let pendingCreation;
      let restoreFetch;
      const heldResponses = new Map();
      const originalOpenWorkspace = ctx.uiWorkspace.openWorkspace;
      const originalDescriptor = Object.getOwnPropertyDescriptor(ctx.uiWorkspace, 'openWorkspace');
      function restoreWorkspaceNavigation() {
        if (originalDescriptor) Object.defineProperty(ctx.uiWorkspace, 'openWorkspace', originalDescriptor);
        else delete ctx.uiWorkspace.openWorkspace;
      }
      // DSH 0.4 shows other plugins' marks in the workspace chip. Register one
      // from boot, so a reload shows it as soon as the workspace is known.
      let removeMark;
      if (window.sessionStorage?.getItem('no-workspace-qa-mark')) {
        const name = 'conversation.hero.workspace.mark';
        ctx.slots.inject(name, () => removeMark = ctx.slots.register({ name, id: 'no-workspace-qa', order: 100 }, () => 'QA mark'));
      }
      const current = () => Object.values(ctx.sessions.list.getSnapshot().byId)
        .find(row => (row.retainedBy.mainView || 0) > 0)?.id;
      function pluginDraftAction() {
        const action = ctx.slots.entries('plugins.add.actions').find(entry => entry.options.id === 'create-plugin')?.inject?.();
        if (action?.startPluginDraft) return { preset: 'ptc', start: action.startPluginDraft };
        const settings = ctx.slots.entries('settings.section').find(entry => entry.options.id === 'agent-presets');
        const start = action?.startCreatorDraft ?? settings?.inject?.().startCreatorDraft;
        return start && { preset: 'cordis', start };
      }
      window.__noWorkspaceQa = {
        async setLocale(id) {
          // LocaleRuntime publishes optimistically and discards the settings
          // promise. Observe the actual native write, without issuing a second
          // write or treating the transient document language as completion.
          const scope = ctx.configForms.get('locale');
          const descriptor = Object.getOwnPropertyDescriptor(scope, 'set');
          const original = scope.set;
          let pending;
          scope.set = function (...args) { return pending = original.apply(this, args); };
          try { ctx.locale.setLocale(id); }
          finally {
            if (descriptor) Object.defineProperty(scope, 'set', descriptor);
            else delete scope.set;
          }
          if (!pending || !await pending) throw new Error('Native locale preference was not saved');
          return ctx.locale.getSnapshot().active;
        },
        async start(options, workspaceId) {
          await ctx.uiWorkspace.startSession(workspaceId, options);
          return current();
        },
        current,
        holdCreatedSession() {
          const list = ctx.sessions.list;
          const known = list.getSnapshot().byId;
          const publish = list.set;
          const navigation = ctx.uiWorkspace;
          const start = navigation.startSession;
          const descriptor = Object.getOwnPropertyDescriptor(navigation, 'startSession');
          const held = new Map();
          function restoreStart() {
            if (descriptor) Object.defineProperty(navigation, 'startSession', descriptor);
            else delete navigation.startSession;
          }
          hiddenSessionIds = () => [...held.keys()];
          // Hold only new rows. Native retention updates for the sidebar
          // target still reach the plugin and the real DSH UI.
          list.set = snapshot => {
            for (const id of snapshot.ids) {
              if (!known[id]) held.set(id, snapshot.byId[id]);
            }
            publish({ ...snapshot, ids: snapshot.ids.filter(id => known[id]),
              byId: Object.fromEntries(Object.entries(snapshot.byId).filter(([id]) => known[id])),
            });
          };
          navigation.startSession = function (workspaceId, options) {
            restoreStart();
            pendingCreation = start.call(this, workspaceId, options);
            return pendingCreation;
          };
          releaseCreatedSession = () => {
            const pending = pendingCreation;
            pendingCreation = undefined;
            if (!pending) restoreStart();
            list.set = publish;
            if (held.size) {
              const snapshot = list.getSnapshot();
              publish({ ...snapshot, ids: [...held.keys(), ...snapshot.ids],
                byId: { ...snapshot.byId, ...Object.fromEntries(held) },
              });
            }
            releaseCreatedSession = undefined;
            hiddenSessionIds = undefined;
            return pending;
          };
        },
        hiddenSessionIds: () => hiddenSessionIds(),
        async releaseCreatedSession() { return releaseCreatedSession(); },
        holdNavigationResponses() {
          const fetch = window.fetch;
          window.fetch = async function (url, ...args) {
            const response = await fetch.call(this, url, ...args);
            if (url === '/no-workspace/create' || url === '/no-workspace/detach') {
              const body = await response.clone().json();
              await new Promise(resolve => heldResponses.set(url, { body, resolve }));
            }
            return response;
          };
          restoreFetch = () => { window.fetch = fetch; };
        },
        heldResponse: url => heldResponses.get(url)?.body,
        releaseNavigationResponse(url) {
          const { resolve } = heldResponses.get(url);
          heldResponses.delete(url);
          resolve();
        },
        restoreNavigationResponses() {
          restoreFetch?.();
          restoreFetch = undefined;
          for (const { resolve } of heldResponses.values()) resolve();
          heldResponses.clear();
        },
        workspaceOf: id => ctx.workspaces.list.getSnapshot().items.find(w => w.sessionIds.includes(id))?.title,
        workspaceTitle: id => ctx.workspaces.list.getSnapshot().items.find(w => w.workspaceId === id)?.title,
        holdWorkspaceNavigation() {
          const pending = new Promise(resolve => { resumeWorkspace = resolve; });
          ctx.uiWorkspace.openWorkspace = async function (...args) {
            await pending;
            return originalOpenWorkspace.apply(this, args);
          };
        },
        resumeWorkspaceNavigation() {
          restoreWorkspaceNavigation();
          resumeWorkspace?.();
          resumeWorkspace = undefined;
        },
        async checkPluginReload() {
          const entry = [...ctx.loader.entries()].find(item => item.options.name === 'dsh-plugin-no-workspace');
          const slots = ['conversation.composer.bar', 'conversation.hero.workspace'].map(name =>
            ctx.slots.entries(name).find(item => (item.options.priority || 0) === 0));
          const marker = Symbol.for('dsh-plugin-no-workspace.wrapped');
          const originals = slots.map(slot => slot[marker].original);
          const styles = () => document.querySelectorAll('style[data-plugin="dsh-plugin-no-workspace"]').length;
          await ctx.loader.update(entry.id, { disabled: true });
          const restored = slots.every((slot, i) => slot.component === originals[i] && !slot[marker])
            && styles() === 0;
          await ctx.loader.update(entry.id, { disabled: false });
          await entry.fiber.await();
          return restored && slots.every((slot, i) => slot[marker]?.original === originals[i] && slot.component !== originals[i])
            && styles() === 1;
        },
        openInSidebar(id) {
          ctx.get('sidebarRight').openResource(`dsh-resource://subagentchat/session/${encodeURIComponent(id)}`, { kind: 'subagentchat', destination: 'sidebar' });
        },
        closeSidebar() {
          const sidebar = ctx.get('sidebarRight');
          sidebar.close(sidebar.active().id);
          if (sidebar.isExpanded()) sidebar.toggleExpanded();
        },
        removeWorkspaceMark() {
          window.sessionStorage.removeItem('no-workspace-qa-mark');
          removeMark();
        },
        listed: id => !!ctx.sessions.list.getSnapshot().byId[id],
        opened: id => ctx.sessions.binding(id)?.session.getSnapshot().openState === 'open',
        open: id => ctx.uiWorkspace.openSession(id),
        pluginDraftPreset: () => pluginDraftAction()?.preset,
        startPluginDraft() {
          const action = pluginDraftAction();
          if (!action) throw new Error('Native plugin draft action is unavailable');
          action.start();
        },
        blanks: () => Object.values(ctx.sessions.list.getSnapshot().byId).filter(row => row.blank)
          .map(row => ({ id: row.id, preset: row.projectionValues?.agentPreset })),
        workspaceCount: () => ctx.workspaces.list.getSnapshot().items.length,
      };
      ctx.effect(() => () => {
        if (resumeWorkspace) window.__noWorkspaceQa.resumeWorkspaceNavigation();
        releaseCreatedSession?.();
        window.__noWorkspaceQa.restoreNavigationResponses();
        delete window.__noWorkspaceQa;
      });
    },
  }),
});
