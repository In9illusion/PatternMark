/**
 * PatternMark · 与 service worker 通信（带完整失败兜底）
 *
 * 这里解决的是「保存经常失败」的第二大类原因：
 *   - 扩展被重新加载后，旧页面里的 content script 变成「孤儿」，
 *     chrome.runtime.sendMessage 会同步抛异常（Extension context invalidated）；
 *   - MV3 的 service worker 随时可能被回收，消息可能收到
 *     "Could not establish connection. Receiving end does not exist"；
 *   - 更糟的是：以上情况有时既不回调也不抛错（表现为永远没有响应）。
 *
 * 所以：统一超时 + lastError 捕获 + 同步异常捕获，并且失败时把数据
 * 直接写进 storage.local 的兜底队列（pm:pending:*），等 SW 下次醒来补写。
 */
(function (root) {
  'use strict';

  const PM = (root.PM = root.PM || {});

  function runtimeAlive() {
    try {
      return !!(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch (_err) {
      return false;
    }
  }

  /**
   * 发消息，永不抛错，永不挂死。
   * @returns {Promise<{ok:boolean, error?:string, [k:string]:any}>}
   */
  function send(message, timeoutMs) {
    const timeout = timeoutMs || 8000;
    return new Promise((resolve) => {
      if (!runtimeAlive()) {
        resolve({ ok: false, error: 'extension-context-invalidated' });
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: 'timeout' });
      }, timeout);

      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const err = chrome.runtime.lastError;
          if (err) {
            resolve({ ok: false, error: err.message || String(err) });
            return;
          }
          resolve(response || { ok: false, error: 'empty-response' });
        });
      } catch (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: String((err && err.message) || err) });
      }
    });
  }

  /**
   * 兜底写入：完全不经过 service worker，直接落到 storage.local。
   * 每条记录一个独立 key，避免并发读写互相覆盖。
   */
  async function pendingWrite(record) {
    try {
      if (!runtimeAlive()) return false;
      const key =
        PM.KEYS.PENDING_PREFIX + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
      await chrome.storage.local.set({
        [key]: Object.assign({ ts: Date.now() }, record)
      });
      // 顺手叫醒 SW 去补写（不等待结果，失败也无所谓）
      send({ type: 'PENDING_FLUSH' }, 3000);
      return true;
    } catch (_err) {
      return false;
    }
  }

  async function getSettings() {
    try {
      const data = await chrome.storage.local.get(PM.KEYS.SETTINGS);
      return PM.mergeSettings(data[PM.KEYS.SETTINGS]);
    } catch (_err) {
      return PM.mergeSettings({});
    }
  }

  PM.runtimeAlive = runtimeAlive;
  PM.send = send;
  PM.pendingWrite = pendingWrite;
  PM.getSettings = getSettings;
})(typeof globalThis !== 'undefined' ? globalThis : self);
