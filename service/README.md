# TubeCurator sync for one person

All the devices on this server share one library. Anyone with one of the tokens can read and change that library. Use a separate service and database for another person.

You'll need Python 3.11 or later, uv, persistent storage and an HTTPS reverse proxy. Give the service a dedicated hostname. The extension accepts an origin such as `https://sync.example.org`, with no path. It won't follow redirects.

## Set up the service

From the service directory, install the locked dependencies and generate a different token for each device.

```sh
uv sync --locked --no-dev
uv run --no-dev python -c 'import json, secrets; print(json.dumps({d:secrets.token_urlsafe(32) for d in ["mac","pc"]}))'
```

Store the JSON output as the service's `TC_DEVICES` environment variable. Keep it out of source control and logs. Set `TC_DATABASE` to the full path of a writable SQLite file on persistent storage. If you omit it, the service uses `library.sqlite` in the working directory.

Run the service under a dedicated account with access to that file.

```sh
uv run --locked --no-dev uvicorn main:app --host 127.0.0.1 --port 8765
```

Proxy `/v1/` to that loopback address over a dedicated HTTPS site. Use a certificate Firefox trusts. Forward the Authorization header and query string. Disable caching and request body and header logging. Keep the database private and back it up. It contains the full change history, including removed rules and earlier values.

In TubeCurator's **Sync** tab, enter the HTTPS origin, one device ID (mac or pc in the example) and just that device's token. Firefox stores it in the profile. Use the other pair on the second computer. To revoke a device, remove its entry from the JSON and restart the service. To rotate a token, replace it on the server, restart and choose **Update token and access** on that computer.

## Optional server-side LLM summarization

To enable **Personal service LLM** in TubeCurator's Transcript dialog, configure an LLM provider on the server so API keys never enter Firefox:

- `TC_LLM_PROVIDER`: `openai`, `anthropic`, `gemini`, or `openai-compatible` (for Ollama, vLLM, OpenRouter, LM Studio, etc.)
- `TC_LLM_API_KEY`: provider API key (optional for local `openai-compatible` servers such as Ollama)
- `TC_LLM_MODEL`: model name (defaults: `gpt-4o-mini`, `claude-3-5-haiku-latest`, `gemini-2.0-flash`, `llama3.2`)
- `TC_LLM_BASE_URL`: base URL override (required for `openai-compatible`, e.g. `http://127.0.0.1:11434/v1`)
- `TC_LLM_TIMEOUT`: upstream timeout in seconds (default `60`)

The service exposes `GET /v1/summarize/config` (provider/model status only, never credentials) and `POST /v1/summarize` using the same per-device Bearer token. Raw transcript text is processed in memory and discarded after each request.

## Test locally

Install the extension dependencies and build it first. From this directory run

```sh
uv run --locked pytest -qs
TC_FIREFOX=1 uv run --locked pytest -qs
```

The first command exercises the service and the extension sync code with two isolated IndexedDB instances. The second also needs Firefox, geckodriver and OpenSSL. It starts a temporary HTTPS service on loopback and allows its self-signed certificate in two disposable Firefox profiles. Both tests use temporary databases and test tokens.
