# Fusion

A chess engine combining Stockfish's factuality with Maia 3's humanity.

Fusion blends Maia 3's human-move predictions with Stockfish 18 Lite Single
analysis and configurable playing styles. Stockfish supplies the displayed
evaluation, while Maia is required for move selection. See the [engine
details](app/assets/engines/Fusion/README.md) for options and limitations.

## Windows

The Windows x64 build is a single UCI executable at `dist\Fusion.exe`.
It extracts its bundled runtime to a per-user cache on first launch, which
needs free disk space and can take longer than subsequent launches.
The file can be copied without the rest of the build folder.

To build on Windows with Node.js 22 or newer and the Windows .NET Framework 4
C# compiler:

```powershell
npm ci
npm run build
npm test
```

The runtime cache is under `%LOCALAPPDATA%\Fusion\runtime-cache`. Set
`FUSION_CACHE_DIR` to an absolute path to change it. Old cache versions can
be removed when no Fusion processes are using them.
Diagnostics go to `%LOCALAPPDATA%\Fusion\fusion-engine-log.txt`, capped at
1 MiB. `FUSION_LOG_DIR` changes the directory. Logging is best effort, and a
logging failure does not stop the engine.

Fusion uses WebGPU for Maia when available and retries on CPU if GPU
initialization fails. The application does not need to be open in a browser.
Each engine process starts its own runtime and uses its own in-memory model
cache.

The bundled model is loaded directly from the installation. The first GPU
search may take longer while GPU kernels are prepared. For faster searches,
lowering depth, node limits or `Candidate Moves` trades analysis quality and candidate coverage for speed.

Fusion uses the same single-threaded Stockfish WebAssembly build as A.C.A.S.
Stockfish does not use CUDA. Maia uses WebGPU when available, including on
supported NVIDIA GPUs, but this is not a CUDA backend.

Fusion remembers its randomly generated playing identity in the current user's application data, so its personal variation stays consistent across restarts.
Set the `FUSION_DATA_DIR` environment variable to an absolute directory if
you want a separate identity for an engine instance.

`setoption name UCI_Elo value 1500` supplies Maia's rating input, not a
calibrated Fusion playing strength. `Enemy_Elo` sets the opponent's rating
input separately. Fusion does not currently have a measured Elo or
`UCI_LimitStrength` option.

## Licensing and release

Fusion and its A.C.A.S source are GPL-3.0. Maia and Stockfish have
their own upstream copyright and GPL notices. The chess.js and ONNX Runtime
notices are in `licenses` and `app\assets\engines\lc0\dist`. Electron's
licences accompany the Windows build. The bundled model was copied from A.C.A.S.

The Stockfish WebAssembly files were copied from A.C.A.S. Stockfish.js is
available at https://github.com/nmrugg/stockfish.js. The exact corresponding
source and build provenance of the copied WebAssembly binary still needs
verification before distribution.

The bundled Maia ONNX file matches the model in the GPL-3.0-licensed
maia-platform-frontend revision `0013cc8e6ec52c88f5b3d694781d4cc8427cb91a`:
https://github.com/CSSLab/maia-platform-frontend/blob/0013cc8e6ec52c88f5b3d694781d4cc8427cb91a/public/maia3/maia3_simplified.onnx
Its SHA-256 is `405bf76c15727dad8728b352c06a8f3c1b80fb2760e8d666b32485c63d75b856`.

The separate Maia 3 code repository is AGPL-3.0. Its licence text is included
with the notices. The precise source checkpoint and export process for this
ONNX file, and whether the weights have separate terms, remain unclarified:
https://github.com/CSSLab/maia3/issues/12.
Do not treat the UCI notice or an upstream link as a complete source offer.
Before distribution, provide all corresponding source, notices and build
instructions required by the applicable licences.