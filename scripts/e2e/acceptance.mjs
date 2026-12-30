// Real DSH browser acceptance; owns its host, browser and disposable home.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Driver } from './driver.mjs';
import { checkDriver } from './driver-regression.mjs';
import { isolationArgs, checkBrowserIsolation, checkProfileIsolation } from './browser-isolation.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const modules = path.resolve(process.env.DSH_QA_MODULES ?? path.join(root, 'node_modules'));
const cli = path.join(modules, '@deepseek-ai/dsh/lib/bin.js');
assert.ok(fs.existsSync(cli), 'Set DSH_QA_MODULES to an official DSH node_modules directory');
const version = JSON.parse(fs.readFileSync(path.join(modules, '@deepseek-ai/dsh/package.json'), 'utf8')).version;
const modernWorkspace = !/^0\.2\.[0-2]\b/.test(version);
const explicitDraftPolicies = !['0.2.0-rc.2', '0.2.1-rc.2'].includes(version);
const extendedLocaleChecks = !['0.2.0-rc.2', '0.2.1-rc.2', '0.2.1-rc.5'].includes(version);
const workspaceMarks = !/^0\.[23]\./.test(version);
const browserPath = process.env.DSH_QA_BROWSER ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
assert.ok(fs.existsSync(browserPath), 'Set DSH_QA_BROWSER to a Chromium or Edge executable');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-no-workspace-e2e-'));
const profile = path.join(home, 'profiles/web');
const output = path.resolve(process.env.DSH_QA_OUTPUT ?? path.join(root, 'scratch/e2e-current'));
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(path.join(profile, 'node_modules'), { recursive: true });
fs.symlinkSync(path.join(modules, '@deepseek-ai'), path.join(profile, 'node_modules/@deepseek-ai'), 'junction');
const installedPlugin = path.join(modules, 'dsh-plugin-no-workspace');
const plugin = fs.existsSync(installedPlugin) ? installedPlugin : root;
fs.symlinkSync(plugin, path.join(profile, 'node_modules/dsh-plugin-no-workspace'), 'junction');
const qaClient = path.join(profile, 'node_modules/no-workspace-qa-client');
fs.mkdirSync(qaClient);
fs.writeFileSync(path.join(qaClient, 'package.json'), JSON.stringify({ name: 'no-workspace-qa-client', version: '0.0.0', type: 'module',
  main: 'index.js', exports: { '.': './index.js', './client': './client.js' }, dsh: { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', inject: [
    '@deepseek-ai/dsh-client-ui-workspace', '@deepseek-ai/dsh-api-session-controller',
    '@deepseek-ai/dsh-api-workspace-controller', '@deepseek-ai/dsh-client-ui-conversation',
    '@deepseek-ai/dsh-client-ui-renderer', '@deepseek-ai/dsh-client-ui-agent-preset',
     '@deepseek-ai/dsh-client-locale',
     '@deepseek-ai/dsh-client-ui-settings',
  ] } } }));
