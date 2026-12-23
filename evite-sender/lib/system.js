'use strict';

/* The few things that differ between a Mac and a Windows PC. */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

function run(command, args) {
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

/** Finds Google Chrome (or another browser built on it) on this computer. */
function findBrowser() {
  const env = process.env;
  const candidates = [];
  if (env.EVITE_SENDER_BROWSER) candidates.push(env.EVITE_SENDER_BROWSER);
  if (process.platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    );
  } else if (process.platform === 'win32') {
    for (const base of [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA]) {
      if (base) candidates.push(path.join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'));
    }
    for (const base of [env['PROGRAMFILES(X86)'], env.PROGRAMFILES]) {
      if (base) candidates.push(path.join(base, 'Microsoft', 'Edge', 'Application', 'msedge.exe'));
    }
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium'
    );
  }
  return (
    candidates.find((p) => {
      try {
        return fs.statSync(p).isFile();
      } catch (e) {
        return false;
      }
    }) || ''
  );
}

/** Opens a web address in the usual browser. */
function openUrl(url) {
  if (process.platform === 'darwin') return run('open', [url]);
  if (process.platform === 'win32') return run('rundll32', ['url.dll,FileProtocolHandler', url]);
  return run('xdg-open', [url]);
}

/** Opens a file with its usual program, or a folder in Finder or File Explorer. */
function openPath(target) {
  if (!fs.existsSync(target)) return false;
  if (process.platform === 'darwin') return run('open', [target]);
  // On Windows, File Explorer opens a folder, and opens a file with its usual program (Excel for the log).
  if (process.platform === 'win32') return run('explorer', [target]);
  return run('xdg-open', [target]);
}

/** Keeps the computer from going to sleep while the sender is open. */
function keepAwake() {
  const pid = String(process.pid);
  if (process.platform === 'darwin') return run('caffeinate', ['-i', '-w', pid]);
  if (process.platform === 'win32') {
    const script =
      "$t = Add-Type -PassThru -Name Awake -Namespace EviteSender -MemberDefinition " +
      "'[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint flags);'; " +
      // 2147483649 is 0x80000001: keep the system awake until this little helper ends.
      '[void]$t::SetThreadExecutionState([uint32]2147483649); Wait-Process -Id ' +
      pid;
    return run('powershell', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script]);
  }
  return false;
}

module.exports = { findBrowser, openUrl, openPath, keepAwake };
