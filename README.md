# LlamaFiles Provider Extension

A pi extension that manages llamafile model servers. Each llamafile is a self-contained executable that runs its own OpenAI-compatible API server on `localhost:8080`. Since only one llamafile can run on a given port at a time, this extension handles starting and stopping processes when you switch models.

## Features

- **Automatic process management** — starts the llamafile when you select a model via `/model`
- **Stops old process on switch** — only one server runs at a time on port 8080
- **Health checks** — verifies the server is responsive before reporting ready
- **Cleanup on exit** — stops the process on `session_shutdown`
- **Status command** — `/llamafiles` shows what's running

## Installation

Copy the extension to your pi extensions directory:

```bash
cp -r ~/pi-extensions/llamafiles ~/.pi/extensions/llamafiles
```

It will be auto-discovered on next pi startup (or use `/reload`).

## Configuration

Define your llamafile models in `~/.pi/agent/models.json`:

```json
{
  "providers": {
    "llamafiles": {
      "baseUrl": "http://localhost:8080/v1",
      "api": "openai-completions",
      "apiKey": "whatever",
      "models": [
        {
          "id": "Qwen3.5-27B-Q5_K_S",
          "name": "Qwen3.5-27B",
          "command": "/path/to/Qwen3.5-27B-Q5_K_S.llamafile",
          "args": ["--server", "--jinja"],
          "reasoning": true,
          "input": ["text"],
          "contextWindow": 262144,
          "maxTokens": 8192
        },
        {
          "id": "gemma-4-26B-A4B",
          "name": "gemma-4-26B-A4B",
          "command": "/path/to/llamafile",
          "args": ["-m", "/path/to/model.gguf", "--server", "--jinja"],
          "reasoning": true,
          "input": ["text", "image"],
          "contextWindow": 262144,
          "maxTokens": 8192
        }
      ]
    }
  }
}
```

### Model fields

| Field | Required | Default | Description |
|-------|----------|---------|-------------|
| `id` | Yes | — | Unique model identifier |
| `name` | No | `id` | Display name |
| `command` | Yes | — | Path to llamafile executable (or `llamafile` binary) |
| `args` | No | `[]` | Arguments (e.g., `["--server", "--jinja"]` or `["-m", "model.gguf", "--server"]`) |
| `reasoning` | No | `false` | Model supports extended thinking |
| `input` | No | `["text"]` | `["text"]` or `["text", "image"]` |
| `contextWindow` | No | `131072` | Context window in tokens |
| `maxTokens` | No | `8192` | Max output tokens |

## Usage

1. Start pi (the extension loads automatically from `~/.pi/extensions/llamafiles`)
2. Use `/model` and select a llamafile model
3. The extension starts the server, waits for it to be ready, then you can chat

Switch models with `/model` — the old process is stopped and the new one started.

Check status with `/llamafiles`.

## Troubleshooting

### Model not starting

Ensure the executable is runnable:

```bash
chmod +x /path/to/model.llamafile
# Test manually:
/path/to/model.llamafile --server --jinja &
curl http://localhost:8080/v1/models
```

### Port 8080 already in use

Kill the existing process:

```bash
kill $(lsof -t -i:8080)
```

### Manual cleanup after crash

```bash
pkill -f llamafile
```
