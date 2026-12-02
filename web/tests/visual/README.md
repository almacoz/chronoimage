# Visual baseline (default theme)

**Recaptured on Dec 2, 2026, on purpose.** The layout changed by design: Inspector, Memory, Image and Transcript became collapsible panels (closed by default), the page went from two columns to rows (Run beside Crash and recover, Fork full width, the four collapsible panels in a grid), the Fork panel gained the edit controls and the *Effect of your edit* panel, the Inspector lost its strategy editor, and "?" tooltips were added. The old baseline could not match any of that. The capture now opens every `<details>` before the `inspector` and `heatmap` states, and the `fork` state waits for the effect panel. Re-measured noise floor of the new baseline (`VISUAL_ONLY=1 npm run check:visual` right after capturing): 0 computed-style differences in all 14 regions; 0 differing pixels in 13 regions and 56 in `race-1280` (the race bars). The text below describes the first capture.

Captured by `npm run check:visual:baseline` before the role-token refactor (branch `theme-smalltalk`, from commit e91d026). For each state and width:

- `<state>-<width>.png`: element screenshot in headless Chrome, production build, reduced motion, no transitions, scrollbars hidden. Text containing digits is made transparent while capturing, because measured times differ on every run.
- `<state>-<width>.styles.json`: computed colors, borders, radii, shadows and fonts of every element in the region, keyed by DOM position.

States: `initial` (whole viewport at load), `run` (Run panel after a full run), `inspector` and `heatmap` (snapshot after step 6), `crash` (notifier), `race` (race results, n = 5), `fork` (both branches done). Widths: 1280 and 390 px.

`npm run check:visual` captures again and compares. It fails on any computed-style difference, or on more than 100 differing pixels in one image.

Noise floor, measured by capturing the unchanged code twice more: 0 computed-style differences in all 14 regions; differing pixels 0 in 12 regions, up to 22 in `initial-1280` (largest channel difference 1), up to 48 in `race-1280` (the race bars are as wide as the measured medians). The 100-pixel limit is set from that.
