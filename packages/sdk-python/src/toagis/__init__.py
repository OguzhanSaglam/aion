"""Toagis XV SDK: reports agent runs as OpenTelemetry spans. Prompts, responses and payloads are never recorded."""
from __future__ import annotations

import os
import socket
import time
import uuid
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager

from opentelemetry import context as otel_context
from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor, SpanExportResult
from opentelemetry.trace import Span, Status, StatusCode

__all__ = ["Call", "Run", "flush", "init", "run", "use"]
__version__ = "0.1.0"

_ENV_RESOURCE = {
    "k8s.pod.uid": "K8S_POD_UID", "k8s.pod.name": "K8S_POD_NAME", "k8s.namespace.name": "K8S_NAMESPACE_NAME",
    "k8s.node.name": "K8S_NODE_NAME", "container.id": "CONTAINER_ID",
}
_provider: TracerProvider | None = None
_exporter: _Exporter | None = None
_CURRENT = otel_context.create_key("toagis-run")


class _Exporter(OTLPSpanExporter):
    """Remembers a failed delivery. The batch processor drops the result, so flush() could not tell otherwise."""

    failed = False

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        result = super().export(spans)
        if result is not SpanExportResult.SUCCESS:
            self.failed = True
        return result


def _where() -> dict[str, str]:
    """Where this process runs, from the downward API if it is set up and from the container otherwise."""
    found = {k: os.environ[v] for k, v in _ENV_RESOURCE.items() if os.environ.get(v)}
    if not os.environ.get("KUBERNETES_SERVICE_HOST"):
        return {"host.name": socket.gethostname(), **found}
    # A pod's host name is its pod name unless spec.hostname overrides it.
    found.setdefault("k8s.pod.name", socket.gethostname())
    if "k8s.namespace.name" not in found:
        try:
            with open("/var/run/secrets/kubernetes.io/serviceaccount/namespace", encoding="utf-8") as f:
                found["k8s.namespace.name"] = f.read().strip()
        except OSError:
            pass
    return found


def init(endpoint: str, token: str, service: str = "agent", resource: Mapping[str, str] | None = None) -> None:
    """Sends spans to a Toagis XV server or to an OpenTelemetry Collector in front of it."""
    if token and endpoint.startswith("http://") and not any(h in endpoint for h in ("localhost", "127.0.0.1", ".svc")):
        import warnings
        warnings.warn("The ingest token is sent over plain http. Use https.", stacklevel=2)
    attributes = {"service.name": service, **_where(), **(resource or {})}
    provider = TracerProvider(resource=Resource.create(attributes))
    exporter = _Exporter(endpoint=f"{endpoint.rstrip('/')}/v1/traces", headers={"Authorization": f"Bearer {token}"})
    # Short delay, so a run shows up while it is still in progress.
    provider.add_span_processor(BatchSpanProcessor(exporter, schedule_delay_millis=2000))
    use(provider)
    global _exporter
    _exporter = exporter


def use(provider: TracerProvider) -> None:
    """Uses a tracer provider you have already configured."""
    global _provider, _exporter
    _provider, _exporter = provider, None


def flush(timeout_seconds: float = 10) -> bool:
    """Sends what is buffered. Call it before a short-lived process exits abruptly.

    Returns False if anything since the last call could not be delivered. The reason is in the "opentelemetry" log.
    """
    if _provider is None:
        return True
    done = _provider.force_flush(int(timeout_seconds * 1000))
    if _exporter is None:
        return done
    lost, _exporter.failed = _exporter.failed, False
    return done and not lost


def _tracer() -> trace.Tracer:
    if _provider is None:
        raise RuntimeError("Call toagis.init(...) or toagis.use(...) first")
    return _provider.get_tracer("toagis-sdk-python", __version__)


def _fail(span: Span, error: BaseException) -> None:
    span.set_attribute("error.type", type(error).__name__)
    span.set_status(Status(StatusCode.ERROR, str(error)[:500]))


class Call:
    """A model or tool call in progress."""

    def __init__(self, span: Span) -> None:
        self._span = span
        self._started = time.monotonic()

    def usage(self, input_tokens: int | None = None, output_tokens: int | None = None) -> None:
        if input_tokens is not None:
            self._span.set_attribute("gen_ai.usage.input_tokens", int(input_tokens))
        if output_tokens is not None:
            self._span.set_attribute("gen_ai.usage.output_tokens", int(output_tokens))

    def first_token(self) -> None:
        """Call when the first streamed token arrives."""
        self._span.set_attribute("gen_ai.response.time_to_first_chunk", time.monotonic() - self._started)

    def queue_wait(self, seconds: float) -> None:
        """Time the server reports the request spent waiting, if it tells you."""
        self._span.set_attribute("toagis.model.queue_wait_ms", max(0.0, seconds * 1000))


