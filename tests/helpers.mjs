import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

export const root = path.resolve(here, '..');

/** 按依赖顺序加载经典脚本（它们把 API 挂在 globalThis.PM 上） */
export function loadLibs(...names) {
  for (const name of names) {
    require(path.join(root, 'src', 'lib', name));
  }
  return globalThis.PM;
}

export function loadAllLibs() {
  return loadLibs('constants.js', 'text.js', 'patterns.js', 'translate.js', 'store.js');
}

/** 假的 chrome.storage.local（Promise 风格，行为对齐 MV3） */
export function fakeChrome() {
  const data = Object.create(null);
  const local = {
    async get(keys) {
      if (keys === null || keys === undefined) return Object.assign({}, data);
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const key of list) {
        if (key in data) out[key] = data[key];
      }
      return out;
    },
    async set(obj) {
      Object.assign(data, obj);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) delete data[key];
    },
    async getKeys() {
      return Object.keys(data);
    },
    async clear() {
      for (const key of Object.keys(data)) delete data[key];
    }
  };
  return { storage: { local }, _data: data };
}

/** 模拟一次「并发写」场景里的事件循环让位 */
export function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
