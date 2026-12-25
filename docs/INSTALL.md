# Installing AION

## One machine, with Docker

**You need:** a Linux machine with 2 CPU cores, 4 GB of memory and Docker with Compose; a domain whose A record points to it; ports 80 and 443 open. Caddy obtains the TLS certificate.

```sh
cd deploy/docker-compose
./install.sh aion.example.com
```

Open the address, enter the setup token that the script prints, and create your organization. The token works once.

Keep a copy of `deploy/docker-compose/.env` outside the machine. `AION_SECRET_KEY` in it encrypts stored credentials; if it is lost, connections and notification channels have to be entered again.

To try AION on your own computer, run `./install.sh localhost`. The browser warns about the certificate because Caddy signs it itself.

## Kubernetes, with Helm

**You need:** PostgreSQL 16, an ingress controller with TLS, and a registry for the image.

```sh
docker build -t registry.example.com/aion:0.1.0 . && docker push registry.example.com/aion:0.1.0

kubectl create namespace aion
kubectl -n aion create secret generic aion \
  --from-literal=AION_DATABASE_URL='postgres://aion:PASSWORD@postgres.example:5432/aion?sslmode=verify-full' \
  --from-literal=AION_SECRET_KEY="$(openssl rand -hex 32)" \
  --from-literal=AION_SETUP_TOKEN="$(openssl rand -hex 16)"

helm install aion deploy/helm/aion -n aion \
  --set image.repository=registry.example.com/aion --set image.tag=0.1.0 \
  --set publicUrl=https://aion.example.com \
  --set ingress.host=aion.example.com --set ingress.tlsSecret=aion-tls
```

The database user must own the database and have `CREATEROLE`: the first migration creates `aion_app`, the restricted role that queries run under.

## Settings

| Variable | Meaning |
|---|---|
| `AION_DATABASE_URL` | PostgreSQL address. Required. |
| `AION_SECRET_KEY` | At least 32 characters, the same for API and worker. Required. |
| `AION_PUBLIC_URL` | Address people open. Must be https in production. |
| `AION_ALLOW_HTTP` | `true` permits plain http. Only for a trusted private network. |
| `AION_SETUP_TOKEN` | Setup token. If unset, one is generated and logged on each start until setup is done. |
| `AION_AUTH_MODE` | `local` (passwords, default) or `oidc`. |
| `AION_OIDC_ISSUER`, `AION_OIDC_CLIENT_ID`, `AION_OIDC_CLIENT_SECRET` | Identity provider. Redirect address: `<public URL>/auth/callback`. |
| `AION_OIDC_AUDIENCE` | Audience of access tokens that API clients send. Defaults to the client ID. |
| `AION_TRUST_PROXY` | Address or range of the reverse proxy, for example `10.0.0.0/8` or `uniquelocal`. |
| `AION_MIGRATE_ON_START` | `true` applies migrations when the API starts. |
| `AION_EMBEDDED_WORKER` | `true` runs the worker inside the API process. |
| `AION_METRICS_PORT` | Serves AION's own metrics on this port at `/metrics`. Keep it private. |
| `AION_CONFIG_FILE` | JSON file with connections, if you manage them as code. See below. |
| `AION_DB_POOL`, `AION_LOG_LEVEL`, `HOST`, `PORT` | Database connections (10), log level (`info`), listen address. |

## Connecting your agents

Create an ingest token under **Settings, Projects and tokens**. **Get started** shows ready-made code with your address filled in.

- **Python:** `pip install https://aion.example.com/sdk/aion_agent_sdk-0.1.0.tar.gz`
- **TypeScript:** `npm install https://aion.example.com/sdk/aion-sdk.tgz`
- **Anything with OpenTelemetry:** send OTLP/HTTP to `https://aion.example.com` with `Authorization: Bearer <token>`. For gRPC or buffering, put a Collector in front; `deploy/otel-collector/config.yaml` is a starting point.

### So that a run can be tied to its pod

Without this, AION falls back to the pod name, and says so when more than one pod matches.

```yaml
env:
  - { name: K8S_POD_UID,        valueFrom: { fieldRef: { fieldPath: metadata.uid } } }
  - { name: K8S_POD_NAME,       valueFrom: { fieldRef: { fieldPath: metadata.name } } }
  - { name: K8S_NAMESPACE_NAME, valueFrom: { fieldRef: { fieldPath: metadata.namespace } } }
  - { name: K8S_NODE_NAME,      valueFrom: { fieldRef: { fieldPath: spec.nodeName } } }
```

The Python SDK reads these by itself. In TypeScript, pass `kubernetesResource()` from `@aion/sdk` to your provider's resource. With plain OpenTelemetry, set `OTEL_RESOURCE_ATTRIBUTES=k8s.pod.uid=$(K8S_POD_UID),…`.

## Connecting a Kubernetes cluster

```sh
kubectl apply -f deploy/kubernetes/reader.yaml
kubectl -n aion-reader get secret aion-reader-token -o jsonpath='{.data.token}'  | base64 -d; echo
kubectl -n aion-reader get secret aion-reader-token -o jsonpath='{.data.ca\.crt}' | base64 -d
```

Under **Settings, Connections**, add Kubernetes with the API server address, a short cluster name, the token and the certificate. The account can list nodes, pods, services and replica sets, and nothing else.

## Connecting Prometheus

Add the server address under **Settings, Connections** and use the same cluster name as above. AION reads node_exporter, cAdvisor, vLLM and, if you turn it on, the NVIDIA DCGM exporter. Run the DCGM exporter with `--kubernetes`, or GPUs cannot be linked to pods.

## Connections as code

With `AION_CONFIG_FILE`, connections come from a file and the console shows them as fixed. This is also where the optional language model for investigations is configured.

```json
{ "tenants": { "my-organization": {
  "kubernetes": [{ "cluster": "prod", "api_server": "https://10.0.0.1:6443", "token_file": "/run/secrets/k8s-token", "ca_file": "/run/secrets/k8s-ca" }],
  "prometheus": { "url": "http://prometheus.monitoring.svc:9090", "bearer_token_file": "/run/secrets/prom-token" },
  "linux": { "cluster": "prod" },
  "nvidia_gpu": { "cluster": "prod" },
  "investigator": { "base_url": "http://vllm.internal:8000/v1", "model": "my-model", "api_key_env": "AION_LLM_KEY" }
} } }
```

The model gets the redacted evidence of one investigation and can only reword and reorder it. Evidence leaves AION for that address, so use a model you host if that matters to you.