class Run:
    def __init__(self, span: Span, run_id: str, identity: dict[str, str]) -> None:
        self.id = run_id
        self._span = span
        self._identity = identity

    @contextmanager
    def _child(self, name: str, attributes: Mapping[str, str | int | float]) -> Iterator[Span]:
        with _tracer().start_as_current_span(name, attributes={**self._identity, **attributes}, record_exception=False, set_status_on_exception=False) as span:
            try:
                yield span
            except BaseException as error:
                _fail(span, error)
                raise

    @contextmanager
    def step(self, name: str) -> Iterator[None]:
        with self._child("agent.step", {"toagis.step.name": name}):
            yield

    @contextmanager
    def model_call(self, provider: str, model: str, endpoint: str | None = None, port: int | None = None) -> Iterator[Call]:
        attributes: dict[str, str | int | float] = {"gen_ai.operation.name": "chat", "gen_ai.provider.name": provider, "gen_ai.request.model": model}
        if endpoint:
            attributes["server.address"] = endpoint
        if port:
            attributes["server.port"] = port
        with self._child("gen_ai.request", attributes) as span:
            yield Call(span)

    @contextmanager
    def tool_call(self, name: str) -> Iterator[Call]:
        with self._child("agent.tool.call", {"gen_ai.tool.name": name}) as span:
            yield Call(span)

    @contextmanager
    def mcp_call(self, server: str, tool: str, endpoint: str | None = None, port: int | None = None) -> Iterator[Call]:
        attributes: dict[str, str | int | float] = {"mcp.method.name": "tools/call", "toagis.mcp.server": server, "gen_ai.tool.name": tool}
        if endpoint:
            attributes["server.address"] = endpoint
        if port:
            attributes["server.port"] = port
        with self._child("mcp.call", attributes) as span:
            yield Call(span)

    def retry_wait(self, seconds: float, attempt: int) -> None:
        """Sleeps before a retry and records the wait as back-off, not as unexplained time."""
        with self._child("agent.retry", {"toagis.retry.attempt": attempt}):
            time.sleep(seconds)

    @contextmanager
    def delegate(self, agent: str, version: str | None = None) -> Iterator[Run]:
        """Hands work to another agent in this process. It becomes a child run."""
        with self._child("agent.handoff", {"toagis.handoff.target": agent}):
            with run(agent=agent, version=version) as child:
                yield child

    def headers(self) -> dict[str, str]:
        """Headers that carry this run to another service, so its run is linked as a child."""
        from opentelemetry.propagate import inject
        carrier: dict[str, str] = {"x-toagis-parent-run": self.id}
        inject(carrier)
        return carrier

    def cancel(self) -> None:
        self._span.set_attribute("toagis.outcome", "cancelled")


@contextmanager
def run(agent: str, version: str | None = None, run_id: str | None = None, name: str | None = None, parent_run_id: str | None = None) -> Iterator[Run]:
    """One execution of an agent. Leaving the block ends the run; an exception marks it failed."""
    parent = otel_context.get_value(_CURRENT)
    parent_id = parent_run_id or (parent.id if isinstance(parent, Run) else None)
    ident = run_id or f"run-{uuid.uuid4().hex[:16]}"
    identity = {"toagis.run.id": ident, "toagis.agent.id": agent, "toagis.agent.name": name or agent}
    if version:
        identity["toagis.agent.version"] = version
    attributes = {**identity, "gen_ai.operation.name": "invoke_agent", **({"toagis.parent_run.id": parent_id} if parent_id else {})}
    tracer = _tracer()
    with tracer.start_as_current_span("agent.run", attributes=attributes, record_exception=False, set_status_on_exception=False) as span:
        # A span is only sent when it ends. This one ends at once and announces the run.
        tracer.start_span("agent.run.started", attributes={**identity, "toagis.run.status": "running"}).end()
        current = Run(span, ident, identity)
        token = otel_context.attach(otel_context.set_value(_CURRENT, current))
        try:
            yield current
        except BaseException as error:
            _fail(span, error)
            span.set_attribute("toagis.outcome", "cancelled" if isinstance(error, (KeyboardInterrupt, GeneratorExit)) else "failed")
            raise
        else:
            if "toagis.outcome" not in (getattr(span, "attributes", None) or {}):
                span.set_attribute("toagis.outcome", "success")
        finally:
            otel_context.detach(token)
