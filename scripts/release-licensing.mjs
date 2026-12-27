import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(import.meta.dirname, '..');
const labels = { permitted: 'Commercial use permitted', conditional: 'Commercial use permitted with conditions',
  evaluation_only: 'Evaluation only', review_required: 'License review required' };
const modelFolder = /^(?:models?|runtimes?|checkpoints?|weights?|plugins?|wasmtime(?:[-.].*)?|ollama|ffmpeg|ffprobe|deepfilternet|indextts.*|torch|ctranslate2|onnxruntime|transformers)$/i;
const excludedEdgePayload = /^(?:edge[-_.]tts(?:[-_.].*)?|edge_online(?:\.[\w.-]+)?)$/i;
const coreSource = new Set(['production_runtime.py', 'media_processing_runtime.py', 'supporting_vision_worker.py', 'tts_runtime_adapters.py', 'video_voice_worker.py']);

export function verifyReleaseConfig(base, sidecar) {
  assert.deepEqual(base.bundle.resources, ['icons/LICENSE-FluentUI-MIT.txt']);
  assert.equal(base.build.frontendDist, '../dist');
  assert.equal(base.build.beforeBuildCommand, 'npm run build && node scripts/release-licensing.mjs --verify');
  assert.equal(base.bundle.externalBin, undefined);
  assert.deepEqual(base.bundle.targets, ['nsis']);
  assert.deepEqual(base.bundle.windows.webviewInstallMode, { type: 'skip' });
  assert.ok(Object.keys(base.bundle.windows).every(key => ['nsis','webviewInstallMode'].includes(key)));
  for (const key of Object.keys(base.bundle.windows?.nsis ?? {})) {
    assert.ok(['installerIcon', 'uninstallerIcon'].includes(key), `Unreviewed NSIS asset setting: ${key}`);
  }
  assert.deepEqual(sidecar, { bundle: { resources: {
    'icons/LICENSE-FluentUI-MIT.txt': 'icons/LICENSE-FluentUI-MIT.txt',
    '../backend/dist/voxora-core/': 'backend-core/',
  } } });
}

function allowedCoreFile(parts) {
  const name = parts.at(-1);
  if (parts.length === 1) return name === 'voxora-core.exe';
  const extension = extname(name).toLowerCase();
  if (parts[0] === 'notices') {
    if(parts[1]==='supplement') return parts.length===3 && /^(?:LICENSE\.[a-zA-Z0-9._-]+|NOTICE\.md|INSTALL\.md|USAGE\.md)$/.test(name);
    return /^(?:license|licence|copying|notice|copyright)(?:[._-][\w.-]+)?$/i.test(name)
      || ['CPython.txt', 'python-components.txt', 'third-party-notices.md'].includes(name)
      || (['frontend', 'rust'].includes(parts[1]) && name === 'components.txt');
  }
  if (parts[0] !== '_internal') return false;
  if (parts.length === 2 && (coreSource.has(name) || ['base_library.zip', 'model-license-audit.json', 'release-allowlist.json'].includes(name))) return true;
  if (extension === '.dll') return parts.length === 2 &&
    /^(?:api-ms-win-|python3(?:12)?\.|vcruntime|ucrtbase\.|ffi-|lib(?:bz2|crypto|expat|lzma|ssl)|sqlite3\.|zlib\.)/i.test(name);
  if (extension === '.pyd') return parts.length === 2 || ['psutil', 'pydantic_core'].includes(parts[1])
    || parts.join('/') === '_internal/websockets/speedups.cp312-win_amd64.pyd';
  return parts.slice(1, -1).some(part => part.endsWith('.dist-info'))
    ? /^(?:INSTALLER|METADATA|RECORD|REQUESTED|WHEEL|entry_points\.txt|top_level\.txt|LICENSE(?:\.[\w]+)?|NOTICE(?:\.txt)?)$/i.test(name)
    : parts.join('/') === '_internal/setuptools/_vendor/jaraco/text/Lorem ipsum.txt';
}

