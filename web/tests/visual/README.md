# Visual baseline (default theme)

**Recaptured again on Dec 2, 2026, for UI state fixes:** a sticky guided-demo bar, a ● marker for each branch's current step in the timeline (the view now follows it; the `inspector` and `heatmap` captures select step 6 explicitly), a reload warning and the saved image's branch and step in the Image panel. Re-compare: 0 computed-style differences, at most 20 differing pixels (race bars).

**Recaptured again on Dec 2, 2026, for the ENG/ESP control** added to the header (English by default). The rest of the English page is unchanged; `check:ui` checks that switching to Spanish and back leaves the page text identical. Re-compare: 0 computed-style differences; differing pixels only in the race bars (80 in `race-1280`, 20 in `race-390`), which are as wide as the measured medians; the unit tests were running at the same time.

**Recaptured again on Dec 2, 2026, for live editing.** The Inspector now says that a finished run's snapshots are history (the `inspector` state) and offers a live editor at a branch's latest step. The contrast pass also checks the live editor (on branch B before it runs): 1,031 text elements per width, 0 below AA in both themes. Noise floor: 0 computed-style differences, at most 28 differing pixels (`race-1280`).

**Recaptured again on Dec 2, 2026, for contrast.** The default theme's small `faint` text measured 3.89–4.12:1, below WCAG AA (4.5:1). Fixed with the smallest change that passes: the `faint` token is now `oklch(62% 0.016 286)` (between zinc-500 and zinc-400), the status in the selected branch tab inherits the tab's color (was 2.16:1), the Transcript timestamps and two placeholders use `faint` instead of `ghost` (now for disabled text only), and the guided demo's check badge is emerald-700 instead of 600 (white on it was 3.65:1). The contrast pass now also checks the whole page with every collapsible panel open, and it fails in both themes on any text below AA: 925 text elements per width, 0 below. Same changes add a read-only note in the Inspector's config block and a disabled state with its reason in the Fork editor. Noise floor of this baseline: 0 computed-style differences; 0 differing pixels in 13 regions, 36 in `race-1280`.

**Recaptured on Dec 2, 2026, on purpose.** The layout changed by design: Inspector, Memory, Image and Transcript became collapsible panels (closed by default), the page went from two columns to rows (Run beside Crash and recover, Fork full width, the four collapsible panels in a grid), the Fork panel gained the edit controls and the *Effect of your edit* panel, the Inspector lost its strategy editor, and "?" tooltips were added. The old baseline could not match any of that. The capture now opens every `<details>` before the `inspector` and `heatmap` states, and the `fork` state waits for the effect panel. Re-measured noise floor of the new baseline (`VISUAL_ONLY=1 npm run check:visual` right after capturing): 0 computed-style differences in all 14 regions; 0 differing pixels in 13 regions and 56 in `race-1280` (the race bars). The text below describes the first capture.

Captured by `npm run check:visual:baseline` before the role-token refactor (branch `theme-smalltalk`, from commit e91d026). For each state and width:

- `<state>-<width>.png`: element screenshot in headless Chrome, production build, reduced motion, no transitions, scrollbars hidden. Text containing digits is made transparent while capturing, because measured times differ on every run.
- `<state>-<width>.styles.json`: computed colors, borders, radii, shadows and fonts of every element in the region, keyed by DOM position.

States: `initial` (whole viewport at load), `run` (Run panel after a full run), `inspector` and `heatmap` (snapshot after step 6), `crash` (notifier), `race` (race results, n = 5), `fork` (both branches done). Widths: 1280 and 390 px.

`npm run check:visual` captures again and compares. It fails on any computed-style difference, or on more than 100 differing pixels in one image.

Noise floor, measured by capturing the unchanged code twice more: 0 computed-style differences in all 14 regions; differing pixels 0 in 12 regions, up to 22 in `initial-1280` (largest channel difference 1), up to 48 in `race-1280` (the race bars are as wide as the measured medians). The 100-pixel limit is set from that.
