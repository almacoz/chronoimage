# Visual baseline (default theme)

Captured by `npm run check:visual:baseline` before the role-token refactor (branch `theme-smalltalk`, from commit e91d026). For each state and width:

- `<state>-<width>.png`: element screenshot in headless Chrome, production build, reduced motion, no transitions, scrollbars hidden. Text containing digits is made transparent while capturing, because measured times differ on every run.
- `<state>-<width>.styles.json`: computed colors, borders, radii, shadows and fonts of every element in the region, keyed by DOM position.

States: `initial` (whole viewport at load), `run` (Run panel after a full run), `inspector` and `heatmap` (snapshot after step 6), `crash` (notifier), `race` (race results, n = 5), `fork` (both branches done). Widths: 1280 and 390 px.

`npm run check:visual` captures again and compares. It fails on any computed-style difference, or on more than 100 differing pixels in one image.

Noise floor, measured by capturing the unchanged code twice more: 0 computed-style differences in all 14 regions; differing pixels 0 in 12 regions, up to 22 in `initial-1280` (largest channel difference 1), up to 48 in `race-1280` (the race bars are as wide as the measured medians). The 100-pixel limit is set from that.
