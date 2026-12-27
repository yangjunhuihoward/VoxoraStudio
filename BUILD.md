# Windows x64 build

Use a clean checkout and a short neutral build path. Install Node.js 22 LTS or newer compatible LTS, Rust stable with the x86_64-pc-windows-msvc target, Visual Studio C++ Build Tools, Windows SDK, WebView2 and Python 3.12 x64. Use a dedicated environment with the same native dependencies as listed in LICENSE_AUDIT.md. The Tauri bundler needs the NSIS toolchain. Set VOXORA_CORE_PYTHON to the isolated interpreter. Run in PowerShell at the repository root.

```powershell
& $env:VOXORA_CORE_PYTHON -m pip install -r backend/requirements-build.txt
npm ci
cargo fetch --locked --manifest-path src-tauri/Cargo.toml
node scripts/release-licensing.mjs --write
node --test scripts/release-licensing.test.mjs
npm run test:bridge
$env:PYTHONPATH = 'backend'
& $env:VOXORA_CORE_PYTHON -B -m unittest discover -s backend/tests
npm run tauri:build
```

The build remaps Rust home and source paths, strips symbols and checks the core and frontend before bundling. Inspect the x64 release bundle/nsis directory under the Cargo target. Repeat the binary and dependency audit after every rebuild. The NSIS file alone omits the separate wheel notice collection. Include that collection before distribution. Do not sign, upload or install over a working deployment during review.

## Independent verification

Use an empty build copy, dedicated Python environment and separate Cargo, npm, pip, temporary and local application data directories. Never point model or runtime overrides at personal data. Use only reviewed lockfiles. The published smoke subset does not replace the private full regression suite. Regenerate the SBOM, file manifests and signatures after every build. The NSIS application uses separate Release identities. Keep the external license directory with the archive. No historical repository or personal assets are required.
