# Kokoro Windows runtime delivery qualification

The release source includes a Windows x64 qualification utility and a versioned artifact lock. The lock covers the exact CPython 3.12/ONNX Runtime 1.32.0 runtime archive, the separate GPL corresponding-source archive, the quantized model, its configuration and all 28 retained voices. The runtime archive contains eSpeak NG 1.52.0, its Windows helper and its language data. Its eSpeak manifest matches the binary-to-source mapping in the corresponding-source ZIP.

Use `python -I -B scripts/qualify-kokoro-delivery.py qualify DELIVERY SOURCE_TREE MODEL REFERENCE DESTINATION` with Python 3.12 on Windows, outside any active application data directory. DELIVERY contains both locked ZIPs. SOURCE_TREE contains the normal release worker. MODEL contains the fixed model files. REFERENCE is the synthetic PCM baseline recorded by runtime qualification. DESTINATION must not exist. Archive hashes are verified on private staged copies before execution. The utility copies and verifies all fixed model files, runs the normal production worker on representative English, Mandarin and mixed text, and commits the installation only after successful verification.

The utility's `build` command packages a previously qualified runtime tree and the exact eSpeak source ZIP into a fresh directory. It creates a deterministic runtime ZIP from the locked Windows environment after stripping caches and unrelated package directories. Confirm any newly generated hashes against the versioned lock. The public candidate's product installer does not use this qualification utility.

For future production delivery, preserve both GPL and Sonic notices and make the exact eSpeak corresponding source available with the binary delivery. Keep the model weights and inference runtime separate from the lightweight application installer. Integrate the runtime and source pair into the authenticated installation lifecycle and verify acquisition from the actual configured endpoint before changing model readiness or Quick Install policy. See [Phase 2 runtime implementation](phase2-runtime-implementation.md).

## AI Manager and Quick Install

Import the approved local kit by selecting its `model.json` in the existing AI Manager package-import action. A kit contains the two locked ZIPs, the pinned `model` directory, the Apache 2.0 license text and the model notice. The release copies and verifies each file, keeps the binary and GPL source together, and probes inference before publishing Ready. Ordinary model manifests and arbitrary runtimes remain outside this release import path.

An offline deployment can also provision the complete kit as `kokoro-delivery-v1` inside the independent Release app cache. Quick Install detects the kit and uses the same checked installation routine. On a machine without a supplied kit, the UI points to AI Manager. No network download location is configured for this private kit.

## Split HTTPS delivery

The reviewed model and notice assets use an immutable model release. The eSpeak binary and its exact corresponding source use a separate immutable release. The application-only installer does not contain either runtime archive. The legacy verified ZIP is accepted by the explicit local offline import route. The online route never requests that ZIP.

The split installer checks the compiled URL, byte size and SHA-256 of the exact publisher packages from Astral, PyPI and the original Jieba copyright notice. It assembles the runtime without invoking pip or setup hooks. The fully assembled tree is checked again before the probe can mark Kokoro Ready. The two model and eSpeak origins remain unset until the reviewed delivery is actually available and authorized.

The eSpeak Windows DLL requires the Microsoft Visual C++ v14 x64 system runtime. On a machine without the required version, the review offers only the exact Microsoft-signed prerequisite installer. Voxora saves the verified Microsoft installer to the local Release work-cache kokoro-prerequisites folder. A user can review and run it separately, then retry Kokoro. Voxora does not run the installer or modify the operating system. Microsoft VC and the GCC runtime inside the upstream NumPy wheel are obtained through the original vendors' packages. They are outside the Voxora upload set. The v1 standalone eSpeak helper remains an internal verification artifact.

### v2 Windows IPA helper

New split installations use the v2 eSpeak release pair. The eSpeak NG DLL and 364 data members remain byte-identical to the earlier verified build. The 366-member mapping changes only the standalone helper. Earlier verified offline and v1 split installations keep their own tree and source pins.

The helper is built using the x64 MSVC compiler and Windows SDK. Its linker uses /NODEFAULTLIB and imports only KERNEL32.dll and SHELL32.dll. It does not embed an MSVC CRT. Control Flow Guard remains enabled using the PE load configuration and the Windows loader. The matching v2 source archive contains the helper C and assembly source, build script, unchanged eSpeak NG and Sonic input sources, and corresponding license texts. If published, place the two pinned v2 archives together under the same versioned eSpeak release. The separately installed official Microsoft runtime remains a prerequisite for the unchanged eSpeak DLL. The production origins are now pinned to the verified GitHub Releases. See the [delivery inventory](verified-delivery-manifest.json) for the approved download set and hashes.
