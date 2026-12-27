#!/bin/bash
set -euo pipefail
root=$(cd "$(dirname "$0")" && pwd)
cd "$root"
export PATH="/usr/bin:/cmd:$root/w64devkit/bin:$root/nasm"
export LC_ALL=C SOURCE_DATE_EPOCH=1798156800
export TMP="$root/tmp" TEMP="$root/tmp" TMPDIR="$root/tmp"
export PKG_CONFIG_LIBDIR="$(cygpath -am "$root")/prefix/lib/pkgconfig"
export PKG_CONFIG_PATH=
mkdir -p "$TMP" prefix/{bin,lib,include,lib/pkgconfig} sources patches
jobs=8
prefix="$root/prefix"
prefix_win=$(cygpath -am "$prefix")
export CFLAGS="-O2 -ffile-prefix-map=$(cygpath -am "$root")=."
export CXXFLAGS="$CFLAGS" LDFLAGS="-static -Wl,--no-insert-timestamp"
verify() {
    echo "$1  $2" | sha256sum -c -
}
verify 8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e ffmpeg-9.0.2.tar.xz
verify ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e lame.tar.gz
verify d0967a1348c85dfde363bb52610403be898171493100561efa0dd05d5fd1ae50 x264.tar.gz
verify 1020f184046187baa2985dbde38e0691f49c44088bca7a1842b0236c6081dc0a libvpx.tar.gz
verify e0ba5157007abc7b1a65118a96657a961ddf55f7e3f632ee035366dfce039ca4 nasm.zip
for archive in ffmpeg-9.0.2.tar.xz lame.tar.gz x264.tar.gz libvpx.tar.gz; do
    tar -xf "$archive" -C sources
done
gcc --version
nasm -v
(
    cd sources/lame-3.100
    ./configure --prefix="$prefix_win" --disable-shared --enable-static --disable-frontend --disable-decoder --build=x86_64-w64-mingw32 --host=x86_64-w64-mingw32
    make -j "$jobs" 'LIBTOOL=sh $(top_builddir)/libtool'
    make install 'LIBTOOL=sh $(top_builddir)/libtool'
) > lame-build.log 2>&1 &
lame=$!
(
    cd sources/x264-0480cb05fa188d37ae87e8f4fd8f1aea3711f7ee
    ./configure --prefix="$prefix_win" --host=x86_64-w64-mingw32 --enable-static --disable-cli --disable-opencl
    make -j "$jobs"
    make install
) > x264-build.log 2>&1 &
x264=$!
(
    cd sources/libvpx-1.17.0
    ./configure --prefix="$prefix_win" --target=x86_64-win64-gcc --enable-vp8 --enable-vp9 --disable-examples --disable-tools --disable-docs --disable-unit-tests
    make -j "$jobs" SRC_PATH=. SRC_PATH_BARE=.
    make install SRC_PATH=. SRC_PATH_BARE=.
) > libvpx-build.log 2>&1 &
vpx=$!
failed=0
for build in "$lame" "$x264" "$vpx"; do
    wait "$build" || failed=1
done
(( ! failed ))
(
    cd sources/ffmpeg-9.0.2
    for fix in ../../patches/CVE-*.patch; do
        git apply --check "$fix"
        git apply "$fix"
        git apply --reverse --check "$fix"
    done
    ./configure --prefix="$prefix_win" --target-os=mingw32 --arch=x86_64 --disable-autodetect \
        --disable-ffplay --disable-doc --disable-debug --enable-gpl --enable-version3 \
        --enable-libx264 --enable-libmp3lame --enable-libvpx \
        --pkg-config-flags=--static --extra-cflags="-I$prefix_win/include $CFLAGS" \
        --extra-ldflags="-L$prefix_win/lib $LDFLAGS"
    make -j "$jobs" ffmpeg.exe ffprobe.exe
    for tool in ffmpeg ffprobe; do
        cp "$tool.exe" "$prefix/bin/"
        "$prefix/bin/$tool.exe" -version
        objdump -p "$prefix/bin/$tool.exe" | sed -n '/DLL Name:/p'
    done
) > ffmpeg-build.log 2>&1
sha256sum prefix/bin/ffmpeg.exe prefix/bin/ffprobe.exe
