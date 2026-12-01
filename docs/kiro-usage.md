# How ChronoImage was built with Kiro (living log)

Add dated notes while building. This becomes the write-up. Be specific and honest, including what did not work.

## IDE / CLI / Web / Crew
- Which surfaces were used and how they differed:
  - **Dec 1, 2026:** Using Kiro IDE for the entire build. Starting with Task 1 (scaffold).

## Specs
- How the spec was structured, what changed between the first draft and the final, spec-driven versus vibe coding:
  - **Dec 1, 2026:** Specs are in `.kiro/specs/chronoimage/` (requirements.md, design.md, tasks.md). Product brief and steering guides in `.kiro/steering/`. Working strictly spec-driven per the hard rules: no hardcoded metrics, no scope creep, stop at decision points.

## Steering
- Which steering files made the biggest difference (product, tech, determinism-and-honesty) and an example of Kiro obeying them:
  - **Dec 1, 2026:** Read determinism-and-honesty.md and tech.md. These define the integer-only arithmetic rule, the "no fake numbers" principle, and the stack (Rust no_std, Vite + React + TS, Comlink, Vitest + fast-check).

## Hooks
- Hook A / Hook B: what they automated and what they caught:
  - (To be added in Task 23)

## Property-based testing
- Properties written, bugs found that unit tests would likely have missed:
  - **Dec 1, 2026:** Set up Vitest + fast-check. Placeholder test confirms the setup works. Real properties (restore equivalence, fork isolation, image round trip, replay divergence detection) will be written in tasks 4, 15, and 17.

## MCP / powers / custom agents
- What was enabled, what it made possible:
  - (To be added if used in Task 24)

## Surprises
- Moments where Kiro surprised us (good or bad):
  - **Dec 1, 2026:** Kiro created the Vite project structure seamlessly. The npm install hung briefly but completed. Tailwind 4.3.5 was installed (newer than expected), which required @tailwindcss/postcss instead of the old postcss plugin. Adjusted and build succeeded on second attempt. Fast-check integration worked immediately.