fs.writeFileSync(path.join(qaClient, 'index.js'), 'export function apply() {}');
fs.writeFileSync(path.join(qaClient, 'cordis.patch.yml'), '- insert:\n    - id: qa-client\n      name: no-workspace-qa-client\n');
fs.copyFileSync(path.join(root, 'test/fixtures/browser-acceptance.client.js'), path.join(qaClient, 'client.js'));
fs.writeFileSync(path.join(profile, 'package.json'), JSON.stringify({ name: 'no-workspace-qa', private: true,
  dsh: { profile: { bundles: ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-plugin-no-workspace', 'no-workspace-qa-client'] } } }));
// Keep the fixture outside the plugin package so the client-module registry
// does not mistake its host-only entry for a second copy of the client bundle.
fs.copyFileSync(path.join(root, 'test/fixtures/browser-acceptance.mjs'), path.join(profile, 'fixture.mjs'));
let installationDirectory;
let patch = '- insert:\n    - id: no-workspace-qa\n      name: ./fixture.mjs\n';
if (process.platform === 'win32'
  && fs.existsSync(path.join(modules, '@deepseek-ai/dsh-api-workspace-controller/lib/types/installation-directory.d.ts'))) {
  const directory = path.join(home, 'fixture-installation');
  fs.mkdirSync(path.join(directory, 'fixture-installed-workspace'), { recursive: true });
  installationDirectory = fs.realpathSync.native(directory);
  patch += `- id: workspace-controller\n  config:\n    installationDirectory: ${JSON.stringify(installationDirectory)}\n`;
}
fs.writeFileSync(path.join(profile, 'cordis.patch.yml'), patch);
let hostLog = '', previousHostLog = '', browserLog = '', browser, driver, host;
const processes = [];
const origins = [];
const requests = [];
let debugPort;
let browserIsolation;
function startHost() {
  host = spawn(process.execPath, ['--expose-internals', cli, '--profile', 'web', '--no-open', '--port', '0'], {
    env: { ...process.env, DSH_HOME: home, DSH_TELEMETRY_DISABLED: '1',
      ...(installationDirectory ? { SSH_TTY: 'dsh-qa-browser' } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  processes.push({ kind: 'host', pid: host.pid });
  host.stdout.on('data', data => hostLog += data);
  host.stderr.on('data', data => hostLog += data);
}
startHost();
async function waitFor(get, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = get();
    if (value) return value;
    if (host.exitCode !== null) throw new Error(`Host stopped: ${hostLog}`);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out: ${label}`);
}
async function stop(child) {
  if (!child || child.exitCode !== null) return;
  const done = once(child, 'exit');
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/F', '/T'], { windowsHide: true, stdio: 'ignore' });
  else child.kill();
  await done;
}
async function restartHost() {
  await driver.send('Page.navigate', { url: 'about:blank' });
  await stop(host);
  previousHostLog += hostLog;
  hostLog = '';
  startHost();
  const url = await waitFor(() => hostLog.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/[^\s]*)/)?.[1], 'host restart', 180000);
  origins.push(new URL(url).origin);
  await driver.send('Page.navigate', { url });
  await driver.waitFor('!!window.__noWorkspaceQa', { timeoutMs: 60000, label: 'restarted client boot' });
  return url;
}
try {
  const url = await waitFor(() => hostLog.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/[^\s]*)/)?.[1], 'host startup', 180000);
  origins.push(new URL(url).origin);
  browser = spawn(browserPath, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--lang=en-US', ...isolationArgs,
    '--remote-debugging-port=0', `--user-data-dir=${path.join(home, 'browser')}`, '--window-size=1440,1000', 'about:blank'],
  { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  browser.stderr.on('data', data => browserLog += data);
  processes.push({ kind: 'browser', pid: browser.pid });
  const portFile = path.join(home, 'browser', 'DevToolsActivePort');
  const port = Number(await waitFor(() => {
    if (fs.existsSync(portFile)) {
      const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
      if (port > 0) return port;
    }
    return browserLog.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)?.[1];
  }, 'browser startup'));
  debugPort = port;
  driver = await Driver.attach({ debugPort: port, appOrigin: new URL(url).origin, shotDir: output });
  browserIsolation = await checkBrowserIsolation(driver, path.join(home, 'browser'));
  await checkDriver(driver);
  const pendingRequests = new Set();
  driver.onMessage(message => {
    const request = message.params?.request;
    if (message.method === 'Network.requestWillBeSent' && request.url.includes('/no-workspace/')) {
      requests.push({ path: new URL(request.url).pathname, body: request.postData ? JSON.parse(request.postData) : null });
      pendingRequests.add(message.params.requestId);
    }
    if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') pendingRequests.delete(message.params.requestId);
  });
  await driver.send('Network.enable');
  await driver.send('Page.navigate', { url });
  await driver.waitFor(`document.body.innerText.includes('Preview Notice')`, { timeoutMs: 60000, label: 'client boot' });
  await driver.clickText('button', 'Continue');
  await driver.waitFor(`!document.body.innerText.includes('Preview Notice')`, { label: 'welcome acknowledgement' });
  // 0.2.0 opens provider onboarding after the welcome step; 0.2.1 uses
  // a dismissible account dialog. Neither run needs provider credentials.
  const onboarding = await driver.waitFor(`
    [...document.querySelectorAll('button')].some(b => b.innerText.includes('Configure later')) ? 'dialog'
      : [...document.querySelectorAll('[role="dialog"]')].some(d => d.innerText.includes('Get started')
        && d.querySelector('button[aria-label="Close"]')) ? 'account' : false
  `, { timeoutMs: 60000, label: 'provider or account onboarding' });
  if (onboarding === 'dialog') await driver.clickText('button', 'Configure later');
  else await driver.click('[role="dialog"] button[aria-label="Close"]');
  await driver.waitFor(`!document.querySelector('[role="dialog"][aria-modal="true"]') && document.getElementById('root')?.inert === false`, {
    label: 'provider onboarding released keyboard ownership',
  });
  const status = await driver.eval(`fetch('/no-workspace/status').then(r=>r.json())`);
  assert.equal(status.plugin, 'dsh-plugin-no-workspace');
  assert.equal(status.ok, true);
  const openComplete = `window.__noWorkspaceQa?.opened(window.__noWorkspaceQa.current())`;
  const noWorkspace = `${openComplete} && [...document.querySelectorAll('button[data-dsh-nw-chip]')].some(b=>b.innerText.trim()==='No Workspace')`;
  // The chip is optimistic: the previous (already open) standalone session can
  // still own mainView while it displays the newly picked workspace. Wait for
  // membership too, or a second picker click can race the native view change.
  const inWorkspace = `${openComplete} && window.__noWorkspaceQa.workspaceOf(window.__noWorkspaceQa.current()) === 'No Workspace acceptance' && [...document.querySelectorAll('button[aria-haspopup="menu"]')].some(b=>b.innerText.trim()==='No Workspace acceptance')`;
  await driver.eval(`[...document.querySelectorAll('button[aria-label="New session"]')].find(b=>b.getBoundingClientRect().width>0).click()`);
  await driver.waitFor(noWorkspace, { label: 'standalone navigation' });
  assert.equal(requests.filter(r => r.path === '/no-workspace/create').length, 1);
  // The empty real workspace immediately precedes the standalone bucket: hiding
  // Ungrouped must leave a visible boundary, including after a live locale change.
  await driver.waitFor(`!!document.querySelector('[data-dsh-nw-ungrouped] [aria-selected]')`, { label: 'standalone sidebar row' });
  await driver.waitFor('!!window.__noWorkspaceQa', { label: 'QA client registration' });
  const sidebarChecks = [];
  const locales = extendedLocaleChecks ? ['en', 'zh', 'ja', 'es', 'fr', 'de', 'ru', 'pt', 'en'] : ['en', 'zh', 'en'];
  const chipChecks = [];
  async function checkStandaloneChip(locale, stage) {
    const title = locale === 'zh' ? '无工作区' : 'No Workspace';
    const chip = await driver.waitFor(`(() => {
      const button = document.querySelector('button[data-dsh-nw-chip]');
      if (!button || button.innerText.trim() !== ${JSON.stringify(title)} || button.getAttribute('aria-label') !== ${JSON.stringify(title)}) return false;
      return { text: button.innerText.trim(), aria: button.getAttribute('aria-label'), width: button.getBoundingClientRect().width,
        icon: getComputedStyle(button, '::before').maskImage };
    })()`, { label: `${locale} ${stage} semantic standalone chip` });
    assert.ok(chip.width > 0);
    assert.notEqual(chip.icon, 'none');
    chipChecks.push({ locale, stage, ...chip });
  }
  for (const locale of locales) {
    const title = locale === 'zh' ? '无工作区' : 'No Workspace';
    assert.equal(await driver.eval(`window.__noWorkspaceQa.setLocale(${JSON.stringify(locale)})`), locale, 'Native locale write settled');
    await driver.waitFor(`document.documentElement.lang === ${JSON.stringify(locale === 'zh' ? 'zh-CN' : locale)}`, { label: 'native locale switch' });
    await checkStandaloneChip(locale, 'live switch');
    const sidebar = await driver.waitFor(`(() => {
      const section = document.querySelector('[data-dsh-nw-ungrouped]');
      const header = getComputedStyle(section, '::before');
      const row = section.querySelector('[aria-selected]');
      const nativeHeader = section.querySelector('[data-row-key="workspace:"]');
      const workspace = document.querySelector('[data-row-key^="workspace:"]:not([data-row-key="workspace:"])');
      const workspaceLabel = document.querySelector('[class*="_sectionLabel"]');
      const typography = style => Object.fromEntries(['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color']
        .map(key => [key, style[key]]));
      const slot = row.querySelector(':scope > span:first-child');
      const rowTitle = slot.nextElementSibling;
      if (document.documentElement.lang !== ${JSON.stringify(locale === 'zh' ? 'zh-CN' : locale)} || section.getAttribute('data-dsh-nw-heading') !== ${JSON.stringify(title)}) return false;
      return { locale: document.documentElement.lang, content: header.content,
        label: section.getAttribute('data-dsh-nw-heading'), display: header.display,
        typography: typography(header), nativeTypography: typography(getComputedStyle(workspaceLabel)),
        headingLeft: section.getBoundingClientRect().left + parseFloat(header.paddingLeft),
        nativeHeadingLeft: workspaceLabel.getBoundingClientRect().left,
        slotWidth: slot.getBoundingClientRect().width, titleLeft: rowTitle.getBoundingClientRect().left,
        border: getComputedStyle(section).borderTopWidth,
        gap: row.getBoundingClientRect().top - section.getBoundingClientRect().top,
        sectionGap: section.getBoundingClientRect().top - section.previousElementSibling.getBoundingClientRect().bottom,
        nativeHeader: getComputedStyle(nativeHeader).display,
        workspaceVisible: workspace.getBoundingClientRect().height > 0,
        workspaceMarked: workspace.parentElement.hasAttribute('data-dsh-nw-ungrouped'),
        rowVisible: row.getBoundingClientRect().height > 0 };
    })()`, { label: 'localized sidebar snapshot' });
    sidebarChecks.push(sidebar);
    fs.writeFileSync(path.join(output, 'sidebar.json'), JSON.stringify(sidebarChecks, null, 2));
    await driver.shot(`sidebar-${locale}`);
    if (modernWorkspace && (locale === 'en' || locale === 'zh')) {
      await driver.click('button[data-dsh-nw-chip]');
      await driver.waitFor(`[...document.querySelectorAll('button[role="menuitem"]')].some(b => b.innerText.trim() === ${JSON.stringify(title)})`, { label: `${locale} standalone picker option` });
      await driver.pressKey('Escape');
      await driver.waitFor(`!document.querySelector('button[role="menuitem"]')`, { label: 'workspace picker closed' });
    }
    assert.ok(sidebar.content.includes(title) || (sidebar.content.includes('attr(') && sidebar.label === title),
      `Standalone section needs a localized visible heading: ${JSON.stringify(sidebar)}`);
    assert.equal(sidebar.display, 'block');
    assert.deepEqual(sidebar.typography, sidebar.nativeTypography, 'Standalone and Workspaces headings share native typography');
    assert.equal(sidebar.headingLeft, sidebar.nativeHeadingLeft, 'Standalone and Workspaces headings start at the same horizontal position');
    assert.equal(sidebar.border, '0px');
    assert.ok(sidebar.gap >= 36, 'Heading reserves space above standalone rows');
    assert.ok(sidebar.sectionGap >= 12, 'Standalone section remains distinct from the preceding workspace without a divider');
    assert.equal(sidebar.slotWidth, 16, 'Blank rows reserve the native status slot so their titles do not shift');
    assert.equal(sidebar.nativeHeader, 'none');
    assert.equal(sidebar.workspaceVisible, true);
    assert.equal(sidebar.workspaceMarked, false);
    assert.equal(sidebar.rowVisible, true);
  }
  const workspaceRow = '[data-row-key^="workspace:"]:not([data-row-key="workspace:"])';
  const expanded = await driver.eval(`document.querySelector(${JSON.stringify(workspaceRow)}).getAttribute('aria-expanded')`);
  await driver.click(workspaceRow);
  await driver.waitFor(`document.querySelector(${JSON.stringify(workspaceRow)}).getAttribute('aria-expanded') !== ${JSON.stringify(expanded)}`, { label: 'native workspace toggle' });
  assert.ok(await driver.eval(`document.querySelector('[data-dsh-nw-ungrouped] [aria-selected]').getBoundingClientRect().height > 0`),
    'Standalone row remains visible when the adjacent workspace toggles');
  await driver.click(workspaceRow);
  await driver.eval(`document.querySelector('button[aria-label="New session in No Workspace acceptance"]').click()`);
  await driver.waitFor(inWorkspace, { label: 'explicit workspace navigation' });
  const workspaceTitleLeft = await driver.waitFor(`(() => {
    const row = document.querySelector('[role="treeitem"][aria-selected="true"]');
    if (!row || row.closest('[data-dsh-nw-ungrouped]')) return false;
    return row.querySelector(':scope > span:nth-child(2)').getBoundingClientRect().left;
  })()`, { label: 'native workspace conversation title' });
  for (const sidebar of sidebarChecks) {
    assert.equal(sidebar.titleLeft, workspaceTitleLeft, 'Standalone New chat aligns with native workspace conversation titles');
  }
  assert.equal(requests.filter(r => r.path === '/no-workspace/create').length, 1, 'Explicit workspace calls remain native');
  // The shipped Windows Web binding is Ctrl+Alt+N. Exercise DSH's dispatcher.
  for (const type of ['keyDown', 'keyUp']) await driver.send('Input.dispatchKeyEvent', {
    type, key: 'n', code: 'KeyN', windowsVirtualKeyCode: 78, modifiers: 3,
  });
  await driver.waitFor(noWorkspace, { label: 'native Web shortcut' });
  assert.equal(requests.filter(r => r.path === '/no-workspace/create').length, 2, 'Ordinary New Session creates a fresh default-preset blank');
  await driver.typeInto('[data-composer-input]', 'LOCAL NO WORKSPACE QA DRAFT');
  await driver.waitFor(`document.querySelector('[data-composer-input]').innerText.includes('LOCAL NO WORKSPACE QA DRAFT')`, { label: 'editable standalone composer' });
  // Hold only the native navigation boundary, keeping the actual picker and
  // its optimistic chip live. This deterministically exercises the rc.2 race
  // that let an already-open standalone satisfy the old workspace wait.
  const beforePickId = await driver.eval('window.__noWorkspaceQa.current()');
  const attachment = `!!document.querySelector('[data-composer-seat] button[aria-label*="qa-transfer.txt"]')`;
  if (modernWorkspace) {
    await driver.eval(`(() => {
      const data = new DataTransfer();
      data.items.add(new File(['attachment transfer'], 'qa-transfer.txt', {type: 'text/plain'}));
      document.body.dispatchEvent(new ClipboardEvent('paste', {clipboardData: data, bubbles: true, cancelable: true}));
    })()`);
    await driver.waitFor(attachment, { label: 'standalone attachment' });
  }
  await driver.eval('window.__noWorkspaceQa.holdWorkspaceNavigation()');
  await driver.click('button[data-dsh-nw-chip]');
  if (modernWorkspace) {
    const search = 'input[aria-label="Search workspaces"]';
    await driver.waitFor(`!!document.querySelector(${JSON.stringify(search)})`, { label: 'picker search field' });
    await driver.typeInto(search, 'fixture-workspace');
    await driver.waitFor(`![...document.querySelectorAll('button[role="menuitem"]')].some(b => b.innerText.trim() === 'No Workspace')`, { label: 'picker filters by directory path' });
    await driver.shot('picker-path-search');
  }
  await driver.clickText('button[role="menuitem"]', 'No Workspace acceptance', { exact: true });
  await driver.waitFor(`[...document.querySelectorAll('button[aria-haspopup="menu"]')].some(b=>b.innerText.trim()==='No Workspace acceptance')`, { label: 'optimistic workspace chip' });
  assert.equal(await driver.eval('window.__noWorkspaceQa.current()'), beforePickId);
  assert.equal(await driver.eval(openComplete), true, 'Previous standalone is already open');
  assert.equal(await driver.eval(inWorkspace), false, 'Optimistic chip must not complete workspace navigation');
  await driver.eval('window.__noWorkspaceQa.resumeWorkspaceNavigation()');
  await driver.waitFor(inWorkspace, { label: 'workspace picker selection' });
  await driver.waitFor(`document.querySelector('[data-composer-input]').innerText.includes('LOCAL NO WORKSPACE QA DRAFT')`, { label: 'native draft transfer' });
  if (modernWorkspace) await driver.waitFor(attachment, { label: 'workspace adopted the attachment with the text' });
  const beforeDetach = await driver.eval(`fetch('/qa/no-workspace').then(r=>r.json())`);
  const multiFolder = beforeDetach.workspaceDirectories !== undefined;
  if (workspaceMarks || multiFolder) {
    assert.deepEqual(beforeDetach.workspaceDirectories, ['fixture-workspace', 'fixture-workspace-extra']
      .map(folder => fs.realpathSync.native(path.join(home, folder))), 'The real workspace has both folders in order');
  }
  const selectedForDetach = await driver.eval('window.__noWorkspaceQa.current()');
  assert.ok(beforeDetach.sessionIds.includes(selectedForDetach), 'Waited for actual workspace membership before reopening the picker');
  await driver.clickText('button[aria-haspopup="menu"]', 'No Workspace acceptance');
  await driver.clickText('button[role="menuitem"]', 'No Workspace', { exact: true });
  await driver.waitFor(noWorkspace, { label: 'workspace detachment' });
  const detachedId = await waitFor(() => requests.find(r => r.path === '/no-workspace/detach' && r.body.sessionId)?.body.sessionId, 'detach request');
  assert.equal(detachedId, selectedForDetach, 'Detach targets the conversation shown after workspace navigation');
  assert.ok(beforeDetach.sessionIds.includes(detachedId), 'The detached conversation belonged to the selected workspace');
  await driver.waitFor(`fetch('/qa/no-workspace').then(r=>r.json()).then(value => !value.sessionIds.includes(${JSON.stringify(detachedId)}))`, {
    label: 'host workspace detachment committed',
  });
  const membership = await driver.eval(`fetch('/qa/no-workspace').then(r=>r.json())`);
  assert.deepEqual(membership.sessionIds, beforeDetach.sessionIds.filter(id => id !== detachedId),
    'Only the selected conversation leaves its workspace');
  assert.equal(await driver.eval(`document.querySelector('[data-composer-input]').innerText.includes('LOCAL NO WORKSPACE QA DRAFT')`), true);
  // Restart the actual host against the same isolated profile. A durable blank
  // and detached membership must survive independently of the browser's stores.
  const durableBefore = await driver.eval(`fetch('/qa/no-workspace?sessionId=' + ${JSON.stringify(detachedId)}).then(r=>r.json())`);
  assert.ok(durableBefore.stored, 'Detached blank is materialized before restart');
  assert.deepEqual(durableBefore.memberships, []);
  const standaloneId = await driver.eval(`fetch('/no-workspace/create', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'}).then(r=>r.json()).then(s=>s.sessionId)`);
  assert.ok(standaloneId);
  const standaloneBefore = await driver.eval(`fetch('/qa/no-workspace?sessionId=' + ${JSON.stringify(standaloneId)}).then(r=>r.json())`);
  assert.ok(standaloneBefore.stored, 'Fresh standalone is immediately durable');
  // Issue #7: a chat without a workspace runs in the plugin's folder in the
  // DSH home, not the account home that holds the temp folder.
  const standaloneFolder = path.join(home, 'data', 'no-workspace');
  assert.ok([standaloneFolder, fs.realpathSync.native(standaloneFolder)].includes(standaloneBefore.stored.header.cwd),
    `Standalone cwd is the plugin folder: ${standaloneBefore.stored.header.cwd}`);
  const populated = [];
  if (modernWorkspace) {
    const fresh = await driver.eval(`fetch('/no-workspace/create', { method: 'POST', body: '{}' }).then(r => r.json())`);
    for (const [query, state] of [[`sessionId=${fresh.sessionId}`, 'done'], ['failed', 'error']]) {
      const seeded = await driver.eval(`fetch('/qa/no-workspace?${query}', { method: 'POST' }).then(r => r.json())`);
      const { id, cwd } = seeded.stored.header;
      if (state === 'error') {
        assert.deepEqual(seeded.memberships, [seeded.workspaceId]);
        const detached = await driver.eval(`fetch('/no-workspace/detach', { method: 'POST', body: JSON.stringify({sessionId: ${JSON.stringify(id)}}) }).then(r => r.json())`);
        assert.equal(detached.detachedCount, 1);
        assert.equal(detached.fromWorkspaces[0].id, seeded.workspaceId);
        // DSH stores workspace paths through fs.realpath. Windows runners can
        // report os.tmpdir() as an 8.3 short path (C:\Users\RUNNER~1\...).
        assert.equal(cwd, fs.realpathSync.native(path.join(home, 'fixture-workspace')));
        assert.equal(detached.fromWorkspaces[0].path, cwd, 'Detach reports the folder of the workspace');
      } else {
        assert.deepEqual(seeded.memberships, []);
        assert.ok([standaloneFolder, fs.realpathSync.native(standaloneFolder)].includes(cwd));
      }
      populated.push({ id, cwd, fromWorkspace: state === 'error' });
      const dot = `[data-dsh-nw-ungrouped] [data-row-key="session:${id}"] [data-state="${state}"]`;
      await driver.waitFor(`document.querySelector(${JSON.stringify(dot)})?.getBoundingClientRect().width > 0`, { label: `native ${state} indicator on standalone row` });
    }
    const layout = await driver.waitFor(`(() => {
      const section = document.querySelector('[data-dsh-nw-ungrouped]');
      if (section.closest('[role="tree"]').getAnimations({ subtree: true }).length) return false;
      const rows = [...section.querySelectorAll('[data-row-key^="session:"]')].map(row => row.getBoundingClientRect());
      return { headingSpace: rows[0].top - section.getBoundingClientRect().top, gaps: rows.slice(1).map((row, i) => row.top - rows[i].bottom) };
    })()`, { label: 'settled standalone rows' });
    assert.ok(layout.headingSpace >= 36 && layout.gaps.every(gap => gap >= 0 && gap <= 4), `Standalone rows stack under their heading: ${JSON.stringify(layout)}`);
    await driver.shot('standalone-status');
    const embeddedId = await driver.eval(`fetch('/no-workspace/create', { method: 'POST', body: '{}' }).then(r => r.json()).then(r => r.sessionId)`);
    const requestsBeforeEmbedded = requests.length;
    await driver.eval(`window.__noWorkspaceQa.openInSidebar(${JSON.stringify(embeddedId)})`);
    const embedded = `[data-sidebar-chat] [data-conversation-session="${embeddedId}"]`;
    const embeddedState = await driver.waitFor(`(() => {
      const chip = document.querySelector('${embedded} button[aria-haspopup="menu"]');
      const input = document.querySelector('${embedded} [data-composer-input]');
      return chip && input && { chip: chip.innerText.trim(), marked: chip.hasAttribute('data-dsh-nw-chip'), locked: input.getAttribute('aria-haspopup') === 'menu' };
    })()`, { label: 'embedded sidebar conversation' });
    assert.deepEqual(embeddedState, { chip: 'Choose workspace', marked: false, locked: true }, 'An embedded conversation keeps the native chip and composer');
    await driver.click(`${embedded} button[aria-haspopup="menu"]`);
    await driver.waitFor(`document.querySelectorAll('button[role="menuitem"]').length > 0`, { label: 'embedded picker' });
    assert.equal(await driver.eval(`[...document.querySelectorAll('button[role="menuitem"]')].some(b => b.innerText.trim() === 'No Workspace')`), false,
      'An embedded picker offers no standalone option');
    await driver.shot('embedded-sidebar-picker');
    await driver.pressKey('Escape');
    await driver.waitFor(noWorkspace, { label: 'main conversation stays standalone' });
    await driver.eval('window.__noWorkspaceQa.closeSidebar()');
    await driver.waitFor(`!document.querySelector('[data-sidebar-chat]')`, { label: 'sidebar chat closed' });
    assert.equal(requests.length, requestsBeforeEmbedded, 'An embedded conversation sends no plugin requests');
  }
  await restartHost();
  // Client registration precedes native selection restoration. Let the Host's
  // restored view finish opening before the test selects a different session.
  await driver.waitFor(openComplete, { timeoutMs: 60000, label: 'restarted native selection' });
  for (const { id, cwd, fromWorkspace } of populated) {
    const restored = await driver.eval(`fetch('/qa/no-workspace?sessionId=${id}').then(r => r.json())`);
    assert.deepEqual(restored.memberships, []);
    assert.equal(restored.stored.header.id, id);
    assert.equal(restored.stored.header.cwd, cwd);
    const history = `Persisted message for ${id}`;
    const search = multiFolder && fromWorkspace;
    if (search) {
      await driver.click('button[aria-label="Search sessions"]');
      await driver.typeInto('input[placeholder="Search sessions"]', history);
      const results = '[role="tree"][aria-label="Search results"] [role="treeitem"]';
      await driver.waitFor(`Array.from(document.querySelectorAll(${JSON.stringify(results)})).some(row => row.innerText.includes(${JSON.stringify(history)}))`, { label: 'detached session in native content search' });
      await driver.shot('multi-folder-detach-search');
      await driver.clickText(results, history);
    } else {
      await driver.eval(`window.__noWorkspaceQa.open(${JSON.stringify(id)})`);
    }
    await driver.waitFor(`window.__noWorkspaceQa.current() === '${id}' && document.body.innerText.includes(${JSON.stringify(history)})`, { label: 'reopened standalone history' });
    if (search) {
      const row = `[data-dsh-nw-ungrouped] [data-row-key="session:${id}"]`;
      await driver.waitFor(`${openComplete} && document.querySelector(${JSON.stringify(row)})?.getAttribute('aria-selected') === 'true'`, { label: 'searched session selected under No Workspace' });
      await driver.shot('multi-folder-detached');
    }
  }
  for (const [id, before] of [[detachedId, durableBefore], [standaloneId, standaloneBefore]]) {
    const after = await driver.eval(`fetch('/qa/no-workspace?sessionId=' + ${JSON.stringify(id)}).then(r=>r.json())`);
    assert.ok(after.stored, 'Session remains on disk after host restart');
    // Loading normalizes optional header defaults (for example delegationDepth).
    for (const key of ['id', 'createdAt', 'cwd', 'agentPreset', 'isSeeded']) {
      assert.equal(after.stored.header[key], before.stored.header[key], `Persisted ${key}`);
    }
    assert.deepEqual(after.memberships, []);
    await driver.waitFor(`window.__noWorkspaceQa.listed(${JSON.stringify(id)})`, { timeoutMs: 60000, label: 'restarted session feed' });
    await driver.eval(`window.__noWorkspaceQa.open(${JSON.stringify(id)})`);
    await driver.waitFor(`window.__noWorkspaceQa.current() === ${JSON.stringify(id)} && !!document.querySelector('[data-composer-input]')`, { label: 'reopen durable standalone' });
    await driver.waitFor(noWorkspace, { label: 'reopened standalone composer' });
    await driver.waitFor(`window.__noWorkspaceQa.opened(${JSON.stringify(id)})`, { label: 'cold session open completed' });
  }
  await driver.eval(`window.__noWorkspaceQa.open(${JSON.stringify(detachedId)})`);
  await driver.waitFor(`window.__noWorkspaceQa.current() === ${JSON.stringify(detachedId)}`, { label: 'restore detached blank for Creator' });
  await driver.waitFor(`window.__noWorkspaceQa.opened(${JSON.stringify(detachedId)})`, { label: 'restored blank open completed' });
  // Older 0.2.1 reopens its account prompt on a new host origin.
  const accountClose = '[role="dialog"] button[aria-label="Close"]';
  if (await driver.eval(`!!document.querySelector(${JSON.stringify(accountClose)})`)) {
    await driver.click(accountClose);
  }
  if (extendedLocaleChecks) {
    const fixture = await driver.eval(`fetch('/qa/no-workspace').then(r=>r.json())`);
    for (const title of ['No Workspace', 'Choose workspace', '研究資料']) {
      await driver.eval(`fetch('/qa/no-workspace?title=' + encodeURIComponent(${JSON.stringify(title)}), {method: 'PATCH'}).then(r=>r.json())`);
      await driver.waitFor(`window.__noWorkspaceQa.workspaceTitle(${JSON.stringify(fixture.workspaceId)}) === ${JSON.stringify(title)}`, { label: 'native workspace rename projection' });
      await driver.eval(`window.__noWorkspaceQa.start(undefined, ${JSON.stringify(fixture.workspaceId)})`);
      await driver.waitFor(`window.__noWorkspaceQa.workspaceOf(window.__noWorkspaceQa.current()) === ${JSON.stringify(title)} && window.__noWorkspaceQa.opened(window.__noWorkspaceQa.current())`, { label: 'named real workspace selected' });
      if (workspaceMarks && title === 'Choose workspace') {
        // On reload the chip is standalone until the workspace list arrives.
        // It then gains a mark and a title equal to the native placeholder,
        // which React has no reason to write again.
        await driver.eval(`sessionStorage.setItem('no-workspace-qa-mark', '1')`);
        await driver.send('Page.reload');
        const chip = await driver.waitFor(`(() => {
          const button = document.querySelector('[data-composer-seat] button[aria-haspopup="menu"]');
          const spans = [...button.querySelectorAll(':scope > span')].map(span => span.textContent);
          return ${openComplete} && !button.hasAttribute('data-dsh-nw-chip') && spans.length === 2 && spans;
        })()`, { timeoutMs: 60000, label: 'marked workspace chip after reload' });
        assert.deepEqual(chip, ['QA mark', title], 'A mark leaves the native workspace title in place');
        assert.equal(await driver.eval(`document.querySelector('[data-composer-seat] button[aria-haspopup="menu"]').getAttribute('aria-label')`), 'Choose workspace');
        const prompt = '[role="dialog"] button[aria-label="Close"]';
        if (await driver.waitFor(`!!document.querySelector(${JSON.stringify(prompt)})`, { timeoutMs: 5000 }).catch(() => false)) await driver.click(prompt);
        await driver.waitFor('!document.querySelector(\'[role="dialog"]\')', { label: 'workspace chip visible after onboarding closes' });
        await driver.shot('chip-workspace-mark');
        await driver.eval('window.__noWorkspaceQa.removeWorkspaceMark()');
      }
      const realChip = `[...document.querySelectorAll('[data-composer-seat] button[aria-haspopup="menu"]')].find(b=>b.innerText.trim()===${JSON.stringify(title)})`;
      await driver.waitFor(`!!(${realChip}) && !(${realChip}).hasAttribute('data-dsh-nw-chip')`, { label: 'real title must not identify a standalone chip' });
      assert.equal(await driver.eval(`(${realChip}).getAttribute('aria-label')`), 'Choose workspace');
      await driver.clickText('[data-composer-seat] button[aria-haspopup="menu"]', title, { exact: true });
      // The synthetic entry is first, including when a real workspace shares
      // its title and the native picker adds path suffixes to disambiguate it.
      await driver.click('button[role="menuitem"]');
      await driver.waitFor(`window.__noWorkspaceQa.workspaceOf(window.__noWorkspaceQa.current()) === undefined`, { label: 'named workspace detached' });
      // Membership can publish before the detach response reopens the session.
      // Finish that navigation before starting the next workspace operation.
      await waitFor(() => pendingRequests.size === 0, 'named detach response completed');
      await driver.waitFor(openComplete, { label: 'named detached session open completed' });
      await checkStandaloneChip('en', `detach from ${title}`);
      if (title === 'No Workspace') {
        for (const locale of locales) {
          await driver.eval(`window.__noWorkspaceQa.setLocale(${JSON.stringify(locale)})`);
          await checkStandaloneChip(locale, 'detached session live switch');
        }
      }
    }
    await driver.eval(`fetch('/qa/no-workspace?title=No%20Workspace%20acceptance', {method: 'PATCH'}).then(r=>r.json())`);
    await driver.waitFor(`window.__noWorkspaceQa.workspaceTitle(${JSON.stringify(fixture.workspaceId)}) === 'No Workspace acceptance'`, { label: 'restore fixture workspace title' });
    await driver.eval(`window.__noWorkspaceQa.open(${JSON.stringify(detachedId)})`);
    await driver.waitFor(`window.__noWorkspaceQa.current() === ${JSON.stringify(detachedId)} && window.__noWorkspaceQa.opened(${JSON.stringify(detachedId)})`, { label: 'restore original detached blank' });
  }
  const optionChecks = [];
  const pluginDraftPreset = version === '0.2.0-rc.2' ? undefined : await driver.waitFor('window.__noWorkspaceQa.pluginDraftPreset()', { label: 'native plugin draft action' });
  const agentMode = pluginDraftPreset === 'ptc';
  const defaultPreset = agentMode ? 'ptc' : 'standard';
  const pluginPrompt = 'Help me create a DSH plugin.';
  const draftSource = agentMode ? await driver.eval(`window.__noWorkspaceQa.start({agentPreset: 'standard'})`) : detachedId;
  async function startPluginDraft(screenshot) {
    if (!agentMode) return driver.eval('window.__noWorkspaceQa.startPluginDraft()');
    await driver.click('button[aria-label="Plugins"]');
    await driver.click('button[aria-label="Choose how to add a plugin"]');
    if (screenshot) await driver.shot(screenshot);
    await driver.clickText('[role="menuitem"]', 'Let the agent create a plugin');
  }
  if (multiFolder) optionChecks.push('multi-folder detach reports the main directory and reopens history through sidebar search');
  if (workspaceMarks) {
    const keptSelection = [];
    const targetId = populated[0].id;
    const targetRow = `[data-row-key="session:${targetId}"]`;
    const selected = `window.__noWorkspaceQa.current() === ${JSON.stringify(targetId)} && ${openComplete}`;
    for (const preset of [false, true]) {
      const kind = preset ? 'plugin-draft' : 'new-session';
      await driver.eval(`window.__noWorkspaceQa.open(${JSON.stringify(draftSource)})`);
      await driver.waitFor(`window.__noWorkspaceQa.current() === ${JSON.stringify(draftSource)} && ${openComplete}`, { label: 'source blank for pending creation' });
      if (await driver.eval(`!!document.querySelector(${JSON.stringify(accountClose)})`)) await driver.click(accountClose);
      const before = requests.length;
      await driver.eval('window.__noWorkspaceQa.holdCreatedSession()');
      if (preset) await startPluginDraft();
      else await driver.click('button[aria-label="New session"]');
      await waitFor(() => requests.length > before && pendingRequests.size === 0, `${kind} creation request completed`);
      const createdId = await driver.waitFor('window.__noWorkspaceQa.hiddenSessionIds()[0]', { label: `${kind} row held before publication` });
      assert.deepEqual(requests.slice(before), [{ path: '/no-workspace/create', body: preset ? { agentPreset: pluginDraftPreset } : {} }]);
      assert.equal(await driver.eval(`window.__noWorkspaceQa.listed(${JSON.stringify(createdId)})`), false);
      if (await driver.eval(`!!document.querySelector(${JSON.stringify(accountClose)})`)) await driver.click(accountClose);
      await driver.click(targetRow);
      await driver.waitFor(selected, { label: `${kind} user selected a conversation while publication was held` });
      await driver.shot(`${kind}-sidebar-selected`);
      assert.equal(await driver.eval('window.__noWorkspaceQa.releaseCreatedSession()'), createdId);
      await driver.waitFor(`window.__noWorkspaceQa.listed(${JSON.stringify(createdId)})`, { label: `${kind} row published` });
      keptSelection.push(await driver.eval(selected));
      await driver.shot(`${kind}-after-publication`);
      const created = await driver.eval(`fetch('/qa/no-workspace?sessionId=${createdId}').then(r => r.json())`);
      assert.equal(created.stored.header.id, createdId, 'The host-created session remains durable');
      assert.deepEqual(created.memberships, []);
    }
    assert.deepEqual(keptSelection, [true, true], 'New Session and the plugin draft action keep the later sidebar selection');

    const workspaceId = await driver.eval(`fetch('/qa/no-workspace').then(r => r.json()).then(fixture => fixture.workspaceId)`);
    await driver.eval(`window.__noWorkspaceQa.start(undefined, ${JSON.stringify(workspaceId)})`);
    await driver.waitFor(inWorkspace, { label: 'workspace selected before testing detach ordering' });
    if (await driver.waitFor(`!!document.querySelector(${JSON.stringify(accountClose)})`, { timeoutMs: 2500 }).catch(() => false)) await driver.click(accountClose);
    const detachSource = await driver.eval('window.__noWorkspaceQa.current()');
    await driver.typeInto('[data-composer-input]', 'DRAFT FROM THE DETACHED SESSION');
    await driver.eval('window.__noWorkspaceQa.holdNavigationResponses()');
    await driver.clickText('[data-composer-seat] button[aria-haspopup="menu"]', 'No Workspace acceptance', { exact: true });
    await driver.clickText('button[role="menuitem"]', 'No Workspace', { exact: true });
    const detach = await driver.waitFor('window.__noWorkspaceQa.heldResponse("/no-workspace/detach")', { label: 'committed detach response held' });
    assert.equal(detach.detached, true);
    const detached = await driver.eval(`fetch('/qa/no-workspace?sessionId=${detachSource}').then(r => r.json())`);
    assert.deepEqual(detached.memberships, []);
    await driver.click('button[aria-label="New session"]');
    const newer = await driver.waitFor('window.__noWorkspaceQa.heldResponse("/no-workspace/create")', { label: 'committed New Session response held' });
    assert.ok(newer.sessionId && newer.sessionId !== detachSource);
    await driver.eval(`(async () => {
      window.__noWorkspaceQa.releaseNavigationResponse('/no-workspace/detach');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      window.__noWorkspaceQa.releaseNavigationResponse('/no-workspace/create');
      window.__noWorkspaceQa.restoreNavigationResponses();
    })()`);
    await driver.waitFor(`window.__noWorkspaceQa.current() === ${JSON.stringify(newer.sessionId)} && ${noWorkspace}
      && document.querySelector('[data-composer-input]')?.innerText.trim() === ''`, { label: 'New Session wins after both replies' });
    if (await driver.waitFor(`!!document.querySelector(${JSON.stringify(accountClose)})`, { timeoutMs: 2500 }).catch(() => false)) await driver.click(accountClose);
    await driver.shot('detach-then-new-session');
    await driver.eval(`window.__noWorkspaceQa.open(${JSON.stringify(detachSource)})`);
    await driver.waitFor(`window.__noWorkspaceQa.current() === ${JSON.stringify(detachSource)} && ${noWorkspace}
      && document.querySelector('[data-composer-input]')?.innerText.includes('DRAFT FROM THE DETACHED SESSION')`,
    { label: 'opening the detached session by ID keeps its native draft' });
    optionChecks.push('a late detach reply cannot override the newer New Session and keeps the native draft on the detached ID');
    await driver.eval(`window.__noWorkspaceQa.open(${JSON.stringify(draftSource)})`);
    await driver.waitFor(`window.__noWorkspaceQa.current() === ${JSON.stringify(draftSource)} && ${openComplete}`, { label: 'restore draft source after pending creation checks' });
    optionChecks.push('a later sidebar selection survives delayed publication for New Session and the plugin draft action');
  }
  if (pluginDraftPreset) {
    const input = '[data-composer-input]';
    const text = `document.querySelector('${input}')?.innerText.trim()`;
    const originalBlank = draftSource;
    await driver.waitFor(`window.__noWorkspaceQa.blanks().find(b => b.id === ${JSON.stringify(originalBlank)})?.preset === 'standard'`, { label: 'different-preset blank projection' });
    const blanksBeforeDraft = await driver.eval('window.__noWorkspaceQa.blanks()');
    const creates = () => requests.filter(r => r.path === '/no-workspace/create');
    const createCount = creates().length;
    const oldRecoveryFile = path.join(home, 'data/no-workspace-recovery/profile-web.json');
    if (agentMode) {
      fs.mkdirSync(path.dirname(oldRecoveryFile), { recursive: true });
      fs.writeFileSync(oldRecoveryFile, '{ broken json');
    }
    if (agentMode) await driver.eval('window.__noWorkspaceQa.holdCreatedSession()');
    await startPluginDraft('add-plugin-menu');
    await waitFor(() => creates().length === createCount + 1 && pendingRequests.size === 0, 'native plugin draft response');
    let delayedId;
    if (agentMode) {
      delayedId = await driver.waitFor('window.__noWorkspaceQa.hiddenSessionIds()[0]', { label: 'Add Plugin session held before publication' });
      await driver.sleep(16000);
      assert.equal(await driver.eval(`window.__noWorkspaceQa.listed(${JSON.stringify(delayedId)})`), false);
      await driver.shot('add-plugin-awaiting-publication');
      assert.equal(await driver.eval('window.__noWorkspaceQa.releaseCreatedSession()'), delayedId);
    }
    const draftId = await driver.waitFor(`${noWorkspace} && window.__noWorkspaceQa.current() !== ${JSON.stringify(originalBlank)} && window.__noWorkspaceQa.current()`, { label: 'new standalone plugin draft' });
    if (agentMode) assert.equal(draftId, delayedId);
    await driver.waitFor(`fetch('/qa/no-workspace?sessionId=${draftId}').then(r=>r.json()).then(s=>s.agentPreset === ${JSON.stringify(pluginDraftPreset)})`, { label: 'host applies the requested plugin draft preset' });
    assert.deepEqual(creates().at(-1).body, { agentPreset: pluginDraftPreset });
    const afterDraft = await driver.eval('window.__noWorkspaceQa.blanks()');
    assert.deepEqual(afterDraft.map(b => b.id).sort(), [...blanksBeforeDraft.map(b => b.id), draftId].sort());
    for (const other of blanksBeforeDraft) {
      const expected = version === '0.2.1-rc.2' && other.id === originalBlank ? pluginDraftPreset : other.preset;
      assert.equal((await driver.eval(`fetch('/qa/no-workspace?sessionId=${other.id}').then(r=>r.json())`)).agentPreset, expected,
        'The native plugin draft preserves the preset on other blanks');
    }
    const existingDraft = 'EXISTING AGENT DRAFT';
    if (agentMode) {
      await driver.waitFor(`${text} === ${JSON.stringify(pluginPrompt)}`, { label: 'native Add Plugin inserts its prompt once despite a malformed old recovery file' });
      assert.equal(fs.readFileSync(oldRecoveryFile, 'utf8'), '{ broken json');
      await driver.shot('add-plugin-with-old-recovery-file');
      optionChecks.push('native Add Plugin opens with its prompt after publication is delayed beyond 15 seconds',
        'native Add Plugin works with a malformed file from the excluded Saved sessions prototype');
      await driver.eval(`window.__noWorkspaceQa.start({prompt: ${JSON.stringify(existingDraft)}, whenDraftExists: 'replace'})`);
      await driver.waitFor(`${text} === ${JSON.stringify(existingDraft)}`, { label: 'matching blank has a draft before append' });
    }
    const beforeReuse = creates().length;
    await startPluginDraft();
    await waitFor(() => creates().length === beforeReuse + 1 && pendingRequests.size === 0, 'matching-preset plugin draft response');
    assert.equal(creates().at(-1).body.sessionId, draftId);
    assert.equal(creates().at(-1).body.agentPreset, pluginDraftPreset);
    await driver.waitFor(`${noWorkspace} && window.__noWorkspaceQa.current() === ${JSON.stringify(draftId)}`, { label: 'matching plugin draft reopened' });
    if (agentMode) {
      await driver.waitFor(`${text}?.replace(/\\s+/g, ' ') === ${JSON.stringify(`${existingDraft} ${pluginPrompt}`)}`, { label: 'native Add Plugin appends its prompt once to existing text' });
      await driver.shot('add-plugin-appended');
    }
    await driver.click('button[aria-label="New session"]');
    const plainId = await driver.waitFor(`${noWorkspace} && window.__noWorkspaceQa.current() !== ${JSON.stringify(draftId)} && window.__noWorkspaceQa.current()`, { label: 'fresh standalone New Session after plugin draft' });
    const plain = await driver.eval(`fetch('/qa/no-workspace?sessionId=${plainId}').then(r=>r.json())`);
    assert.equal(plain.agentPreset, defaultPreset);
    assert.deepEqual(plain.memberships, []);
    assert.deepEqual(creates().at(-1).body, {});
    await driver.waitFor(`${text} === ''`, { label: 'plain New Session has an empty draft' });
    optionChecks.push(agentMode ? 'native Add Plugin preserves a Legacy blank and appends its prompt once to an Agent Mode draft'
      : 'native Creator action and matching-blank reuse', 'plain New Session creates a fresh standalone with the host default preset');
    if (installationDirectory) {
      const folder = path.join(installationDirectory, 'fixture-installed-workspace');
      const dialog = '[role="dialog"]';
      const workspaceCount = await driver.eval('window.__noWorkspaceQa.workspaceCount()');
      async function chooseInstalledFolder() {
        await driver.click('button[data-dsh-nw-chip]');
        await driver.clickText('button[role="menuitem"]', 'Add workspace…', { exact: true });
        await driver.click(`${dialog} button[aria-label="Edit path"]`);
        const field = `${dialog} input[aria-label="Edit path"]`;
        await driver.eval(`document.querySelector(${JSON.stringify(field)}).select()`);
        await driver.typeInto(field, folder);
        await driver.pressKey('Enter');
        await driver.clickText(`${dialog} button`, 'Open', { exact: true });
        await driver.waitFor(`document.querySelector('${dialog}')?.innerText.includes('Consider another location for this workspace')`, { label: 'native installation-directory confirmation' });
        assert.equal(await driver.eval('window.__noWorkspaceQa.workspaceCount()'), workspaceCount);
      }
      await chooseInstalledFolder();
      await driver.shot('installation-directory-confirmation');
      await driver.click(`${dialog} button[aria-label="Close"]`);
      await driver.waitFor(noWorkspace, { label: 'declined installation folder leaves standalone open' });
      assert.equal(await driver.eval('window.__noWorkspaceQa.current()'), plainId);
      await chooseInstalledFolder();
      await driver.clickText(`${dialog} button`, 'Add anyway', { exact: true });
      await driver.waitFor(`${openComplete} && window.__noWorkspaceQa.workspaceOf(window.__noWorkspaceQa.current()) === 'fixture-installed-workspace'`, { label: 'accepted folder opens as a real workspace' });
      assert.equal(await driver.eval('window.__noWorkspaceQa.workspaceCount()'), workspaceCount + 1);
      await driver.shot('installation-directory-accepted');
      optionChecks.push('native Windows installation-directory confirmation can be declined or accepted from the wrapped picker');
    }
    for (const withWorkspace of [true, false]) {
      if (!withWorkspace) {
        await driver.eval(`fetch('/qa/no-workspace', {method: 'DELETE'}).then(r=>r.json())`);
        await driver.waitFor('window.__noWorkspaceQa.workspaceCount() === 0', { label: 'no registered workspaces' });
      } else {
        await driver.eval(`document.querySelector('button[aria-label="New session in No Workspace acceptance"]').click()`);
        await driver.waitFor(inWorkspace, { label: 'active workspace before preset helper' });
      }
      const id = await driver.eval(`window.__noWorkspaceQa.start({agentPreset: ${JSON.stringify(pluginDraftPreset)}, clearPreviousDraft: false})`);
      assert.ok(id);
      await driver.waitFor(noWorkspace, { label: 'preset helper stays standalone' });
      const state = await driver.eval(`fetch('/qa/no-workspace?sessionId=' + ${JSON.stringify(id)}).then(r=>r.json())`);
      assert.deepEqual(state.memberships, []);
      assert.equal(state.agentPreset, pluginDraftPreset, 'Host applies the requested preset');
      const prompt = `STANDALONE OPTIONS ${withWorkspace}`;
      const draftId = await driver.eval(`window.__noWorkspaceQa.start({prompt: ${JSON.stringify(prompt)}, clearPreviousDraft: true})`);
      await driver.waitFor(`document.querySelector('[data-composer-input]')?.innerText.includes(${JSON.stringify(prompt)})`, { label: 'standalone prompt initialized' });
      assert.deepEqual(await driver.eval(`fetch('/qa/no-workspace?sessionId=' + ${JSON.stringify(draftId)}).then(r=>r.json()).then(s=>s.memberships)`), []);
      await driver.eval(`window.__noWorkspaceQa.start({prompt: 'MUST NOT REPLACE', clearPreviousDraft: false})`);
      assert.equal(await driver.eval(`document.querySelector('[data-composer-input]').innerText.includes(${JSON.stringify(prompt)})`), true);
      await driver.eval(`window.__noWorkspaceQa.start({clearPreviousDraft: true})`);
      await driver.waitFor(`document.querySelector('[data-composer-input]')?.innerText.trim() === ''`, { label: 'explicit draft clear' });
      const combined = await driver.eval(`window.__noWorkspaceQa.start({agentPreset: ${JSON.stringify(pluginDraftPreset)}, prompt: 'COMBINED PRESET AND DRAFT', clearPreviousDraft: true})`);
      await driver.waitFor(`document.querySelector('[data-composer-input]')?.innerText.includes('COMBINED PRESET AND DRAFT')`, { label: 'fresh preset draft initialized before navigation' });
      const combinedState = await driver.eval(`fetch('/qa/no-workspace?sessionId=' + ${JSON.stringify(combined)}).then(r=>r.json())`);
      assert.deepEqual(combinedState.memberships, []);
      assert.equal(combinedState.agentPreset, pluginDraftPreset);
      if (explicitDraftPolicies) {
        await driver.eval(`window.__noWorkspaceQa.start({prompt: 'APPENDED DRAFT', whenDraftExists: 'append'})`);
        await driver.waitFor(`document.querySelector('[data-composer-input]')?.innerText.includes('APPENDED DRAFT')`, { label: 'native append draft policy' });
        assert.ok(await driver.eval(`document.querySelector('[data-composer-input]').innerText.includes('COMBINED PRESET AND DRAFT')`));
        await driver.eval(`window.__noWorkspaceQa.start({prompt: 'MUST NOT REPLACE', clearPreviousDraft: true, whenDraftExists: 'keep'})`);
        assert.ok(await driver.eval(`document.querySelector('[data-composer-input]').innerText.includes('APPENDED DRAFT')`));
        await driver.eval(`window.__noWorkspaceQa.start({prompt: 'REPLACEMENT DRAFT', whenDraftExists: 'replace'})`);
        await driver.waitFor(`document.querySelector('[data-composer-input]')?.innerText.trim() === 'REPLACEMENT DRAFT'`, { label: 'native replace draft policy' });
        await driver.eval(`window.__noWorkspaceQa.start({whenDraftExists: 'replace'})`);
        await driver.waitFor(`document.querySelector('[data-composer-input]')?.innerText.trim() === ''`, { label: 'native replace without prompt' });
        optionChecks.push(`explicit keep/append/replace draft policies with workspace=${withWorkspace}`);
      }
      optionChecks.push(`preset and draft standalone with workspace=${withWorkspace}`);
    }
  }
  if (extendedLocaleChecks) {
    for (const locale of locales.slice(0, -1)) {
      await driver.eval(`window.__noWorkspaceQa.setLocale(${JSON.stringify(locale)})`);
      await checkStandaloneChip(locale, 'live switch before new session');
      const freshId = await driver.eval('window.__noWorkspaceQa.start()');
      await driver.waitFor(`window.__noWorkspaceQa.opened(${JSON.stringify(freshId)})`, { label: 'localized fresh standalone open' });
      await checkStandaloneChip(locale, 'new session');
      const text = `LOCAL CHIP QA ${locale}`;
      await driver.typeInto('[data-composer-input]', text);
      await driver.send('Page.reload');
      await driver.waitFor(`!!window.__noWorkspaceQa && window.__noWorkspaceQa.current() === ${JSON.stringify(freshId)} && window.__noWorkspaceQa.opened(${JSON.stringify(freshId)})`, { timeoutMs: 60000, label: 'localized standalone reload' });
      const closePrompt = '[role="dialog"] button[aria-label]';
      if (await driver.eval(`!!document.querySelector(${JSON.stringify(closePrompt)})`)) await driver.click(closePrompt);
      await checkStandaloneChip(locale, 'reload');
      await driver.waitFor(`document.querySelector('[data-composer-input]')?.innerText.includes(${JSON.stringify(text)})`, { label: 'draft survives same-origin reload' });
      if (locale === 'ja') await driver.shot('chip-ja-reloaded');
    }
    optionChecks.push('semantic chip in all eight host locales after switch, detach, new session and reload', 'real workspace titles do not trigger standalone styling');
    if (workspaceMarks) optionChecks.push('workspace chip keeps its title beside another plugin mark');
  }
  if (modernWorkspace) {
    assert.equal(await driver.eval('window.__noWorkspaceQa.checkPluginReload()'), true, 'Reload restores native slots and removes plugin styles before reapplying');
    await driver.shot('reload-before-render');
    await driver.typeInto('[data-composer-input]', ' ');
    await checkStandaloneChip(locales.at(-2), 'reload after native render');
    optionChecks.push('picker path search', 'text and attachment adoption', 'native unread and failure indicators', 'embedded sidebar conversation keeps the native picker and composer', 'populated session history and cwd across restart', 'client unload and reload');
  }
  fs.writeFileSync(path.join(output, 'chip-checks.json'), JSON.stringify(chipChecks, null, 2));
  assert.deepEqual(driver.appErrors(), []);
  assert.equal(await driver.eval("fetch('/no-workspace/saved-sessions', { method: 'POST', body: '{}' }).then(r => r.status)"), 400);
  assert.equal(await driver.eval("!!document.querySelector('[data-dsh-nw-saved]')"), false);
  browserIsolation = await checkBrowserIsolation(driver, path.join(home, 'browser'), origins);
  const screenshot = await driver.shot('acceptance');
  driver.close();
  driver = undefined;
  await stop(browser);
  const profileIsolation = checkProfileIsolation(path.join(home, 'browser'));
  fs.writeFileSync(path.join(output, 'browser-isolation.json'), JSON.stringify({ ...browserIsolation, ...profileIsolation }, null, 2));
  const report = { ok: true, dsh: version, plugin, processes, requests, screenshot, sidebarChecks, checks: ['client boot', 'standalone creation', 'localized native sidebar typography and conversation alignment', 'explicit workspace creation', 'Web shortcut', 'fresh default-preset blank', 'optimistic workspace chip does not complete navigation', 'draft transfer', 'detachment', 'fresh and detached blank durability across host restart and reopen', ...optionChecks, 'no browser errors'] };
  fs.writeFileSync(path.join(output, 'result.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} catch (error) {
  if (driver) {
    await driver.shot('failure').catch(() => {});
    const failure = { error: error.stack, requests, text: await driver.eval('document.body.innerText').catch(() => ''), logs: driver.logs };
    fs.writeFileSync(path.join(output, 'failure.json'), JSON.stringify(failure, null, 2));
    console.error(JSON.stringify(failure));
  }
  throw error;
} finally {
  driver?.close();
  await stop(browser);
  await stop(host);
  fs.writeFileSync(path.join(output, 'host.log'), (previousHostLog + hostLog).replace(/\?token=[^\s]+/g, '?token=[test token omitted]'));
  fs.writeFileSync(path.join(output, 'processes.json'), JSON.stringify(processes, null, 2));
  fs.writeFileSync(path.join(output, 'ownership.json'), JSON.stringify({ home, profile, browserProfile: path.join(home, 'browser'), origins, debugPort, processes }, null, 2));
  assert.equal(path.dirname(home), path.resolve(os.tmpdir()));
  assert.ok(path.basename(home).startsWith('dsh-no-workspace-e2e-'));
  await fs.promises.rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
