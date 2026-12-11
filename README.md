# RetroBomber

[![Live Demo](https://img.shields.io/badge/Play_Online-GitHub_Pages-f43f5e?style=for-the-badge&logo=github)](https://houssemdub.github.io/RetroBomber/)
![Platform](https://img.shields.io/badge/Platform-Neo_Geo_MVS-38bdf8?style=for-the-badge)
![Architecture](https://img.shields.io/badge/M68k-Static_Recompiler-fbbf24?style=for-the-badge)
![ROMless](https://img.shields.io/badge/Build-100%25_ROMless-34d399?style=for-the-badge)
![Leaderboard](https://img.shields.io/badge/Leaderboard-Supabase_RLS-3ecf8e?style=for-the-badge&logo=supabase)

A **ROMless static Motorola 68000 recompiler & native HTML5/WebGL2 web port** for *Neo Bomberman* (Neo Geo MVS), featuring embedded open-source **NeoOpen BIOS** (`neopen.sp1`), LSPC2-A2 GPU rendering (`320x224`), Z80 + Yamaha YM2610 audio synthesis, and AZERTY/QWERTY/Gamepad support.

**Live Site:** https://houssemdub.github.io/RetroBomber/

> **Note:** This repository contains **zero copyrighted ROM data**. Supply your own legally owned `neobombe.zip` in the browser to play (cached locally in `IndexedDB`).

## Features

- **In-Browser M68k Basic-Block Lifter:** Lifts `093-p1.p1` (`1 MB`) and `neopen.sp1` (`128 KB`) into flat JS basic blocks keyed by 24-bit PC with zero call-stack recursion, authentic supervisor/user stacks, and Level 1 VBlank / Level 2 Timer IRQ preemption.
- **Neo Geo LSPC2-A2 GPU (`320x224`):** WebGL2 renderer (with 2D Canvas fallback), 384 chained vertical sprite strips (`SCB1-SCB4`), auto-animation, shrink/flip, and top-priority `S1` 8x8 fix layer.
- **Z80 + Yamaha YM2610 Audio:** Runs `093-m1.m1` with 4 FM channels, 3 SSG channels, 6 ADPCM-A channels, and 1 ADPCM-B channel from `V1/V2` ROMs.
- **Arcade Cabinet UI:** CRT scanline + vignette toggle, integer/fit scaling, Quick Save (`F5`) / Quick Load (`F8`), Pause (`P`), mute/volume slider, Neo Bomberman cheats (God Mode, Infinite Lives, Max Firepower, Remote Detonator, Stage Skip), and Supabase Global Top 10 Leaderboard.

## Controls

| Action | AZERTY (Default) | QWERTY |
|---|---|---|
| Move (P1) | `Z` `Q` `S` `D` or Arrow Keys | `W` `A` `S` `D` or Arrow Keys |
| Bomb (A) / Special (B) | `J` / `Space` / `C`, `K` / `X` | `J` / `Space` / `Z`, `K` / `X` |
| Coin / P1 Start | `Shift` / `5`, `Enter` / `1` | `Shift` / `5`, `Enter` / `1` |
| Pause / Save / Load | `P` / `F5` / `F8` | `P` / `F5` / `F8` |

Gamepad API (D-Pad / Analog Stick + A / B / Start / Coin) is also supported.

## Local Build & Verification

```powershell
# Build ROMless GitHub Pages bundle (docs/index.html)
node .\RetroBomber\tools\build_pages.mjs

# Build standalone offline bundle (RetroBomber/dist/RetroBomber.html, gitignored)
node .\RetroBomber\tools\build.mjs

# Run 950-frame headless verification
node .\RetroBomber\tools\verify_headless.mjs
```
