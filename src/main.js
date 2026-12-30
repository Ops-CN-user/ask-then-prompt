'use strict';
const { app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, clipboard, safeStorage, shell, nativeImage, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const dns = require('dns').promises;
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');
const core = require('../lib/core');

const VERSION = '0.2.1';
let win = null, tray = null, quitting = false;
let prevHwnd = null; // Windows foreground window before we showed

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) showInstant();
  });
}

const configPath = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch (_) { return {}; }
}
function saveConfig(c) { fs.mkdirSync(path.dirname(configPath()), { recursive: true }); fs.writeFileSync(configPath(), JSON.stringify(c, null, 2)); }
let config = {};

function createWindow() {
  win = new BrowserWindow({
    width: 460, height: 156, minWidth: 400, minHeight: 152,
    show: false, frame: false, transparent: true, hasShadow: true,
    alwaysOnTop: true, skipTaskbar: false, resizable: true,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('close', e => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
}

function ps(script) { // Windows PowerShell helper, no shell interpolation of user text
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: 8000, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout).trim()));
  });
}
const PS_FG = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);'`;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function snapshotClipboard() {
  return { text: clipboard.readText(), html: clipboard.readHTML(), rtf: clipboard.readRTF(), image: clipboard.readImage() };
}
function restoreClipboard(s) {
  try {
    if (s.image && !s.image.isEmpty()) clipboard.writeImage(s.image);
    else if (s.html) clipboard.write({ text: s.text, html: s.html, rtf: s.rtf || undefined });
    else clipboard.writeText(s.text || '');
  } catch (_) { /* best effort */ }
}

async function captureSelection() {
  // Returns selected text ('' if none/failed). Restores the user's clipboard.
  if (process.platform !== 'win32') return '';
  prevHwnd = await ps(`${PS_FG}; [W.U]::GetForegroundWindow().ToInt64()`);
  const saved = snapshotClipboard();
  const marker = '\u0001__po_marker_' + Date.now() + '__';
  clipboard.writeText(marker);
  await ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^c')`);
  let got = marker;
  for (let i = 0; i < 10; i++) {
    await sleep(40);
    got = clipboard.readText();
    if (got && got !== marker) break;
  }
  restoreClipboard(saved);
  return got && got !== marker ? got : '';
}

async function replaceSelection(text) {
  if (process.platform !== 'win32') return { ok: false, error: '替换原文目前只支持 Windows，已保留复制兜底' };
  const saved = snapshotClipboard();
  clipboard.writeText(text);
  win.hide();
  await sleep(150);
  if (prevHwnd && /^\d+$/.test(prevHwnd)) await ps(`${PS_FG}; [W.U]::SetForegroundWindow([IntPtr]${prevHwnd})`);
  await sleep(200);
  await ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')`);
  await sleep(250);
  restoreClipboard(saved);
  return { ok: true };
}

const PS_CARET = `
Add-Type -Namespace W -Name C -MemberDefinition @'
using System;
using System.Runtime.InteropServices;
[StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
[StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
[StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
  public int cbSize, flags;
  public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret;
  public RECT rcCaret;
}
public class CaretHelper {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint tid, ref GUITHREADINFO info);
  [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr h, ref POINT pt);
  public static string GetCaret() {
    IntPtr fg = GetForegroundWindow();
    if (fg == IntPtr.Zero) return "";
    uint pid; uint tid = GetWindowThreadProcessId(fg, out pid);
    GUITHREADINFO info = new GUITHREADINFO(); info.cbSize = Marshal.SizeOf(info);
    if (!GetGUIThreadInfo(tid, ref info) || info.hwndCaret == IntPtr.Zero) return "";
    POINT pt = new POINT(); pt.X = info.rcCaret.Right; pt.Y = info.rcCaret.Top;
    ClientToScreen(info.hwndCaret, ref pt);
    return pt.X + "," + pt.Y + "," + (info.rcCaret.Bottom - info.rcCaret.Top);
  }
}
'@;
[W.C]::GetCaret()`;

