// dsh-plugin-no-workspace — host half.
//
// Owns the /no-workspace HTTP route and Cordis service orchestration:
// - POST /no-workspace/detach: Detaches a session from its owning workspace(s),
//   moving it into the standalone/direct chats view without losing session history.
// - POST /no-workspace/create: Creates a fresh standalone session without a workspace.
// - GET /no-workspace/status: Diagnostics endpoint.

import { mkdir, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';

const { version: PLUGIN_VERSION } = createRequire(import.meta.url)('../package.json');

const NO_WORKSPACE_PATH = '/no-workspace';

export const name = 'no-workspace';
export const inject = [
  'sessions',
  'agents',
  'sessionPersistence',
  'sessionQuery',
  'webServer',
  'workspaceRegistry',
  'sessionController',
];

function respondJson(response, status, value) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(JSON.stringify(value));
}

function requestJson(request) {
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder();
    let text = '';
    request.on('data', (chunk) => {
      text += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    });
    request.on('end', () => {
      try {
        text += decoder.decode();
        resolve(text ? JSON.parse(text) : {});
      } catch (error) {
        reject(error);
      }
    });
    request.on('error', reject);
  });
}

function sessionIdOf(value) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError('sessionId must be a non-empty string.');
  }
  return value.trim();
}

/**
 * The main folder of a workspace. DSH 0.4 moved it from the workspace to its
 * default environment, and reading the folder of a missing environment throws.
 */
function workspaceFolder(registry, workspace) {
  if (workspace.path !== undefined) return workspace.path;
  const { environments } = registry;
  const id = workspace.defaultEnvironmentId;
  return environments?.get?.(id) ? environments.mainDirectory(id) : undefined;
}

/**
 * Detach a session from all workspaces it belongs to.
 */
export async function detachSessionFromWorkspaces(ctx, sessionId) {
  const targetId = sessionIdOf(sessionId);
  const registry = ctx.get('workspaceRegistry') || ctx.workspaceRegistry;
  if (!registry) {
    throw new Error('workspaceRegistry service is not available.');
  }

  const rawWorkspaces = typeof registry.list === 'function' ? registry.list() : [];
  const workspaces = Array.isArray(rawWorkspaces) ? rawWorkspaces : [];
  const matches = workspaces.filter(
    (w) => w && Array.isArray(w.sessionIds) && w.sessionIds.includes(targetId)
  );

  if (matches.length === 0) {
    return { ok: true, detached: false, message: 'Session is not attached to any workspace.' };
  }

  const fromWorkspaces = [];
  for (const workspace of matches) {
    if (typeof workspace.detachSession === 'function') {
      await workspace.detachSession(targetId);
      fromWorkspaces.push({
        id: workspace.id,
        title: workspace.title,
        path: workspaceFolder(registry, workspace),
      });
    }
  }

  return {
    ok: true,
    detached: true,
    detachedCount: fromWorkspaces.length,
    fromWorkspaces,
  };
}

function containsFolder(root, candidate) {
  const relation = relative(root, candidate);
  return relation === '' || (!isAbsolute(relation) && relation !== '..' && !relation.startsWith(`..${sep}`));
}

/**
 * The working folder of a chat without a workspace: the plugin's own folder in
 * the DSH home's data category, DSH's dshPath('data', 'no-workspace')
 * (~/.dsh/data/no-workspace by default). It is never the account home: the
 * Windows sandbox refuses a working folder that contains the temp folder, and
 * the home holds AppData\Local\Temp, so every shell command there needed an
 * approval (#7). The folder is made on first use and kept across restarts.
 */
async function standaloneFolder(ctx) {
  const homePath = ctx.get?.('dshHomePath');
  const folder = typeof homePath === 'function'
    ? homePath('data', 'no-workspace')
    : resolve(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), 'data', 'no-workspace');
  const temp = await realpath(tmpdir()).catch(() => resolve(tmpdir()));
  // A TEMP set inside the folder cannot be inside a sibling of it.
  for (const candidate of [folder, `${folder}-chats`]) {
    await mkdir(candidate, { recursive: true });
    if (!containsFolder(await realpath(candidate), temp)) return candidate;
  }
  return folder;
}

/**
 * Create a new standalone session without associating it with any workspace.
 */
export async function createStandaloneSession(ctx, options = {}) {
  const opts = options || {};
  const sessionId = opts.sessionId || `session-${crypto.randomUUID()}`;
  // A blank chat detached from a workspace keeps that workspace's folder.
  const cwd = opts.cwd || await standaloneFolder(ctx);

  // DSH 0.1.5 moved blank-session durability and agent ownership into the
  // Session Controller. Use the same transaction as the native New Session
  // action so an immediately restarted blank remains resumable.
  const controller = ctx.get?.('sessionController') ?? ctx.sessionController;
  if (typeof controller?.create === 'function') {
    const created = await controller.create({ sessionId, cwd,
      ...opts.agentPreset ? { agentPreset: opts.agentPreset } : {},
    });
    return { ok: true, sessionId: created.sessionId };
  }

  const session = await ctx.sessions.create(sessionId, {
    meta: {
      cwd,
      ...opts.agentPreset ? { agentPreset: opts.agentPreset } : {},
    },
  });

  // Empty sessions are lazy in current DSH. Make the blank session durable
  // before returning its id so restart/resume cannot lose it.
  if (typeof ctx.sessionPersistence?.ensureMaterialized === 'function') {
    await ctx.sessionPersistence.ensureMaterialized(session);
  }

  return {
    ok: true,
    sessionId: session?.id || sessionId,
  };
}

async function handleRoute(ctx, request, response) {
  const url = new URL(request.url || NO_WORKSPACE_PATH, 'http://no-workspace.local');
  const pathname = url.pathname.replace(/\/+$/, '');

  try {
    if (request.method === 'GET') {
      if (pathname === NO_WORKSPACE_PATH || pathname === `${NO_WORKSPACE_PATH}/status` || pathname === `${NO_WORKSPACE_PATH}/info`) {
        respondJson(response, 200, {
          ok: true,
          plugin: 'dsh-plugin-no-workspace',
          version: PLUGIN_VERSION,
          features: ['detach', 'create-standalone', 'workspace-free'],
        });
        return;
      }
      respondJson(response, 404, { error: `Not found: ${url.pathname}` });
      return;
    }

    if (request.method === 'POST') {
      const body = await requestJson(request);

      if (pathname === `${NO_WORKSPACE_PATH}/detach` || body.action === 'detach') {
        const result = await detachSessionFromWorkspaces(ctx, body.sessionId);
        respondJson(response, 200, result);
        return;
      }

      if (pathname === `${NO_WORKSPACE_PATH}/create` || body.action === 'create') {
        const result = await createStandaloneSession(ctx, body);
        respondJson(response, 200, result);
        return;
      }

      respondJson(response, 400, { error: `Unknown action or path: ${pathname}` });
      return;
    }

    response.writeHead(405);
    response.end();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const status = (error instanceof TypeError || error instanceof SyntaxError) ? 400 : 500;
    respondJson(response, status, { error: message });
  }
}

export function apply(ctx) {
  const webServer = ctx.get('webServer') || ctx.webServer;
  if (webServer && typeof webServer.register === 'function') {
    ctx.effect(() => webServer.register({
      kind: 'prefix',
      path: NO_WORKSPACE_PATH,
      handler: (request, response) => handleRoute(ctx, request, response),
    }), 'no-workspace: HTTP route');
  }
}
