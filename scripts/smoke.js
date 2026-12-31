'use strict';
// Headless smoke: real Electron window + preload + renderer, demo flow click-through, screenshot.
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const core = require('../lib/core');

ipcMain.handle('app:info', () => ({ version: '0.1.0', platform: 'smoke', repoUrl: core.REPO_URL, keyEncrypted: true }));
ipcMain.handle('settings:get', () => ({ provider: {}, shortcut: 'CommandOrControl+Shift+P', hasKey: false }));
ipcMain.handle('settings:save', () => ({ ok: true, shortcutOk: true, hasKey: false, keyEncrypted: true }));
ipcMain.handle('model:call', () => { throw new Error('smoke: no model'); });
ipcMain.handle('context:fetchUrl', () => { throw new Error('smoke: no net'); });
ipcMain.handle('window:hide', () => {});
ipcMain.handle('clipboard:copy', () => true);
ipcMain.handle('selection:replace', () => ({ ok: false, error: 'smoke' }));
ipcMain.handle('shell:feedback', () => {});
ipcMain.handle('shell:openHttps', () => {});

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 400, height: 240, show: true, frame: false,
    webPreferences: { partition: 'smoke-' + Date.now(), preload: path.join(__dirname, '..', 'src', 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false } });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) errors.push(msg); });
  await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  await new Promise(r => setTimeout(r, 800));
  await win.webContents.executeJavaScript("document.getElementById('input').value='帮我写个脚本，每天早上抓 GitHub 涨星最快的项目整理成表格发给我'");
  await new Promise(r => setTimeout(r, 300));
  const shot = await win.capturePage();
  fs.mkdirSync(path.join(__dirname, '..', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '..', 'docs', 'screenshot.png'), shot.toPNG());
  const checks = await win.webContents.executeJavaScript(`(async () => {
    const out = {};
    out.title = document.querySelector('.title').textContent;
    out.badge = document.getElementById('modeBadge').textContent;
    const layoutIds = ['titlebar', 'promptBar', 'strength', 'levelBtn', 'wordLimitBtn', 'contextPanel', 'status'];
    out.layout = Object.fromEntries(layoutIds.map(id => {
      const r = document.getElementById(id).getBoundingClientRect();
      return [id, { left: r.left, top: r.top, right: r.right, bottom: r.bottom }];
    }));
    out.noOverflowX = document.documentElement.scrollWidth <= innerWidth;
    out.allInViewport = Object.values(out.layout).every(r =>
      r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5);
    out.contextPanelVisible = !document.getElementById('contextPanel').hidden;
    const dt = new DataTransfer();
    dt.items.add(new File(['项目背景第一段'], '项目背景.txt', { type: 'text/plain' }));
    dt.items.add(new File(['项目背景第二段'], '需求说明.md', { type: 'text/markdown' }));
    const zone = document.getElementById('promptBar');
    zone.dispatchEvent(new DragEvent('dragenter', { dataTransfer: dt, bubbles: true, cancelable: true }));
    out.noLayoutJump = document.getElementById('contextBody').hidden;
    out.dropActive = zone.classList.contains('is-drop-target') && document.body.classList.contains('dragging');
    zone.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    await new Promise(r => setTimeout(r, 300));
    out.dropCleared = !zone.classList.contains('is-drop-target') && !document.body.classList.contains('dragging');
    out.contextSummary = document.getElementById('contextSummary').textContent;
    out.attachCards = document.querySelectorAll('#composerAttachments .attachmentCard').length;
    out.attachNames = [...document.querySelectorAll('#composerAttachments .attachmentSource span')]
      .map(el => el.textContent);
    out.statusText = document.getElementById('status').textContent;
    out.allInViewportAfterDrop = [...document.querySelectorAll('#mainView > *')]
      .filter(el => getComputedStyle(el).display !== 'none')
      .every(el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
      });
    document.getElementById('status').className = 'status error';
    document.getElementById('status').textContent = '没成功：这是一个用来检查最小窗口布局的错误提示。';
    out.longStatusAllInViewport = [...document.querySelectorAll('#mainView > *')]
      .filter(el => getComputedStyle(el).display !== 'none')
      .every(el => {
        const r = el.getBoundingClientRect();
        return r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5;
      });
    out.contextPersisted = JSON.parse(localStorage.getItem('po-context')).projects[0].items.length === 2;
    document.getElementById('contextToggle').click();
    out.contextBodyVisible = !document.getElementById('contextBody').hidden;
    document.getElementById('contextToggle').click();
    document.getElementById('input').value = '帮我写个脚本每天抓数据';
    document.querySelector('[data-action=optimize]').click();
    await new Promise(r => setTimeout(r, 600));
    out.questionVisible = !document.getElementById('questionView').hidden;
    out.question = document.getElementById('qTitle').textContent;
    const opt = document.querySelector('#qOptions button'); if (opt) opt.click();
    document.getElementById('qSkip').click();
    await new Promise(r => setTimeout(r, 600));
    out.resultVisible = !document.getElementById('resultView').hidden;
    out.result = document.getElementById('resultText').value.slice(0, 80);
    return out;
  })()`);
  console.log(JSON.stringify({ checks, consoleErrors: errors }, null, 2));
  const ok = checks.noOverflowX && checks.allInViewport && checks.allInViewportAfterDrop && checks.longStatusAllInViewport &&
    checks.contextPanelVisible && checks.noLayoutJump && checks.dropActive &&
    checks.dropCleared && checks.contextBodyVisible && checks.contextPersisted &&
    checks.attachCards === 2 &&
    checks.attachNames.includes('项目背景.txt') && checks.attachNames.includes('需求说明.md') &&
    /2\/2/.test(checks.contextSummary) &&
    checks.questionVisible && checks.resultVisible && errors.length === 0;
  app.exit(ok ? 0 : 1);
});
