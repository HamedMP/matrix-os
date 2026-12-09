// Run on Linux under a display (xvfb-run -a node <this file> also works).
// MATRIX_DESKTOP_HC_PREVIOUS_PATH and MATRIX_DESKTOP_HC_PATH name real bundled cores.
// Only the download and executable packaging are fixtures. The installer moves the
// staged launcher, quits Electron, and starts a second real Electron main process.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { join, resolve } = require('node:path');
const { userInfo } = require('node:os');
const { connect } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const desktop = createRequire(resolve(__dirname, '../../../desktop/package.json'));

async function waitFor(test) {
  const end = Date.now() + 20000;
  while (!test()) {
    if (Date.now() > end) throw new Error('Timed out waiting for the update fixture');
    await delay(50);
  }
}

async function run() {
  const older = process.env.MATRIX_DESKTOP_HC_PREVIOUS_PATH;
  const newer = process.env.MATRIX_DESKTOP_HC_PATH;
  if (!older || !newer) throw new Error('Both real herdr-core binaries are required');
  const root = fs.mkdtempSync('/tmp/mx-ota-');
  const coreEnv = { HOME: root, PATH: '/usr/bin:/bin', HC_SESSION: 'mx', XDG_STATE_HOME: join(root,'d/state'),
    XDG_CONFIG_HOME: join(root,'d/config'), XDG_RUNTIME_DIR: join(root,'r') };
  const electron = desktop('electron');
  try {
    execFileSync(electron, ['--no-sandbox', __filename, 'old'], { timeout: 45000, stdio: 'inherit',
      env: { ...process.env, HOME: root, MATRIX_TEST_OTA_DIR: root,
        MATRIX_TEST_OTA_ELECTRON: electron, MATRIX_TEST_OTA_ENTRY: __filename } });
    await waitFor(() => fs.existsSync(join(root, 'result')));
    const result = JSON.parse(fs.readFileSync(join(root, 'result'), 'utf8'));
    assert.equal(result.ok, true, result.error);
    console.log('The relaunched Electron process reattached the same terminal program after core handover.');
  } finally {
    if (fs.existsSync(join(root,'r'))) {
      try { execFileSync(newer, ['server','stop'], { env: coreEnv, timeout: 5000, stdio: 'ignore' }); }
      catch (error) { console.error('Test core stop returned', error.status); }
    }
    fs.rmSync(root, { force: true, recursive: true });
  }
}

async function client() {
  const { app } = require('electron');
  const root = process.env.MATRIX_TEST_OTA_DIR;
  assert.match(root || '', /^\/tmp\/mx-ota-[a-zA-Z0-9]+$/);
  const old = process.argv.at(-1) === 'old';
  app.setPath('userData', join(root, old ? 'old-app' : 'new-app'));
  await app.whenReady();
  require('tsx/cjs');
  const { createLocalTerminalHost } = desktop('./src/main/local-terminals/host.ts');
  const { startLocalTerminalCore } = desktop('./src/main/local-terminals/runtime.ts');
  const binary = old ? process.env.MATRIX_DESKTOP_HC_PREVIOUS_PATH : process.env.MATRIX_DESKTOP_HC_PATH;
  const version = execFileSync(binary, ['--version'], {encoding:'utf8'}).trim().split(' ').at(-1);
  const env = { HOME: root, USER: userInfo().username, PATH: '/usr/bin:/bin' };
  let output = '';
  const host = createLocalTerminalHost({ binaryPath: binary, expectedVersion: version,
    runtimeDir: join(root,'r'), dataDir: join(root,'d'), home: root, shell: '/bin/sh',
    uid: process.getuid(), env, startCore: startLocalTerminalCore, openSocket: path => connect(path),
  }, { output: (id, data) => { output += data; host.acknowledge(id, 1); }, closed() {} });
  app.on('will-quit', () => host.dispose());
  if (!old) {
    const before = JSON.parse(fs.readFileSync(join(root,'before'),'utf8'));
    assert.notEqual(process.pid, before.electron);
    assert.notEqual(version, before.version);
    assert.deepEqual((await host.list()).map(term => term.id), [before.terminal]);
    const attach = await host.attach(before.terminal, { cols: 90, rows: 25 });
    await waitFor(() => output.includes('BEFORE_21'));
    host.input(attach, 'echo REPLY_${MARK}_$$\r', false);
    await waitFor(() => output.includes('REPLY_live_' + before.shell));
    fs.writeFileSync(join(root,'result'), JSON.stringify({ok:true}));
    app.quit();
    return;
  }
  const terminal = await host.create({cols:90,rows:25});
  const attach = await host.attach(terminal,{cols:90,rows:25});
  host.input(attach, 'MARK=live; echo $$ > "$HOME/pid"; echo BEFORE_$((20+1))\r', false);
  await waitFor(() => output.includes('BEFORE_21') && fs.existsSync(join(root,'pid')));
  fs.writeFileSync(join(root,'before'), JSON.stringify({terminal, version, electron:process.pid,
    shell:fs.readFileSync(join(root,'pid'),'utf8').trim()}));
  process.env.APPIMAGE = join(root, 'matrix-1.0.0.AppImage');
  fs.writeFileSync(process.env.APPIMAGE, 'fixture');
  const staging = join(root, 'staging');
  fs.mkdirSync(staging);
  const next = join(staging, 'matrix-1.0.1.AppImage');
  fs.writeFileSync(next, '#!/bin/sh\nexec "$MATRIX_TEST_OTA_ELECTRON" --no-sandbox "$MATRIX_TEST_OTA_ENTRY" new\n',{mode:0o700});
  Object.defineProperty(app, 'isPackaged', {value:true});
  const { autoUpdater } = desktop('electron-updater');
  autoUpdater.downloadedUpdateHelper = { file: next, downloadedFileInfo: {isAdminRightsRequired:false} };
  autoUpdater.checkForUpdates = async () => {
    const updateInfo = {version:'1.0.1'};
    autoUpdater.emit('update-downloaded', updateInfo);
    return {updateInfo};
  };
  const { createUpdater } = desktop('./src/main/updates.ts');
  const updater = createUpdater({onAvailable() {}, onReady() {}});
  await updater.check();
  assert.equal(await updater.install(), true);
}

if (process.versions.electron) {
  client().catch(error => {
    console.error(error);
    const root = process.env.MATRIX_TEST_OTA_DIR;
    if (/^\/tmp\/mx-ota-[a-zA-Z0-9]+$/.test(root || '')) fs.writeFileSync(join(root,'result'), JSON.stringify({ok:false,error:String(error)}));
    require('electron').app.exit(1);
  });
} else {
  run().catch(error => { console.error(error); process.exitCode = 1; });
}
