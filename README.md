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

## UCI settings

Most chess GUIs let you change these in the engine's settings. You can also
send a command like `setoption name Stockfish Weight value 60`. The values
below show the default and allowed range.

Think of Maia as asking "What might a person play?" and Stockfish as asking
"How good is that move?" Fusion uses both answers to choose a move.

### Playing style

| Setting | Default and range | What it does |
| --- | --- | --- |
| `Personality` | `Balanced` | Picks a playing style, such as defensive or aggressive. The styles are hand-made preferences, not different trained models. See the list below. |
| `Stockfish Weight` | 60, 0–95 | Higher values make Fusion care more about Stockfish's assessment when choosing between moves. At 0, selection follows Maia and the chosen style without Stockfish's quality penalty or safety filter. This is not a percentage of moves played by Stockfish. |
| `UCI_Elo` | 2600, 600–3200 | Tells Maia the assumed rating of the player whose turn it is. It does not set or guarantee Fusion's playing strength. Values above 2600 are uncalibrated assumptions. |
| `Enemy_Elo` | 1500, 600–3200 | Tells Maia the assumed rating of the other player. Like `UCI_Elo`, this is an input to Maia, not a measured rating. |
| `Maia Temperature` | 100, 25–300 | Lower values favor Maia's most likely moves more strongly. Higher values give less likely moves more of a chance. The chosen personality also affects this. |
| `Personality Strength` | 100, 0–200 | Controls how strongly the named style influences move choice. At 0, the style bonuses are off, but the personality can still affect temperature and safety, and `Personal Variation` still applies. |
| `Human Plausibility` | 50, 1–100 | Filters out moves Maia considers too unlikely compared with its most likely allowed move. At 50, a move needs at least half the probability of that most likely move. Lower values allow a wider choice. |
| `Personal Variation` | 35, 0–100 | Adds small, consistent preferences so the engine has its own style. Higher values make them stronger. Set it to 0 to turn them off. |

Available personalities:

- **Balanced:** No extra named style preferences.
- **Human:** A wider, more varied choice of human-like moves.
- **Solid:** Protects the king and saves threatened pieces.
- **Aggressive:** Likes checks, captures and advancing pawns.
- **Positional:** Likes developing pieces, controlling the center and keeping
  the queen from wandering out too early.
- **Tactical:** Favors checks and captures with a tighter quality tolerance.
- **Bunker Goblin:** Really likes king shelter and castling.
- **Porcupine Accountant:** Likes saving pieces, simplifying and protecting
  the king.
- **Paranoid Turtle:** Strongly prefers defense and retreat.
- **Caffeinated Squirrel:** Likes energetic checks, development and pawn storms.
- **Queen Retirement Club:** Likes trading pieces and queens, and avoids early
  queen adventures.

These are tendencies, not promises. Even `Balanced` keeps any configured
`Personal Variation`.

### Move quality and suggestions

A **centipawn** is one hundredth of a pawn. For example, 50 centipawns is
roughly half a pawn according to Stockfish's evaluation, not necessarily an
actual captured piece.

| Setting | Default and range | What it does |
| --- | --- | --- |
| `MultiPV` | 2, 1–256 | How many suggested moves Fusion tries to show. There may be fewer available. |
| `Candidate Moves` | 16, 1–256 | How many alternatives Stockfish is asked to consider for Fusion's choice. More can give Fusion more options but cost time. Fusion asks for at least `MultiPV`, up to the number of allowed moves. At Stockfish Weight 0, it asks for all allowed moves. |
| `Score Window` | 100, 10–1000 centipawns | Controls how strongly Stockfish's score difference affects move choice. A smaller window makes Fusion favor better-scored moves more strongly. |
| `Tactical Safety` | `true` | Normally filters out moves that Stockfish thinks lose too much compared with its best evaluated allowed move. It is not a guarantee against mistakes. |
| `Max Centipawn Loss` | 50, 0–1000 | The base amount of evaluation loss allowed by Tactical Safety. The personality adjusts this limit. When Stockfish sees a forced mate, Fusion instead requires the same mate score. |

If no move passes both the human plausibility and safety checks, Fusion falls
back to Maia and the selected style instead of returning no move. That fallback
can bypass Tactical Safety and choose an unsafe or unevaluated move. Maia is
still required.

### Variety and timing

| Setting | Default and range | What it does |
| --- | --- | --- |
| `Randomness` | 0, 0–100 | Chance, in percent, to sample a move instead of simply choosing the highest-ranked one. At 0, Fusion uses its ranking. Sampling is seeded, so repeating the same position does not automatically reroll the choice. |
| `Top P` | 95, 1–100 | When sampling, limits the choice to the highest-ranked moves whose combined chance reaches this percentage. Lower values usually mean fewer possible moves. This has no effect when `Randomness` is 0. |
| `Random Seed` | 0, 0–2147483647 | Selects the identity used for personal variation and sampling. At 0, Fusion uses its saved identity. Set the same positive seed to reuse an identity elsewhere, although search differences can still change moves. |
| `Maia Wait` | 10000, 1000–30000 milliseconds | Maximum extra time to wait for Maia after Stockfish finishes. A movetime limit can shorten it, and clock-based searches add no extra wait. If Maia is not ready in time, Fusion cancels the suggestion rather than inventing one. |
| `Move Overhead` | 10, 0–5000 milliseconds | Tells Stockfish to allow for communication and other delays when managing time. Increase it if moves are often sent too late. |

### Other settings

| Setting | Default and range | What it does |
| --- | --- | --- |
| `Hash` | 32, 1–512 MB | Amount of memory Stockfish uses to remember positions it has searched. More memory can help reuse previous analysis. |
| `UCI_ShowWDL` | `true` | Includes Stockfish's estimated win, draw and loss chances in analysis output when available. |
| `UCI_Variant` | `chess` | Selects the chess variant. Only standard chess is supported. |
| `Clear Hash` | Button | Clears Stockfish's remembered search positions and Fusion's cached Maia results. It does not reset Maia's recovery budget. |

## Licensing and release

Fusion and its A.C.A.S source are GPL-3.0. Maia and Stockfish have
their own upstream copyright and GPL notices. The chess.js and ONNX Runtime
notices are in `licenses` and `app\assets\engines\lc0\dist`. Electron's
licences accompany the Windows build.

The bundled Maia ONNX file matches the model in the GPL-3.0-licensed
maia-platform-frontend revision `0013cc8e6ec52c88f5b3d694781d4cc8427cb91a`:
https://github.com/CSSLab/maia-platform-frontend/blob/0013cc8e6ec52c88f5b3d694781d4cc8427cb91a/public/maia3/maia3_simplified.onnx
Its SHA-256 is `405bf76c15727dad8728b352c06a8f3c1b80fb2760e8d666b32485c63d75b856`.
