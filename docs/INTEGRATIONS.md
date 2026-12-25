# Integrations

Each adapter carries a manifest with its permissions, data and limits. The console shows it under **Integrations**. All collection is read-only.

| Source | Reads | Names checked against |
|---|---|---|
| OpenTelemetry | OTLP/HTTP traces and logs, protobuf and JSON | opentelemetry-proto `0373fe8`; GenAI conventions `56cac97`, both December 2026 |
| Kubernetes | `list` on nodes, pods, services, replicasets | core/v1 and apps/v1 |
| node_exporter | `node_cpu_seconds_total`, `node_memory_*`, `node_filesystem_*`, `node_network_*`, `node_uname_info` | Default collectors |
| cAdvisor | `container_cpu_usage_seconds_total`, `container_memory_working_set_bytes`, `container_network_receive_bytes_total` | Kubelet defaults |
| NVIDIA DCGM exporter | `DCGM_FI_DEV_GPU_UTIL`, `_FB_USED`, `_FB_FREE`, `_GPU_TEMP`, `_POWER_USAGE` | NVIDIA's documentation. Its newest reference also lists alternative names; check your exporter's `/metrics` if GPUs stay empty |
| vLLM | `vllm:num_requests_waiting`, `num_requests_running`, `kv_cache_usage_perc`, `time_to_first_token_seconds`, `generation_tokens_total` | vLLM documentation, versions 0.12 to 0.33 |

Not included yet: Windows, VMware, Nutanix, AMD GPUs, TGI, Ollama, database exporters.

## How spans become runs

| Toagis XV | Recognized from |
|---|---|
| Run | `agent.run`, or `gen_ai.operation.name` = `invoke_agent`, `invoke_workflow` |
| Model call | `gen_ai.request`, or `chat`, `generate_content`, `text_completion`, `embeddings`, `realtime_inference` |
| Tool call | `agent.tool.call`, or `execute_tool` |
| MCP call | `mcp.call`, or any span with `mcp.method.name` |
| Step, handoff, retry, memory, guardrail | `agent.step`, `agent.handoff`, `agent.retry`, `agent.memory.retrieve`, `agent.guardrail.evaluate` |

The mapping is in one file, `adapters/opentelemetry/src/normalize.ts`. Queue wait has no upstream convention; Toagis XV reads `toagis.model.queue_wait_ms`.

## How certain a link is

| Line in the console | Meaning |
|---|---|
| Solid | The source reported it: a pod UID in the trace, a pod's node in the Kubernetes API |
| Dashed | Derived by an exact match: a service's DNS name, equal host names |
| Dotted | A candidate. Several resources match and none was picked |

## Webhooks

A JSON body with `event`, `at`, `organization`, `incident` and `url`. To verify `X-Toagis-Signature: t=<seconds>,v1=<hex>`, compute HMAC-SHA256 of `<t>.<raw body>` with the signing key, compare in constant time and refuse old timestamps. `X-Toagis-Delivery` is the same for every retry of one message.
