#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
cd "$root"
export PATH="/usr/bin:/cmd:$root/w64devkit/bin:$root/nasm"
export LC_ALL=C SOURCE_DATE_EPOCH=1798156800
export TEMP="$root/tmp" TMP="$root/tmp" TMPDIR="$root/tmp"
prefix=$(cygpath -am "$root/prefix")
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig" PKG_CONFIG_PATH=
sha256sum -c <<'EOF'
f8c7a1bdb15153f64661293831020477a2d4733588e28755fdde00272869f38f  next-ffmpeg.tar.gz
02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584  zlib-1.4.tar.gz
d29f4d8594b0f9b448f8f0a4b10042c4935ef010eff6069d770e88e85b670be0  CVE-2026-137076.patch
EOF
mkdir -p "$TMP" next-output/bin sources
tar -xf zlib-1.4.tar.gz -C sources
tar -xf next-ffmpeg.tar.gz -C sources
(
  cd sources/zlib-1.4
  cmake -S . -B build-static -G Ninja -DCMAKE_C_COMPILER=gcc -DCMAKE_BUILD_TYPE=Release \
    "-DCMAKE_INSTALL_PREFIX=$prefix" -DZLIB_BUILD_SHARED=OFF -DZLIB_BUILD_TESTING=OFF
  cmake --build build-static --parallel 4
  cmake --install build-static
) > next-zlib-build.log 2>&1
# zlib 1.4 names the static archive libzs.a. FFmpeg configure still probes -lz.
cp "$prefix/lib/libzs.a" "$prefix/lib/libz.a"
cmp "$prefix/lib/libzs.a" "$prefix/lib/libz.a"
(
  cd sources/FFmpeg-00a66e32837f871c96768a502dd1a81f7ef42cf6
  git apply --check "$root/CVE-2026-137076.patch"
  git apply "$root/CVE-2026-137076.patch"
  git apply --reverse --check "$root/CVE-2026-137076.patch"
  ./configure --target-os=mingw32 --arch=x86_64 --disable-autodetect \
    --disable-ffplay --disable-doc --disable-debug --enable-gpl --enable-version3 \
    --enable-libx264 --enable-libmp3lame --enable-libvpx --enable-zlib --pkg-config-flags=--static \
    --extra-cflags="-I$prefix/include -ffile-prefix-map=$(cygpath -am "$root")=." \
    --extra-ldflags="-L$prefix/lib -static -Wl,--no-insert-timestamp"
  make V=1 -j 8 ffmpeg.exe ffprobe.exe
  cp ffmpeg.exe ffprobe.exe ../../next-output/bin/
  cp config.h config_components.h ffbuild/config.mak ../../next-output/
) > next-ffmpeg-build.log 2>&1
sha256sum next-output/bin/{ffmpeg,ffprobe}.exe
