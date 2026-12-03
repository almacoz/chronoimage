---
inclusion: always
---
# Product: ChronoImage

## What it is
A web portal that shows a WebAssembly AI agent whose complete live state can be frozen between steps, restored, inspected, forked and moved to another browser window. It revives the idea behind Smalltalk-80's persistent image for a 2026 problem: an autonomous agent dies at step N and today you either start over or hand-write serialization.

## Audience
Developers building stateful agents (analysis, indexing, simulation) who lose compute time and LLM tokens when a run fails late.

## The story the app must tell (3 minutes)
1. An agent runs a multi-step job (real compute plus real LLM calls).
2. It crashes at step N.
3. Three recoveries race: cold restart, journal replay, ChronoImage restore. Measured time and tokens are shown.
4. Fork two strategies from one snapshot; the heatmap shows shared versus diverged memory.
5. Download the image, drop it into a clean window, the agent resumes.

## Scope rules
- Keep it simple and focused. One agent, one effect kind (`llm`), one page.
- A polished, intuitive interface matters as much as the engine.
- Anything not serving the story above is out of scope.
- All submission-facing text (UI, README, video narration or subtitles, descriptions) is in English.
- The UI has an opt-in Spanish translation (header control ENG/ESP, English by default). It translates the interface only: the agent's terms, questions, LLM answers, hashes, numbers and typed error names are never translated. Submission material stays in English.

## Tone and visuals
Dark, calm, slightly spooky (Kiroween). Clear typography, generous spacing, motion only where it explains something (heatmap updates, branch split).
- The modern dark theme is the default and the one the story is told in.
- One opt-in homage theme is allowed (`?theme=smalltalk` or the header toggle): a nod to the 1-bit Smalltalk-80 look, original CSS only. It must not change behavior, and it meets the same accessibility checks (WCAG AA contrast, meaning never by color alone).
- No third-party logos, screenshots, fonts or trademarks, in either theme or in any submission material.

## Honesty
Every number shown is measured or derived from recorded real values and labeled as such. See `determinism-and-honesty.md`.