export async function verifyPayload(root, kind) {
  const absolute = resolve(root);
  assert.equal(relative(absolute, await realpath(absolute)), '', `Redirected release root: ${root}`);
  async function visit(directory, parts) {
    for (const name of await readdir(directory)) {
      const full = join(directory, name);
      const entry = await lstat(full);
      const next = [...parts, name];
      assert.ok(!excludedEdgePayload.test(name), `Excluded speech component: ${next.join('/')}`);
      assert.ok(!entry.isSymbolicLink() && relative(full, await realpath(full)) === '', `Redirected release asset: ${next.join('/')}`);
      if (entry.isDirectory()) {
        assert.ok(!modelFolder.test(name), `Prohibited model or runtime directory: ${next.join('/')}`);
        await visit(full, next);
      } else {
        const allowed = kind === 'core' ? allowedCoreFile(next) : next.join('/') === 'index.html'
          || (next.length === 2 && next[0] === 'assets' && /\.(?:js|css|png|ico|svg|webp|woff2?)$/i.test(name));
        assert.ok(entry.isFile() && allowed, `Unexpected release asset: ${next.join('/')}`);
      }
    }
  }
  await visit(absolute, []);
  if (kind === 'core') {
    for (const path of ['voxora-core.exe', '_internal/model-license-audit.json', '_internal/release-allowlist.json', 'notices/third-party-notices.md',
      'notices/python-components.txt', 'notices/frontend/components.txt', 'notices/rust/components.txt']) {
      assert.ok((await lstat(join(absolute, path))).isFile(), `Missing release asset: ${path}`);
    }
  }
}

export function renderNotices(audit) {
  const lines = ['# Voxora Studio third-party notices', '',
    'The Windows distribution contains Voxora Studio, the core sidecar, and their application dependencies. Local AI model weights, pretrained assets, their independent runtimes, and external FFmpeg executables are outside the distribution.', '',
    '## Application components', '',
    '- Exact dependency inventories and supplied license texts accompany the sidecar under `backend-core/notices` for Python, frontend packages and Rust crates. The build includes `icons/LICENSE-FluentUI-MIT.txt` for the Microsoft Fluent UI icon assets.',
    '- Windows and WebView2 are platform components. Any separately distributed WebView2 installer is governed by Microsoft terms.', '',
    `## Optional local models and tools`, '', `Review date ${audit.reviewed_on}. These entries describe separately installed components and document obligations for their use. Acknowledgement in the application does not authorize redistribution.`, ''];
  for (const [id, item] of Object.entries(audit.models).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`### ${item.label}`, '', [labels[item.classification], '`' + id + '`', '`' + item.revision + '`',
      ...(item.reviewed_on ? [`Reviewed ${item.reviewed_on}`] : [])].join(' · '), '', item.notes,
      `[Published package or build source](${item.source})`, '');
    for (const record of item.records) {
      const revision = record.exact_revision ? ' Revision `' + record.exact_revision + '`.' : '';
      const credit = record.attribution ? `${record.attribution} ` : '';
      lines.push(`- ${record.name} (${record.kind.replaceAll('_', ' ')}) · ${record.identifier ?? 'License unconfirmed'}. Redistribution ${record.redistribution}.${revision} ${credit}${record.restrictions.join(' ')} [License evidence](${record.official_url})`);
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const auditPath = join(repo, 'backend/model-license-audit.json');
  const audit = await readJson(auditPath);
  const notices = renderNotices(audit);
  const checkedNotices = join(repo, 'docs/third-party-notices.md');
  if (process.argv[2] === '--write') {
    await mkdir(dirname(checkedNotices), { recursive: true });
    await writeFile(checkedNotices, notices);
  } else if (process.argv[2] === '--verify') {
    verifyReleaseConfig(await readJson(join(repo, 'src-tauri/tauri.conf.json')), await readJson(join(repo, 'src-tauri/backend-release.json')));
    const core = join(repo, 'backend/dist/voxora-core');
    await verifyPayload(core, 'core');
    await verifyPayload(join(repo, 'dist'), 'frontend');
    assert.deepEqual(await readJson(join(core, '_internal', basename(auditPath))), audit);
    assert.equal((await readFile(checkedNotices, 'utf8')).replaceAll('\r\n', '\n'), notices);
    assert.equal((await readFile(join(core, 'notices/third-party-notices.md'), 'utf8')).replaceAll('\r\n', '\n'), notices);
    console.log('Verified application-only release payload and notices.');
  } else {
    throw Error('Use --write or --verify');
  }
}
