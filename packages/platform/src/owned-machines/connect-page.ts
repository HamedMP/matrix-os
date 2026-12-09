import { desktopFonts, desktopPalette } from '@matrix-os/brand/tokens';

function escapeAttr(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;').replaceAll("'", '&#39;');
}

/**
 * Approval page for connecting an owned computer. Clerk signs the person in;
 * the page then calls the lookup and approve APIs with an explicit bearer, so
 * no cookie-authenticated mutation exists. Machine-reported details are shown
 * as reported, never trusted.
 */
export function ownedConnectPage(input: { code: string; publishableKey: string | null; nonce: string; hostSetup?: boolean; hostRequestNodeId?: string; platformUrl?: string }): string {
  const code = input.code.replace(/[^BCDFGHJKLMNPQRSTVWXZ-]/gi, '').toUpperCase().slice(0, 9);
  const key = input.publishableKey ? escapeAttr(input.publishableKey) : '';
  const origin = input.platformUrl && URL.canParse(input.platformUrl) ? new URL(input.platformUrl).origin : '';
  const platformArgument = origin !== 'https://app.matrix-os.com' && /^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/.test(origin)
    ? ' --platform-url ' + origin : '';
  const hostNode = input.hostRequestNodeId && /^[a-f0-9-]{36}$/.test(input.hostRequestNodeId) ? input.hostRequestNodeId : null;
  const statusLine = '<p id="status" tabindex="-1" role="status" aria-live="polite">Loading...</p>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>Connect a computer -- Matrix OS</title>
  ${key ? `<script id="clerk-script" nonce="${input.nonce}" async crossorigin="anonymous" data-clerk-publishable-key="${key}"
    src="https://clerk.matrix-os.com/npm/@clerk/clerk-js@5/dist/clerk.browser.js"></script>` : ''}
  <style nonce="${input.nonce}">
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px;
      background: ${desktopPalette.paper}; color: ${desktopPalette.forest}; font-family: ${desktopFonts.display}; }
    main { width: 100%; max-width: 440px; }
    h1 { font-size: 24px; margin: 0 0 8px; }
    p { color: ${desktopPalette.textMuted}; line-height: 1.5; margin: 0 0 16px; }
    .card { border: 1px solid rgba(0,0,0,0.12); border-radius: 14px; padding: 16px; margin-bottom: 16px; background: ${desktopPalette.paper}; }
    dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin: 0; font-size: 14px; }
    dt { color: ${desktopPalette.textMuted}; }
    dd { margin: 0; overflow-wrap: anywhere; }
    label { display: block; font-size: 14px; margin-bottom: 6px; }
    input { width: 100%; font: inherit; padding: 10px 12px; border-radius: 10px; border: 1px solid rgba(0,0,0,0.2); margin-bottom: 12px; }
    button { width: 100%; font: inherit; font-weight: 600; padding: 12px; border: 0; border-radius: 10px;
      background: ${desktopPalette.forest}; color: ${desktopPalette.paper}; cursor: pointer; }
    button:disabled { opacity: 0.6; cursor: default; }
    #host-setup, #install, #hosts, #selection { display: grid; gap: 10px; }
    #host-setup p, #selection.card { margin: 0; }
    #host-setup button { background: ${desktopPalette.surfaceMuted}; color: ${desktopPalette.forest};
      border: 1px solid ${desktopPalette.textMuted}; }
    #host-setup #confirm-host, #workspace { background: ${desktopPalette.forest}; color: ${desktopPalette.paper}; }
    #workspace { display: block; padding: 12px; text-align: center; border-radius: 10px;
      text-decoration: none; font-weight: 600; }
    #install-command { padding: 12px; overflow-wrap: anywhere; background: ${desktopPalette.canvas};
      border-radius: 8px; line-height: 1.5; font-family: ${desktopFonts.mono}; }
    #status { margin-top: 12px; }
    #status:focus-visible { outline: 2px solid ${desktopPalette.gold}; outline-offset: 3px; border-radius: 4px; padding: 4px; }
    #hosts:empty, #host-setup #status:empty { display: none; }
    #hosts button { display: flex; align-items: center; gap: 12px; text-align: left; }
    #hosts button::before { content: ''; width: 18px; height: 12px; border: 2px solid currentColor;
      border-radius: 3px; box-shadow: 0 5px 0 -3px currentColor; }
    .note { font-size: 13px; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main>
    <h1>${hostNode ? 'Set up your computer' : input.hostSetup ? 'Use your own computer' : 'Connect a computer'}</h1>
    ${input.hostSetup ? `<section id="host-setup" hidden>
      <p id="host-intro">${hostNode ? 'Approve setup only if you started it on the named computer.' : 'Run Matrix for free on a computer you own. Your files, apps and agents live there. Keep it on to connect from other devices.'}</p>
      <div id="install"><p>On a supported Ubuntu or Debian computer, run the install command below and approve its connection code. Then come back to this tab.</p>
      <code id="install-command">curl -fsSL https://matrix-os.com/install-server.sh | sudo bash -s -- --connect${escapeAttr(platformArgument)}</code>
      <button id="copy-command" type="button">Copy install command</button></div>
      <div id="host-status"></div>
      <div id="hosts"></div>
      <section id="selection" class="card" hidden>
        <p id="selection-detail"></p>
        ${hostNode ? '<p class="note" id="pairing-detail"></p>' : ''}
        <button id="confirm-host" type="button">Use this computer</button>
        <button id="cancel-host" type="button">Back</button>
      </section>
      <a id="workspace" hidden>Open workspace</a>
      <button id="refresh-hosts" type="button">Check computers again</button>
    </section>` : ''}
    ${statusLine}
    <div id="signin"></div>
    <form id="code-form" hidden>
      <label for="code">Code shown on your computer</label>
      <input id="code" name="code" autocomplete="off" maxlength="9" value="${code}">
      <button type="submit">Continue</button>
    </form>
    <section id="confirm" hidden>
      <div class="card">
        <dl>
          <dt>Hostname</dt><dd id="hostname"></dd>
          <dt>System</dt><dd id="os"></dd>
          <dt>Version</dt><dd id="version"></dd>
        </dl>
      </div>
      <p class="note">These details were reported by the computer. Only continue if you started this
        connection yourself. Never enter a code someone else gave you.</p>
      <form id="approve-form">
        <label for="name">Name this computer</label>
        <input id="name" name="name" maxlength="64" required>
        <button id="approve" type="submit">Connect</button>
      </form>
    </section>
    <section id="done" hidden>
      <p>Connected. Your computer finishes setup on its own, usually within a minute.
        Then <a href="/connect?host=1">choose which computer will hold your workspace</a> or open <a href="/">Matrix</a>.</p>
    </section>
  </main>
  <script nonce="${input.nonce}">
    (function () {
      var currentCode = '';
      function el(id) { return document.getElementById(id); }
      function show(id, visible) { el(id).hidden = !visible; }
      function status(text) { el('status').textContent = text; }
      function request(path, body, method) {
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, 10000);
        return window.Clerk.session.getToken().then(function (token) {
          return fetch(path, { method: method || 'POST', credentials: 'omit', signal: controller.signal,
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
            body: JSON.stringify(body) });
        }).finally(function () { clearTimeout(timer); });
      }
      // A preview or self-run platform names itself, so a new code is requested from this platform.
      var enrollCommand = 'sudo matrix-connect enroll'
        + (window.location.origin === 'https://app.matrix-os.com' ? '' : ' --platform ' + window.location.origin);
      var messages = {
        not_found: 'This code has expired or is not valid. On the computer, run ' + enrollCommand + ' to get a new code, then enter it here.',
        machine_limit: 'You already have 3 computers connected. Remove one in Settings first.',
        daily_limit: 'Too many computers connected today. Try again tomorrow.',
        handle_unavailable: 'Matrix could not set up your account name. Contact support.',
        account_deletion_pending: 'Your account is scheduled for deletion, so new computers cannot be connected.',
        unavailable: 'Connecting computers is unavailable right now. Try again soon.'
      };
      function lookup(code) {
        currentCode = code;
        status('Checking the code...');
        request('/api/auth/owned-enrollments/lookup', { userCode: code }).then(function (res) {
          if (!res.ok) { status(messages.not_found); show('code-form', true); return null; }
          return res.json();
        }).then(function (data) {
          if (!data) return;
          el('hostname').textContent = data.report.hostname;
          el('os').textContent = data.report.os + ' (' + data.report.arch + ')';
          el('version').textContent = data.report.agentVersion;
          el('name').value = data.report.hostname.slice(0, 64);
          show('code-form', false);
          show('confirm', true);
          status('Connect this computer to your Matrix account?');
        }).catch(function () { status(messages.unavailable); show('code-form', true); });
      }
      var nodePath = ${hostNode ? JSON.stringify('/api/auth/compute-nodes/' + hostNode + '/host') : 'null'};
      var nodeRequest;
      async function reviewNode() {
        show('install', false); show('refresh-hosts', false); show('selection', false);
        try {
          var res = await request(nodePath, undefined, 'GET');
          if (!res.ok) throw new Error('Unavailable');
          nodeRequest = await res.json();
          if (nodeRequest.status === 'granted') { finishNode(true); return; }
          status('');
          el('selection-detail').textContent = 'Set up Matrix on ' + nodeRequest.name + '? You can choose where your workspace lives after setup finishes.';
          el('confirm-host').textContent = 'Allow setup';
          el('cancel-host').textContent = 'Decline setup';
          el('pairing-detail').textContent = 'Paired ' + new Date(nodeRequest.pairedAt).toLocaleString();
          show('selection', true); el('confirm-host').focus();
        } catch (error) { status('This setup request is unavailable. Start setup again on your computer.'); }
      }
      function finishNode(approved) {
        show('selection', false);
        el('host-intro').textContent = 'You can close this tab.';
        status(approved ? 'Setup approved for ' + nodeRequest.name + '. Return to that computer to finish setup.'
          : 'Setup declined for ' + nodeRequest.name + '.');
        el('status').focus();
      }
      async function answerNode(approve) {
        if (!nodeRequest || el('confirm-host').disabled) return;
        el('confirm-host').disabled = el('cancel-host').disabled = true;
        try {
          var body = { revision: nodeRequest.revision, hostEpoch: nodeRequest.hostEpoch };
          if (!approve) body.onlyIfPending = true;
          var res = await request(nodePath, body, approve ? 'POST' : 'DELETE');
          if (res.status === 404) { await reviewNode(); return; }
          if (!res.ok) throw new Error('Unavailable');
          finishNode(approve);
        } catch (error) { status('Could not save your choice. Try again.'); }
        finally { el('confirm-host').disabled = el('cancel-host').disabled = false; }
      }
      var selectedMachine;
      function showHost(host) {
        if (!host || typeof host.path !== 'string' || !new RegExp('^/vm/[a-z0-9-]+/~runtime/owned-[0-9a-f]{8}/$').test(host.path)) {
          throw new Error('Invalid host');
        }
        el('hosts').replaceChildren();
        show('install', false); show('selection', false);
        el('workspace').textContent = 'Open workspace';
        el('workspace').setAttribute('href', host.path);
        show('workspace', host.status === 'online');
        status(host.status === 'online' ? 'Your workspace is on ' + host.name + '.' : host.name + ' is offline. Wake it and check again.');
      }
      async function refreshHosts() {
        var refresh = el('refresh-hosts');
        refresh.disabled = true;
        selectedMachine = null; show('selection', false); show('install', true); show('refresh-hosts', true);
        el('hosts').replaceChildren(); show('workspace', false);
        try {
          var current = await request('/api/auth/workspace-host', undefined, 'GET');
          if (!current.ok) throw new Error('Unavailable');
          var host = (await current.json()).host;
          if (host) { showHost(host); return; }
          var inventory = await request('/api/auth/owned-computers', undefined, 'GET');
          if (!inventory.ok) throw new Error('Unavailable');
          var computers = (await inventory.json()).computers;
          status(computers.length ? 'Choose the connected computer that will hold your workspace.' : 'Connect your first computer, then check again.');
          computers.forEach(function (machine) {
            var button = document.createElement('button');
            button.type = 'button';
            button.disabled = machine.status !== 'online';
            button.textContent = button.disabled ? machine.name + ' (' + machine.status + ')' : machine.name;
            button.onclick = function () {
              selectedMachine = machine;
              show('install', false); show('refresh-hosts', false); status('');
              el('selection-detail').textContent = 'Your workspace will live on ' + machine.name + '. Keep this computer on to use it from another device. Moving your workspace later requires transferring its files and database.';
              el('hosts').replaceChildren(); show('selection', true); el('confirm-host').focus();
            };
            el('hosts').appendChild(button);
          });
        } catch (error) {
          status('Your computers could not be loaded. Check again.');
        } finally { refresh.disabled = false; }
      }
      async function confirmHost() {
        var machine = selectedMachine;
        if (!machine) return;
        selectedMachine = null;
        show('selection', false); el('refresh-hosts').disabled = true;
        try {
          var response = await request('/api/auth/workspace-host', { machineId: machine.machineId }, 'PUT');
          if (response.status === 409 && (await response.json()).code === 'workspace_on_cloud') {
            status('Your workspace lives on your Matrix cloud computer. Moving it to your own computer is not available yet.');
            el('workspace').textContent = 'Open Matrix'; el('workspace').setAttribute('href', '/');
            show('workspace', true); el('workspace').focus();
            return;
          }
          if (!response.ok) throw new Error('Unavailable');
          showHost((await response.json()).host);
          el(el('workspace').hidden ? 'status' : 'workspace').focus();
        } catch (error) {
          status('Check your computers again to see where your workspace lives.');
          el('status').focus();
        } finally { show('refresh-hosts', true); el('refresh-hosts').disabled = false; }
      }
      function start() {
        if (!window.Clerk.user) {
          status('Sign in to your Matrix account to connect this computer.');
          window.Clerk.mountSignIn(el('signin'), { forceRedirectUrl: window.location.href, fallbackRedirectUrl: window.location.href });
          return;
        }
        if (el('host-setup')) {
          show('host-setup', true); el('host-status').appendChild(el('status'));
          if (nodePath) {
            el('confirm-host').onclick = function () { void answerNode(true); };
            el('cancel-host').onclick = function () { void answerNode(false); };
            void reviewNode();
            return;
          }
          el('copy-command').onclick = async function () {
            try { await navigator.clipboard.writeText(el('install-command').textContent); status('Install command copied.'); }
            catch (error) { status('Select and copy the install command above.'); }
          };
          el('confirm-host').onclick = confirmHost;
          el('cancel-host').onclick = refreshHosts;
          el('refresh-hosts').onclick = refreshHosts;
          void refreshHosts();
          return;
        }
        if (el('code').value.length >= 8) lookup(el('code').value);
        else { status('Enter the code shown on your computer.'); show('code-form', true); }
      }
      el('code-form').addEventListener('submit', function (event) { event.preventDefault(); lookup(el('code').value); });
      el('approve-form').addEventListener('submit', function (event) {
        event.preventDefault();
        el('approve').disabled = true;
        status('Connecting...');
        request('/api/auth/owned-enrollments/approve', { userCode: currentCode, name: el('name').value }).then(function (res) {
          return res.json().catch(function () { return {}; }).then(function (data) {
            if (res.ok) { show('confirm', false); show('done', true); status('Done.'); return; }
            el('approve').disabled = false;
            status(messages[data && data.code] || messages.unavailable);
          });
        }).catch(function () { el('approve').disabled = false; status(messages.unavailable); });
      });
      function boot() {
        if (!window.Clerk) { status(messages.unavailable); return; }
        window.Clerk.load().then(start).catch(function () { status('Could not load sign-in. Refresh and try again.'); });
      }
      var script = el('clerk-script');
      if (window.Clerk) boot();
      else if (script) { script.addEventListener('load', boot); script.addEventListener('error', function () { status(messages.unavailable); }); }
      else status(messages.unavailable);
    })();
  </script>
</body>
</html>`;
}
