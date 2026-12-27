# Chatterbox Windows runtime candidates

The two downstream wheels are qualification inputs. The application still gates
installation of Chatterbox. Keep the corresponding-source archive paired with
the SoundFile wheel. Preserve Pillow's ImageMath import restrictions and the
pinned PerTh package.

- Use Python 3.12 and setuptools 84.2.1 with repack.py to build the metadata-only
  Chatterbox wheel from the pinned upstream archive. The script checks every
  packaged Python file against the archive. Gradio stays in the demo extra.
- Use repack-soundfile.py with the original Windows SoundFile wheel and the exact
  libsndfile correspondence archive. The recipe checks both inputs and the
  replacement DLL. The output includes the LGPL notice, upstream SoundFile
  license and regenerated wheel RECORD. The SoundFile Python files are unchanged.
- The libsndfile candidate was built from upstream commit
  31d95ae2222bef10f5215354060926f8be3e42e3. The correspondence archive includes
  the upstream tarball, its exact modified AIFF and MAT4 source files, CMake
  configuration, the license, the output DLL and file hashes.
- To reproduce the compiler inputs, extract the upstream tarball, overlay the
  two modified files at their corresponding paths, and configure a new build
  directory with w64devkit GCC and Ninja. Use the options below. The archived
  binary is the reference. A byte-identical independent compiler run is still
  unverified.

```powershell
cmake -S libsndfile-source -B sndfile-build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=gcc -DCMAKE_CXX_COMPILER=g++ -DBUILD_SHARED_LIBS=ON -DENABLE_EXTERNAL_LIBS=OFF -DENABLE_MPEG=OFF -DBUILD_PROGRAMS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_TESTING=OFF -DENABLE_COMPATIBLE_LIBSNDFILE_NAME=ON
cmake --build sndfile-build --parallel 4
```

External codec support is disabled for this candidate. Voxora's conversion
worker receives normalized WAV. Preserve the normal file conversion workflow
and validate it through the desktop before approving the runtime for release.
