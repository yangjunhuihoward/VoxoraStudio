# DeepFilterNet3 Windows qualification build

Source revision `978576aa8400552a4ce9730838c635aa30db5e61` from [upstream DeepFilterNet](https://github.com/Rikorose/DeepFilterNet/tree/978576aa8400552a4ce9730838c635aa30db5e61). The GitHub source archive `https://codeload.github.com/Rikorose/DeepFilterNet/tar.gz/978576aa8400552a4ce9730838c635aa30db5e61` has SHA-256 `61a0e88025b70643805ed1e0c29b9b07693b538be538dd189972fc15c1212075`. Extract in an isolated build directory. The archive contains a README symlink. Use an extractor that handles it or omit the linked README when extracting the Windows build.

Apply `windows-tract.patch` from the root of the extracted source. It locks the four direct Tract crates at 0.21.17, aligns the ndarray ABI at 0.16.1, adapts to Tract's symbol API and records the Windows build's resolved dependency versions including tar 0.4.46, RealFFT 3.5.1 and RustFFT 6.4.1. The pinned DFN3 archive inside the CLI remains the upstream default.

```powershell
cargo build --locked --release --target x86_64-pc-windows-msvc --features bin,tract,use-jemalloc,wav-utils,transforms,default-model -p deep_filter --bin deep-filter
```

The application catalog remains held pending review of actual linked components and notices, verified delivery, and a product-level installation lifecycle. The qualification patch does not change the application, B2 timing, or the DeepFilterNet algorithm. The unmaintained humantime and paste crates remain separately recorded as maintenance advisories.
