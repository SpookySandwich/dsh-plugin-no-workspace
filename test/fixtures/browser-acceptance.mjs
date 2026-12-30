import assert from 'node:assert/strict';
import { mkdir, realpath } from 'node:fs/promises';
import { join, basename, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';

export const inject = ['workspaceRegistry', 'webServer', 'sessions', 'sessionProjections', 'sessionPersistence', 'sessionController'];
export async function apply(ctx) {
  const home = resolve(process.env.DSH_HOME ?? '.');
  assert.equal(dirname(home), resolve(tmpdir()));
  assert.ok(basename(home).startsWith('dsh-no-workspace-e2e-'));
  const folder = join(home, 'fixture-workspace');
  await mkdir(folder, { recursive: true });
  const registry = ctx.workspaceRegistry;
  const environments = registry.environments;
  const main = environments ? await realpath(folder) : folder;
  const workspace = registry.list().find(w => (environments ? environments.mainDirectory(w.defaultEnvironmentId) : w.path) === main)
    ?? await registry.create(folder, 'No Workspace acceptance');
  if (environments?.get(workspace.defaultEnvironmentId)?.resources.length === 1) {
    const extra = join(home, 'fixture-workspace-extra');
    await mkdir(extra, { recursive: true });
    await environments.setResources(workspace.defaultEnvironmentId, [
      { kind: 'dir', path: main },
      { kind: 'dir', path: extra },
    ]);
  }
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/qa/no-workspace',
    async handler(request, response) {
      if (request.method === 'DELETE') {
        for (const entry of registry.list()) await registry.delete(entry.id);
      }
      if (request.method === 'PATCH') {
        const title = new URL(request.url, 'http://qa.local').searchParams.get('title');
        assert.ok(['No Workspace', 'Choose workspace', '研究資料', 'No Workspace acceptance'].includes(title));
        await workspace.setTitle(title);
      }
      const params = new URL(request.url, 'http://qa.local').searchParams;
      let sessionId = params.get('sessionId');
      if (request.method === 'POST' && !sessionId) {
        ({ sessionId } = await ctx.sessionController.create({ workspaceId: workspace.id }));
      }
      const session = sessionId && ctx.sessions.get(sessionId);
      if (request.method === 'POST') {
        const { createUserMessage } = await import('@deepseek-ai/dsh-llm');
        session.append('turn/start', { turn: 1 });
        session.append('user/message', createUserMessage({ source: { kind: 'user' },
          content: [{ type: 'text', text: `Persisted message for ${sessionId}` }],
        }), { surfaceOp: 'append' });
        const reason = params.has('failed') ? { kind: 'error', error: { code: 'UNKNOWN', message: 'Fixture failure' } } : { kind: 'completed' };
        session.append('turn/end', { turn: 1, reason });
        await ctx.sessionPersistence.flush();
      }
      const stored = sessionId ? await ctx.sessionPersistence.stat(sessionId) : undefined;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ workspaceId: workspace.id, sessionIds: [...workspace.sessionIds],
        workspaceDirectories: environments?.get(workspace.defaultEnvironmentId)?.resources.map(resource => resource.path),
        memberships: sessionId ? ctx.workspaceRegistry.list().filter(w => w.sessionIds.includes(sessionId)).map(w => w.id) : [],
        agentPreset: session ? ctx.sessionProjections.stateOf(session, 'agentPreset') : stored?.header.agentPreset,
        stored: stored ?? null,
      }));
    },
  }));
}
