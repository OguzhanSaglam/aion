# Toagis XV SDK for Python

Reports agent runs, model calls and tool calls as OpenTelemetry spans. It never records prompts,
responses or tool payloads.

```python
import toagis

toagis.init(endpoint="https://toagis.example.com", token="toagis_ingest_...")

with toagis.run(agent="researcher", version="2.3.0") as run:
    with run.step("plan"):
        with run.model_call(provider="openai", model="gpt-4o", endpoint="api.openai.com") as call:
            response = client.chat.completions.create(...)
            call.usage(input_tokens=response.usage.prompt_tokens, output_tokens=response.usage.completion_tokens)
    with run.tool_call("search"):
        search(...)
    with run.delegate(agent="reviewer") as child:
        ...
```

- An exception inside a block marks that call and its run as failed, records the exception type and
  message, and is raised again.
- The run appears in Toagis XV as soon as it starts, not only when it ends.
- If Toagis XV cannot be reached, spans are dropped after the exporter's retries. Your agent is not slowed
  down and gets no error.
- The SDK reports the host name, or in Kubernetes the pod name and namespace. For an exact match, also set
  `K8S_POD_UID` from the downward API. See `docs/INSTALL.md`.
- Already using OpenTelemetry? Call `toagis.use(tracer_provider)` instead of `toagis.init(...)`.
