---
title: Animated & Theme-Aware SVG Test Project
subtitle: Pure CSS SVG animations, Pause/Play/Reload control, Light/Dark themes, and static exports
---

This test project demonstrates Markroot's SVG figure features using the Markroot logo:

- Only **animated** SVGs display the single **Pause / Play / Reload** button.
- Every figure has a transparent canvas and uses `@media screen and (prefers-color-scheme: dark)` so labels and reference lines adapt when you toggle Markroot's Light / Dark theme.
- **PDF and DOCX exports** automatically force light/print colors and export animated SVGs on their finished frame (or at `data-export-time` / `@media print`).

## 1. One-shot animation (Pause → Play → Reload)

Plays once (~2.35s) and settles on the finished logo. Click **Pause** while it runs to freeze it, **Play** to resume, and **Reload** once it finishes to replay from the start.

![Markroot logo — plays once and finishes](figures/markroot-once.svg){#fig-once width="220px"}

## 2. Looping animation (Pause ↔ Play)

Loops indefinitely (`infinite`), so its button alternates between **Pause** and **Play**. It sets `data-export-time="0s"` on `<svg>` to pin its static export frame.

![Markroot logo — looping CSS animation](figures/markroot-loop.svg){#fig-loop width="220px"}

## 3. Static SVG (no control button)

A static, theme-adaptive SVG for comparison: no playback button is shown, and its label + reference line still switch cleanly between Light and Dark themes.

![Markroot logo — static theme-aware SVG](figures/markroot-static.svg){#fig-static width="220px"}

## Try editing & toggling Light / Dark theme

Type here while watching @fig-once, @fig-loop, and @fig-static above: unchanged sections preserve their DOM nodes, and toggling Markroot's Light / Dark theme switches all three SVGs' label and line colours without restarting the animations.
