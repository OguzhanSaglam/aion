import pytest
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

import toagis


@pytest.fixture
def spans():
    memory = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(memory))
    toagis.use(provider)
    return lambda: {s.name: s for s in memory.get_finished_spans()}


def test_records_run_calls_and_usage(spans):
    with toagis.run(agent="a", version="1") as run:
        assert list(spans()) == ["agent.run.started"]  # Visible before the run ends.
        with run.model_call(provider="p", model="m", endpoint="llm.svc", port=80) as call:
            call.usage(input_tokens=10, output_tokens=2)
            call.first_token()
        with run.tool_call("search"):
            pass
    s = spans()
    assert s["agent.run"].attributes["toagis.outcome"] == "success"
    assert s["gen_ai.request"].attributes["gen_ai.usage.input_tokens"] == 10
    assert s["gen_ai.request"].attributes["toagis.run.id"] == run.id
    assert s["gen_ai.request"].parent.span_id == s["agent.run"].context.span_id


def test_failure_is_recorded_and_raised(spans):
    with pytest.raises(TimeoutError), toagis.run(agent="a") as run, run.tool_call("slow"):
        raise TimeoutError("too slow")
    s = spans()
    assert s["agent.run"].attributes["toagis.outcome"] == "failed"
    assert s["agent.tool.call"].attributes["error.type"] == "TimeoutError"
    assert s["agent.run"].status.description == "too slow"


def test_delegation_and_cancel(spans):
    with toagis.run(agent="boss") as boss, boss.delegate(agent="helper") as child:
        child.cancel()
    s = spans()
    assert {x.attributes.get("toagis.parent_run.id") for x in s.values() if x.name == "agent.run"} <= {None, boss.id}
    assert "x-toagis-parent-run" in boss.headers()


def test_needs_init():
    toagis.use(None)
    with pytest.raises(RuntimeError, match="toagis.init"), toagis.run(agent="a"):
        pass


def test_flush_reports_what_could_not_be_delivered():
    import threading
    from http.server import BaseHTTPRequestHandler, HTTPServer

    answers = [401, 200]

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            self.rfile.read(int(self.headers["content-length"]))
            self.send_response(answers.pop(0))
            self.end_headers()

        def log_message(self, *_):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    toagis.init(endpoint=f"http://127.0.0.1:{server.server_port}", token="t")
    for expected in (False, True):
        toagis._tracer().start_span("x").end()
        assert toagis.flush() is expected
    server.shutdown()