function clampAndMoveWindow(anchor) {
  const display = screen.getDisplayNearestPoint({ x: anchor.x, y: anchor.y });
  const wa = display.workArea;
  const [w, h] = win.getSize();
  let x = anchor.x + 22;
  let y = anchor.y - 24;
  if (x + w > wa.x + wa.width - 8) x = anchor.x - w - 22;
  if (x < wa.x + 8) x = wa.x + wa.width - w - 12;
  if (y + h > wa.y + wa.height - 8) y = wa.y + wa.height - h - 12;
  if (y < wa.y + 8) y = wa.y + 8;
  win.setPosition(Math.round(x), Math.round(y), false);
}

let hideTimer = null;
function hideSmooth() {
  if (!win || !win.isVisible()) return;
  if (hideTimer) clearTimeout(hideTimer);
  win.webContents.send('win:state', 'hide');
  hideTimer = setTimeout(() => {
    hideTimer = null;
    if (win) win.hide();
  }, 135);
}

function showInstant() {
  if (!win) return;
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
  if (win.isMinimized()) win.restore();
  win.webContents.send('win:state', 'show');
  win.show();
  win.focus();
}

function toggleFromClick() {
  if (!win) return;
  if (win.isVisible() && win.isFocused()) { hideSmooth(); return; }
  if (!win.isVisible()) clampAndMoveWindow(screen.getCursorScreenPoint());
  showInstant();
}

async function positionNearCaret() {
  if (!win || process.platform !== 'win32') return;
  const out = await ps(PS_CARET);
  const m = out && out.match(/^(-?\d+),(-?\d+),(\d+)$/);
  if (m) clampAndMoveWindow({ x: Number(m[1]), y: Number(m[2]), h: Number(m[3]) });
}

async function toggleWindow() {
  if (!win) return;
  if (win.isVisible()) { hideSmooth(); return; }
  clampAndMoveWindow(screen.getCursorScreenPoint());
  showInstant();
  positionNearCaret().catch(() => {});
  win.webContents.send('selection', '');
}

function registerShortcut(accel) {
  globalShortcut.unregisterAll();
  const normalized = String(accel || 'Ctrl+Alt+O').replace(/CommandOrControl/gi, 'Ctrl');
  try { return globalShortcut.register(normalized, toggleWindow); }
  catch (_) { return false; }
}

