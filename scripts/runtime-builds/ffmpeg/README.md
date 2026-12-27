# Windows FFmpeg and FFprobe source build

The 9.0.2 build is an INTERNAL-HOLD qualification artifact. It includes the four tracked fixes. Later FFmpeg advisories remain open for this configuration. Do not make the artifact available through Quick Install.

Use a fresh short Windows build directory. Copy `build-media.sh` and `patches/` into it. Download the archives identified in `inputs.json` to that same directory using the names listed in the script. Verify the w64devkit archive against the digest in `inputs.json` and extract it as `w64devkit/` using 7-Zip. Extract NASM's executable to `nasm/nasm.exe`. Open Git for Windows Bash in that directory and run `./build-media.sh`. Supply all four unmodified codec archives and the exact patches with the binaries, along with the generated compiler configuration and third-party notices. The recipe keeps dependency downloads and build products outside the application package.

The build uses pinned x264, LAME and libvpx, with autodetection disabled. It enables FFmpeg GPL v3 mode. Keep both independent executables and the complete corresponding source available together. Preserve all upstream licenses and notices, including the MinGW runtime and GCC Runtime Library Exception material. See [FFmpeg licensing](https://ffmpeg.org/legal.html) and the [GNU GPLv3](https://www.gnu.org/licenses/gpl-3.0.html).

Qualification constructs both Windows x64 executables directly from the checked source. Use `-buildconf` to compare their configuration, inspect PE imports to check the dynamic runtime boundary, and use the hashes to bind the binaries to the local manifest. A path-independent second build has not yet been verified. The source and binary materials are separate from Voxora Studio's Apache 2.0 application code.

## FFmpeg CVE-2026-137076 Windows x64 qualification

The FFmpeg source baseline is [00a66e32837f871c96768a502dd1a81f7ef42cf6](https://code.ffmpeg.org/FFmpeg/FFmpeg/commit/00a66e32837f871c96768a502dd1a81f7ef42cf6). The local backport is the patch from [upstream PR 26211](https://code.ffmpeg.org/FFmpeg/FFmpeg/pulls/26211), commit 7c9f7528b96dc2b5e7b5c80e1f2f2ebc4256a474. The PR was open at verification. The base already contains the earlier four tracked fixes.

Use a fresh short build directory. Prepare the pinned codec prefix with the dependency steps of build-media.sh and inputs.json. Copy build-media-137076.sh and its patch into that directory. Obtain next-ffmpeg.tar.gz from the pinned FFmpeg commit archive and zlib-1.4.tar.gz from the official zlib release. The script checks the exact digests. Use the same w64devkit and NASM as the codec build, with CMake and Ninja available. Run the script from Git Bash. Keep the corresponding source, generated configuration, exact patches, licenses and binary checksums together.

The qualification binaries were compiled from the configured source tree after applying the patch with forward and reverse applicability checks. A second complete build in a different checkout has not been compared for byte identity. The e5909ae installer did not ship these two standalone executables. This independent media bundle remains INTERNAL-HOLD.
