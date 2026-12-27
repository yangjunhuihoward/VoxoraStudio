import { spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env };
if (process.argv[2] === 'build') {
  const cargoHome = resolve(root, env.CARGO_HOME || join(homedir(), '.cargo'));
  const targetDir = resolve(root, env.CARGO_TARGET_DIR || join(root, 'src-tauri', 'target'));
  const remaps = new Map();
  for (const [directory, virtualRoot] of [
    [homedir(), '/home/build'],
    [resolve(root, env.VOXORA_REMAP_ROOT || root), '/src'],
    [root, '/src'],
    [cargoHome, '/cargo'],
    [targetDir, '/target'],
  ]) {
    const resolved = existsSync(directory) ? realpathSync(directory) : directory;
    for (const path of [directory, resolved]) {
      remaps.set(path, virtualRoot);
      remaps.set(path.replaceAll('\\', '/'), virtualRoot);
    }
  }
  // rustc gives the last matching prefix priority. Keep nested build roots specific.
  const remapFlags = [...remaps].sort(([a], [b]) => a.length - b.length)
    .map(([path, virtualRoot]) => `--remap-path-prefix=${path}=${virtualRoot}`);
  env.CARGO_ENCODED_RUSTFLAGS = [
    ...remapFlags, '-C', 'debuginfo=0', '-C', 'strip=symbols',
  ].join(String.fromCharCode(31));
}
const mode = process.argv[2];
if (!['dev', 'build'].includes(mode)) throw new Error('Expected dev or build.');
const args = process.argv.slice(3);

function run(executable, argv, cwd = root) {
  const result = spawnSync(executable, argv, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function corePython() {
  if (env.VOXORA_CORE_PYTHON) return resolve(env.VOXORA_CORE_PYTHON);
  const candidates = [
    env.VOXORA_CONDA_EXE, env.CONDA_EXE, 'conda.exe',
    join(homedir(), 'miniconda3', 'Scripts', 'conda.exe'),
    env.ProgramData && join(env.ProgramData, 'miniconda3', 'Scripts', 'conda.exe'),
  ];
  for (const executable of new Set(candidates.filter(Boolean))) {
    const result = spawnSync(executable, ['env', 'list', '--json'], { cwd: root, env, encoding: 'utf8' });
    if (result.status !== 0) continue;
    const prefix = JSON.parse(result.stdout).envs.find(path => /[\\/]voxora-core$/i.test(path));
    if (prefix && existsSync(join(prefix, 'python.exe'))) return join(prefix, 'python.exe');
  }
  throw new Error('Create the voxora-core Conda environment or set VOXORA_CORE_PYTHON to its Python executable.');
}

env.VOXORA_CORE_PYTHON = corePython();
run(env.VOXORA_CORE_PYTHON, ['-I', '-c', 'import sys; assert sys.version_info[:2] == (3, 12)']);
if (mode === 'build') {
  if (args.some(arg => /^--config(?:=|$)|^-c/.test(arg))) throw new Error('The Windows release uses the audited resource configuration.');
  const backend = join(root, 'backend');
  for (const directory of ['backend', 'backend/build', 'backend/dist', 'backend/dist/voxora-core']) {
    const path = resolve(root, directory);
    if (existsSync(path) && realpathSync(path).toLowerCase() !== path.toLowerCase()) {
      throw new Error(`Build output must stay in the project directory: ${directory}`);
    }
  }
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') ?? 'Path';
  const originalPath = env[pathKey];
  // Conda's native Python DLL dependencies live here. This path is only used during collection.
  env[pathKey] = [join(dirname(env.VOXORA_CORE_PYTHON), 'Library', 'bin'), originalPath].filter(Boolean).join(';');
  const packageEnv = env.PYINSTALLER_CONFIG_DIR;
  env.PYINSTALLER_CONFIG_DIR = join(backend, 'build', 'pyinstaller-cache');
  run(env.VOXORA_CORE_PYTHON, ['-I', '-m', 'PyInstaller', '--clean', '--noconfirm', '--onedir',
    '--name', 'voxora-core', '--distpath', join(backend, 'dist'), '--workpath', join(backend, 'build'),
    '--specpath', join(backend, 'build'), '--exclude-module', 'setuptools', '--exclude-module', 'wheel', '--exclude-module', 'packaging', '--exclude-module', 'edge_tts', '--copy-metadata', 'fastapi', '--hidden-import',
    'uvicorn.loops.auto', '--hidden-import', 'uvicorn.protocols.http.auto', '--hidden-import',
    'uvicorn.protocols.http.h11_impl', '--hidden-import', 'uvicorn.lifespan.on',
    '--add-data', `${join(backend, 'production_runtime.py')}:.`,
    '--add-data', `${join(backend, 'media_processing_runtime.py')}:.`,
    '--add-data', `${join(backend, 'supporting_vision_worker.py')}:.`,
    '--add-data', `${join(backend, 'video_voice_worker.py')}:.`,
    '--add-data', `${join(backend, 'tts_runtime_adapters.py')}:.`,
    '--add-data', `${join(backend, 'release-allowlist.json')}:.`,
    '--add-data', `${join(backend, 'model-license-audit.json')}:.`, join(backend, 'main.py')], backend);
  run(env.VOXORA_CORE_PYTHON, ['-I', '-B', join(backend, 'package_notices.py')], backend);
  if (originalPath === undefined) delete env[pathKey];
  else env[pathKey] = originalPath;
  if (packageEnv === undefined) delete env.PYINSTALLER_CONFIG_DIR;
  else env.PYINSTALLER_CONFIG_DIR = packageEnv;
}
const config = mode === 'build' ? ['--config', 'src-tauri/backend-release.json'] : [];
run(process.execPath, [join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'),
  mode, '--target', 'x86_64-pc-windows-msvc', ...config, ...args, ...(mode === 'build' ? ['--', '--locked'] : [])]);