// --- model call (main process: avoids CORS, key never enters renderer DOM storage) ---
async function callModel(messages, temperature) {
  const { baseUrl, model } = config.provider || {};
  const isLocalProxy = core.isLocalGateway(baseUrl);
  const key = getKey() || (isLocalProxy ? 'magpie-local' : '');
  if (!baseUrl || !model || !key) throw new Error('尚未配置 API Key，请在设置里填写，或先用演示模式试流程');
  const { url, body } = core.buildChatRequest({ baseUrl, model, messages, temperature });
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 90000);
  try {
    let res;
    try {
      res = await fetch(url, { method: 'POST', signal: ctl.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
    } catch (e) {
      if (!isLocalProxy) throw e;
      throw new Error(e.name === 'AbortError'
        ? 'Magpie 网关 90 秒没返回，可换一个更快的模型或把优化强度调低'
        : `连不上本机 Magpie 网关（${baseUrl}），确认 Magpie 正在运行`);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`模型接口报错 ${res.status}：${(json.error && json.error.message) || res.statusText}`);
    return core.extractChatContent(json);
  } finally { clearTimeout(t); }
}
function getKey() {
  if (!config.keyEnc) return '';
  try {
    if (config.keyPlain) return Buffer.from(config.keyEnc, 'base64').toString('utf8');
    return safeStorage.decryptString(Buffer.from(config.keyEnc, 'base64'));
  } catch (_) { return ''; }
}

// --- URL context fetch with SSRF guard + pinned DNS lookup (mitigates DNS rebinding) ---
function requestPinned(urlObj, pinnedAddress, pinnedFamily, timeoutMs) {
  return new Promise((resolve, reject) => {
    const mod = urlObj.protocol === 'https:' ? https : http;
    const opts = {
      protocol: urlObj.protocol,
      hostname: urlObj.hostname,
      port: urlObj.port || (urlObj.protocol === 'https:' ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: 'GET',
      timeout: timeoutMs,
      headers: { 'User-Agent': 'PromptOptimizerDesktop/0.2', Host: urlObj.host },
      lookup: pinnedAddress ? (_h, _o, cb) => cb(null, pinnedAddress, pinnedFamily) : undefined,
      servername: urlObj.protocol === 'https:' ? urlObj.hostname : undefined,
    };
    const req = mod.request(opts, res => {
      const chunks = [];
      let total = 0;
      const limit = 2 * 1024 * 1024;
      res.on('data', chunk => {
        total += chunk.length;
        if (total > limit) { req.destroy(new Error('网页内容超过 2MB 上限')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode || 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('timeout', () => req.destroy(new Error('读取网页超时')));
    req.on('error', reject);
    req.end();
  });
}

async function fetchUrlText(raw) {
  let current = raw;
  for (let hop = 0; hop < 4; hop++) {
    const chk = core.checkUrlAllowed(current);
    if (!chk.ok) throw new Error(chk.error);
    const host = chk.url.hostname.replace(/^\[|\]$/g, '');
    let pinnedAddress = null, pinnedFamily = 4;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
      if (core.isPrivateIp(host)) throw new Error('不允许读取私网/环回地址');
      pinnedAddress = host;
      pinnedFamily = host.includes(':') ? 6 : 4;
    } else {
      const addrs = await dns.lookup(host, { all: true }).catch(() => { throw new Error('域名解析失败'); });
      if (!addrs.length || addrs.some(a => core.isPrivateIp(a.address))) throw new Error('该域名解析到私网/环回地址，已拒绝');
      pinnedAddress = addrs[0].address;
      pinnedFamily = addrs[0].family || 4;
    }
    const res = await requestPinned(chk.url, pinnedAddress, pinnedFamily, 15000);
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      try { current = new URL(res.headers.location, current).href; }
      catch (_) { throw new Error('网页重定向地址无效'); }
      continue;
    }
    if (res.status < 200 || res.status >= 300) throw new Error(`网页返回 ${res.status}`);
    const ct = String(res.headers['content-type'] || '').toLowerCase();
    if (ct && !/text\/|json|xml|javascript|html|xhtml/.test(ct)) throw new Error(`不支持的网页内容类型：${ct.split(';')[0]}`);
    const html = res.body.toString('utf8');
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
    if (!text) throw new Error('该网页没有可提取的正文');
    const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1] || host;
    return { title: title.trim().slice(0, 80), content: text.slice(0, 100000) };
  }
  throw new Error('重定向次数过多');
}

function setupIpc() {
  ipcMain.handle('app:info', () => ({ version: VERSION, platform: `${process.platform} ${process.arch}`, repoUrl: core.REPO_URL, keyEncrypted: safeStorage.isEncryptionAvailable() }));
  ipcMain.handle('settings:get', () => ({ provider: config.provider || {}, shortcut: String(config.shortcut || 'Ctrl+Alt+O').replace(/CommandOrControl/gi, 'Ctrl'), hasKey: !!getKey() }));
  ipcMain.handle('settings:save', (_e, s) => {
    config.provider = { baseUrl: String(s.baseUrl || ''), model: String(s.model || ''), providerId: String(s.providerId || 'custom') };
    if (s.key) {
      if (safeStorage.isEncryptionAvailable()) { config.keyEnc = safeStorage.encryptString(String(s.key)).toString('base64'); config.keyPlain = false; }
      else { config.keyEnc = Buffer.from(String(s.key)).toString('base64'); config.keyPlain = true; }
    }
    if (s.clearKey) { config.keyEnc = ''; }
    let shortcutOk = true;
    if (s.shortcut && s.shortcut !== config.shortcut) { shortcutOk = registerShortcut(s.shortcut); if (shortcutOk) config.shortcut = s.shortcut; else registerShortcut(config.shortcut); }
    saveConfig(config);
    return { ok: true, shortcutOk, hasKey: !!getKey(), keyEncrypted: safeStorage.isEncryptionAvailable() };
  });
  ipcMain.handle('model:call', async (_e, messages, temperature) => {
    if (!Array.isArray(messages) || messages.length > 4) throw new Error('请求不合法');
    return callModel(messages.map(m => ({ role: String(m.role), content: String(m.content).slice(0, 200000) })), Number.isFinite(temperature) ? temperature : undefined);
  });
  ipcMain.handle('context:fetchUrl', (_e, url) => fetchUrlText(String(url || '')));
  ipcMain.handle('models:list', async (_e, baseUrlArg) => {
    const raw = String(baseUrlArg || (config.provider && config.provider.baseUrl) || '').trim();
    if (!/^https?:\/\//i.test(raw)) throw new Error('Base URL 需以 http:// 或 https:// 开头');
    const baseUrl = raw.replace(/\/+$/, '');
    const local = core.isLocalGateway(baseUrl);
    if (!local && !/^https:/i.test(baseUrl)) throw new Error('非本机地址只允许 https');
    const key = getKey() || (local ? 'magpie-local' : '');
    if (!local && !key) throw new Error('先保存 API Key 再读取模型列表');
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
    try {
      let res;
      try { res = await fetch(baseUrl + '/models', { signal: ctl.signal, headers: { Authorization: `Bearer ${key}` } }); }
      catch (e) { throw new Error(local ? '连不上本机 Magpie 网关，确认 Magpie 正在运行' : '读取模型列表失败：' + (e.message || e)); }
      if (!res.ok) throw new Error(`读取模型列表失败 ${res.status}`);
      const ids = core.extractModelIds(await res.json().catch(() => null));
      if (!ids.length) throw new Error('接口没有返回可用模型');
      return ids;
    } finally { clearTimeout(t); }
  });
  ipcMain.handle('window:hide', () => hideSmooth());
  ipcMain.handle('app:quit', () => { quitting = true; app.quit(); });
  ipcMain.handle('shortcut:pause', () => { globalShortcut.unregisterAll(); return true; });
  ipcMain.handle('shortcut:resume', () => registerShortcut(config.shortcut));
  ipcMain.handle('clipboard:copy', (_e, text) => { clipboard.writeText(String(text || '')); return true; });
  ipcMain.handle('selection:replace', (_e, text) => replaceSelection(String(text || '')));
  ipcMain.handle('shell:feedback', (_e, category) => {
    const url = core.buildFeedbackUrl({ category: String(category || '反馈'), version: VERSION, platform: `${process.platform} ${process.arch}` });
    return shell.openExternal(url);
  });
  ipcMain.handle('shell:openHttps', (_e, url) => {
    const chk = core.checkUrlAllowed(String(url || ''));
    if (!chk.ok || chk.url.protocol !== 'https:') throw new Error('只允许打开 https 链接');
    return shell.openExternal(chk.url.href);
  });
}

app.whenReady().then(() => {
  config = loadConfig();
  createWindow(); setupIpc();
  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  tray = new Tray(nativeImage.createFromPath(iconPath));
  tray.setToolTip('Better Prompt');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '打开 / 隐藏', click: toggleFromClick },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', toggleFromClick);
  if (!registerShortcut(config.shortcut)) {
    const fallback = 'Ctrl+Alt+O';
    if (registerShortcut(fallback)) {
      config.shortcut = fallback;
      saveConfig(config);
    }
  }
  if (process.argv.includes('--show')) { win.show(); }
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', e => e.preventDefault());
