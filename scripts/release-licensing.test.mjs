import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { renderNotices, verifyPayload, verifyReleaseConfig } from './release-licensing.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'voxora-license-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  async function put(path) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, 'test artifact');
  }
  return { root, put };
}

test('application-only bundle blocks added model directories and executables', async () => {
  const base = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url)));
  const sidecar = JSON.parse(await readFile(new URL('../src-tauri/backend-release.json', import.meta.url)));
  verifyReleaseConfig(base, sidecar);
  const more = structuredClone(sidecar);
  more.bundle.resources['C:/models/IndexTTS/'] = 'models/';
  assert.throws(() => verifyReleaseConfig(base, more));
  assert.throws(() => verifyReleaseConfig({ ...base, bundle: { ...base.bundle, externalBin: ['ffmpeg'] } }, sidecar));
});

test('release payload accepts audited app structure and rejects staged AI assets', async t => {
  const { root, put } = await fixture(t);
  for (const path of ['voxora-core.exe', '_internal/model-license-audit.json', '_internal/release-allowlist.json', 'notices/third-party-notices.md',
    'notices/python-components.txt', 'notices/frontend/components.txt', 'notices/rust/components.txt',
    '_internal/python312.dll', '_internal/base_library.zip', '_internal/production_runtime.py',
    '_internal/websockets/speedups.cp312-win_amd64.pyd']) await put(path);
  await verifyPayload(root, 'core');
  await put('_internal/websockets/unreviewed.pyd');
  await assert.rejects(verifyPayload(root, 'core'), /Unexpected release asset/);
  await rm(join(root, '_internal/websockets/unreviewed.pyd'));
  await put('_internal/gpt.pth');
  await assert.rejects(verifyPayload(root, 'core'), /Unexpected release asset/);
});

test('release payload rejects the retired plugin runtime and its license directory', async t => {
  for (const path of ['_internal/wasmtime/win32-x86_64/_wasmtime.dll', 'notices/wasmtime-51.0.0/LICENSE']) {
    const { root, put } = await fixture(t);
    await put(path);
    await assert.rejects(verifyPayload(root, 'core'), /Prohibited model or runtime directory/);
  }
});

test('release payload rejects excluded online speech artifacts', async t => {
  for (const path of ['_internal/edge_online.py', '_internal/edge_tts-7.4.2.dist-info/METADATA',
    'notices/edge-tts/LICENSE']) {
    const { root, put } = await fixture(t);
    await put(path);
    await assert.rejects(verifyPayload(root, 'core'), /Excluded speech component/);
  }
});

test('release payload rejects media binaries, model directories and redirected asset roots', async t => {
  const { root, put } = await fixture(t);
  await put('index.html');
  await put('assets/index.js');
  await verifyPayload(root, 'frontend');
  await put('assets/ffmpeg.exe');
  await assert.rejects(verifyPayload(root, 'frontend'), /Unexpected release asset/);
  await rm(join(root, 'assets', 'ffmpeg.exe'));
  await mkdir(join(root, 'models'));
  await assert.rejects(verifyPayload(root, 'frontend'), /Prohibited model or runtime directory/);
  await rm(join(root, 'models'), { recursive: true });
  await symlink(join(root, 'assets'), join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(verifyPayload(root, 'frontend'), /Redirected release asset/);
});

test('generated notices match the audited data and include required policy distinctions', async () => {
  const audit = JSON.parse(await readFile(new URL('../backend/model-license-audit.json', import.meta.url)));
  const notices = renderNotices(audit);
  // General-purpose language models were retired. Retain the exact notice
  // comparison and check the runtime/weight distinction for current tools.
  assert.doesNotMatch(notices, /Built with Llama|Gemma Notice/);
  assert.match(notices, /Standalone eSpeak NG helper, DLL and language data \(dependency\).*Redistribution restricted.*corresponding source/);
  assert.match(notices, /Gyan Windows Essentials static FFmpeg \(runtime\)/);
  assert.doesNotMatch(notices, /MaskGCT semantic codec/);
  assert.match(notices, /GPL-3\.0-or-later/);
  const checkedIn = await readFile(new URL('../docs/third-party-notices.md', import.meta.url), 'utf8');
  assert.equal(checkedIn.replaceAll('\r\n', '\n'), notices);
});
