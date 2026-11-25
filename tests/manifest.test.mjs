import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';

const manifestPath = path.join(root, 'manifest.json');
const raw = fs.readFileSync(manifestPath, 'utf8');
const manifest = JSON.parse(raw);

function exists(rel) {
  return fs.existsSync(path.join(root, rel));
}

test('manifest: 合法 JSON + MV3', () => {
  assert.doesNotThrow(() => JSON.parse(raw));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(/^\d+\.\d+\.\d+$/.test(manifest.version), manifest.version);
  assert.ok(manifest.name.length > 0);
  assert.ok(manifest.description.length > 0);
});

test('manifest: 引用的文件都存在', () => {
  const refs = [];
  Object.values(manifest.icons || {}).forEach((p) => refs.push(p));
  Object.values((manifest.action && manifest.action.default_icon) || {}).forEach((p) => refs.push(p));
  if (manifest.action && manifest.action.default_popup) refs.push(manifest.action.default_popup);
  if (manifest.background && manifest.background.service_worker) refs.push(manifest.background.service_worker);
  for (const cs of manifest.content_scripts || []) {
    (cs.js || []).forEach((p) => refs.push(p));
    (cs.css || []).forEach((p) => refs.push(p));
  }
  (manifest.web_accessible_resources || []).forEach((entry) => {
    (entry.resources || []).forEach((p) => {
      if (!p.includes('*')) refs.push(p);
    });
  });
  const missing = refs.filter((p) => !exists(p));
  assert.deepEqual(missing, [], '缺少文件: ' + missing.join(', '));
});

test('manifest: service worker 是经典脚本（本项目的 lib 用 importScripts 复用）', () => {
  assert.equal(manifest.background.service_worker, 'src/background/service-worker.js');
  assert.equal(manifest.background.type, undefined, '不能用 type: module，否则 importScripts 失效');
  const sw = fs.readFileSync(path.join(root, manifest.background.service_worker), 'utf8');
  assert.ok(/importScripts\(/.test(sw));
  for (const ref of ["'../lib/constants.js'", "'../lib/text.js'", "'../lib/patterns.js'", "'../lib/translate.js'", "'../lib/store.js'"]) {
    assert.ok(sw.includes(ref), '缺少 importScripts ' + ref);
  }
});

test('manifest: content script 依赖顺序正确', () => {
  const cs = manifest.content_scripts.find((c) => (c.js || []).some((p) => p.endsWith('content.js')));
  assert.ok(cs, '没有 content.js');
  const order = cs.js.map((p) => path.basename(p));
  const index = (name) => order.indexOf(name);
  assert.ok(index('constants.js') < index('text.js'));
  assert.ok(index('text.js') < index('patterns.js'));
  assert.ok(index('patterns.js') < index('messaging.js'));
  assert.ok(index('messaging.js') < index('content.js'));
  assert.ok(index('highlight.js') < index('content.js'), 'highlight.js 必须在 content.js 之前定义 PM.highlighter');
  assert.equal(cs.run_at, 'document_idle');
  assert.equal(cs.all_frames, true);
});

test('manifest: 权限最小且够用', () => {
  const perms = new Set(manifest.permissions || []);
  for (const need of ['storage', 'contextMenus', 'webNavigation', 'clipboardRead']) {
    assert.ok(perms.has(need), '缺少权限 ' + need);
  }
  for (const suspicious of ['<all_urls>', 'debugger', 'nativeMessaging', 'management']) {
    assert.ok(!perms.has(suspicious), '不该申请 ' + suspicious);
  }
  assert.ok((manifest.host_permissions || []).includes('http://*/*'));
  assert.ok((manifest.host_permissions || []).includes('https://*/*'));
});

test('manifest: 没有远程代码（MV3 禁止）', () => {
  const text = raw;
  assert.ok(!/https?:\/\/[^"]+\.(js|mjs)/.test(text), 'manifest 里不能引用远程脚本');
});

test('vendor: pdf.js 关键文件齐全', () => {
  for (const rel of [
    'vendor/pdfjs/build/pdf.mjs',
    'vendor/pdfjs/build/pdf.worker.mjs',
    'vendor/pdfjs/web/pdf_viewer.mjs',
    'vendor/pdfjs/web/pdf_viewer.css',
    'vendor/pdfjs/cmaps/UniGB-UCS2-H.bcmap',
    'vendor/pdfjs/standard_fonts/FoxitSerif.pfb',
    'vendor/pdfjs/standard_fonts/LiberationSans-Regular.ttf',
    'vendor/pdfjs/LICENSE'
  ]) {
    assert.ok(exists(rel), '缺少 ' + rel);
  }
});

test('版本号在 manifest 与 constants 里一致', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  require(path.join(root, 'src', 'lib', 'constants.js'));
  assert.equal(globalThis.PM.VERSION, manifest.version);
});
