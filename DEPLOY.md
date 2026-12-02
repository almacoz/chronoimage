# Deploying ChronoImage to Vercel

The site is a static Vite build (`web/dist`) plus one serverless function (`api/llm.ts`). The app works fully without the function: it starts in **Recorded** mode with Live off, and Recorded needs no key and no network beyond the static files. The function only matters if you want Live mode.

## 1. Create the project

1. In Vercel: **Add New… → Project → Import** the GitHub repository.
2. **Root Directory:** the repository root (leave it as `./`). Do not pick `web/`: the function lives in `/api` at the root.
3. **Framework Preset:** Other. `vercel.json` sets everything else:
   - install: `cd web && npm ci`
   - build: `cd web && npm run build`
   - output: `web/dist`
   - function: `api/llm.ts`, `maxDuration` 30 s
   - headers: `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Cache-Control: no-store` on `/api/*`
4. **Node.js version** (Settings → General): 24.x. The project was built and tested with Node v24.18.0.

## 2. Environment variables

Settings → Environment Variables. Names are exact; values are never committed.

| Name | Required | Value |
|---|---|---|
| `LLM_API_KEY` | for Live | Your OpenRouter key. Mark it **Sensitive**. Production only. |
| `LLM_MODEL` | for Live | `qwen/qwen3.8-flash` (the model the fixtures were recorded with) |
| `LLM_BASE_URL` | no | Defaults to `https://openrouter.ai/api/v1`. Must be https. |
| `LLM_DISABLED` | no | Kill switch. Any value except empty, `0`, `false`, `no`, `off` turns Live off (for example `1`). |

Recommended: do **not** give Preview deployments the key (or set `LLM_DISABLED=1` for Preview), so only Production can spend.

Vercel applies environment changes to new deployments only: after changing a variable, **Redeploy** the latest production deployment.

## 3. Spend control (account side)

- On OpenRouter, give this key a **credit limit**. That is the real cap: when it is reached the provider answers 402, the proxy reports `upstream_credit_limit`, and the app falls back to Recorded and disables its Live toggle for the session.
- On OpenRouter → Settings → Privacy, disallow providers that may train on prompts.
- To stop Live at once: set `LLM_DISABLED=1` and redeploy.

What the proxy enforces in code (`api/llm.ts`): POST with `Content-Type: application/json` only; no cross-origin `Origin` or `Sec-Fetch-Site` (and no CORS headers are ever sent); body at most 2 KiB; the prompt must match the agent's own template (`PROMPT_PATTERN`, two fixed prefixes, 1–10 lowercase terms of 3–31 letters, fixed suffix); `max_tokens` 128; reasoning disabled; upstream error bodies are never echoed; replies are scrubbed of the key.

## 4. Verify the deployment

Replace `$URL` with the production URL.

```bash
# Live status (no upstream call): {"live":true,"code":null}, or code "disabled" / "not_configured"
curl -s $URL/api/llm

# One allowed prompt (spends one small call): 200 with text, model, provider, usage, cost
curl -s -X POST $URL/api/llm -H 'content-type: application/json' \
  -d '{"prompt":"Segment analysis. Key terms: creator, elizabeth, revenge. Describe theme in max 25 words."}'

# Anything else is refused without an upstream call
curl -s -X POST $URL/api/llm -H 'content-type: application/json' -d '{"prompt":"Write a poem"}'          # 400 prompt_not_allowed
curl -s -X POST $URL/api/llm -H 'content-type: application/json' -H 'origin: https://example.com' \
  -d '{"prompt":"Segment analysis. Key terms: man. Describe theme in max 25 words."}'                     # 403 origin_not_allowed
```

Then open `$URL` in a clean browser profile (or a private window):

1. The header shows **RECORDED**; Live is off.
2. **Crash and recover → Run to 9 and crash → Race all three**: every row reports `5/5 match`.
3. **Fork at step 6 → Run both branches** (B gets strategy 1 by default): both reach the final answer, and the *Effect of your edit* panel says **Yes** on the control check.
4. Turn **Live LLM** on only if you want to spend credit; the run label becomes LIVE only if every answer in the run came from the provider.

## 5. Availability through the judging period

The Official Rules require the project to stay available free of charge through January 29, 2027. Recorded mode depends only on the static files (`web/dist`, including `agent.wasm` and `fixtures/recorded.json`), so the site keeps working even if the key is removed, the credit runs out, or `LLM_DISABLED` is set.
