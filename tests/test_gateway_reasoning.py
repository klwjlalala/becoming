import io
import json
import os
import unittest
from urllib.error import HTTPError
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from server.app import Completion, Message, llm, llm_stream


class _FakeResponse:
    def __init__(self, payload: bytes, content_type: str = "application/json"):
        self._buf = io.BytesIO(payload)
        self._content_type = content_type
        self.headers = self

    def get_content_type(self) -> str:
        return self._content_type

    def read(self, size: int = -1) -> bytes:
        return self._buf.read(size)

    def readline(self) -> bytes:
        return self._buf.readline()

    def close(self) -> None:
        self._buf.close()

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self.close()
        return False


class GatewayReasoningTests(unittest.TestCase):
    def _env(self):
        return {
            "BECOMING_BASE_URL": "https://api.example.com/v1",
            "BECOMING_API_KEY": "test-key",
            "BECOMING_MODEL": "gpt-test",
        }

    def test_completion_rejects_invalid_reasoning_effort(self):
        with self.assertRaises(ValidationError):
            Completion(messages=[Message(role="user", content="hi")], reasoning_effort="extreme")

    def test_complete_forwards_reasoning_effort_and_returns_reasoning(self):
        seen_bodies = []

        class FakeOpener:
            def open(self, req, timeout=180):
                seen_bodies.append(json.loads(req.data.decode("utf-8")))
                body = json.dumps({
                    "choices": [{
                        "message": {
                            "content": "最终结论",
                            "reasoning_content": "先分析约束再权衡利弊"
                        },
                        "finish_reason": "stop"
                    }]
                }).encode("utf-8")
                return _FakeResponse(body)

        with patch.dict(os.environ, self._env(), clear=False), patch("server.app.build_opener", return_value=FakeOpener()):
            result = llm(Completion(messages=[Message(role="user", content="分析这个问题")], reasoning_effort="high"))

        self.assertEqual(seen_bodies[0]["reasoning_effort"], "high")
        self.assertEqual(result["text"], "最终结论")
        self.assertEqual(result["reasoning"], "先分析约束再权衡利弊")

    def test_complete_retries_without_reasoning_effort_on_unsupported_400(self):
        seen_bodies = []

        class FakeOpener:
            def open(self, req, timeout=180):
                body = json.loads(req.data.decode("utf-8"))
                seen_bodies.append(body)
                if "reasoning_effort" in body:
                    raise HTTPError(
                        req.full_url,
                        400,
                        "Bad Request",
                        hdrs=None,
                        fp=io.BytesIO(b'{"error":{"message":"Unknown parameter: reasoning_effort"}}'),
                    )
                return _FakeResponse(json.dumps({
                    "choices": [{"message": {"content": "降级成功"}, "finish_reason": "stop"}]
                }).encode("utf-8"))

        with patch.dict(os.environ, self._env(), clear=False), patch("server.app.build_opener", return_value=FakeOpener()):
            result = llm(Completion(messages=[Message(role="user", content="hi")], reasoning_effort="high"))

        self.assertEqual(len(seen_bodies), 2)
        self.assertEqual(seen_bodies[0].get("reasoning_effort"), "high")
        self.assertNotIn("reasoning_effort", seen_bodies[1])
        self.assertEqual(result["text"], "降级成功")

    def test_stream_forwards_reasoning_effort_and_falls_back_on_400(self):
        seen_bodies = []

        class FakeOpener:
            def open(self, req, timeout=180):
                body = json.loads(req.data.decode("utf-8"))
                seen_bodies.append(body)
                if "reasoning_effort" in body:
                    raise HTTPError(
                        req.full_url,
                        400,
                        "Bad Request",
                        hdrs=None,
                        fp=io.BytesIO(b'{"error":{"message":"Unsupported parameter reasoning_effort"}}'),
                    )
                sse = b'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
                return _FakeResponse(sse, content_type="text/event-stream")

        with patch.dict(os.environ, self._env(), clear=False), patch("server.app.build_opener", return_value=FakeOpener()):
            response = llm_stream(Completion(messages=[Message(role="user", content="hi")], reasoning_effort="medium"))

        self.assertEqual(len(seen_bodies), 2)
        self.assertEqual(seen_bodies[0].get("reasoning_effort"), "medium")
        self.assertNotIn("reasoning_effort", seen_bodies[1])
        self.assertEqual(response.media_type, "text/event-stream")

    def test_non_reasoning_400_raises_502_without_retry(self):
        calls = 0

        class FakeOpener:
            def open(self, req, timeout=180):
                nonlocal calls
                calls += 1
                raise HTTPError(
                    req.full_url,
                    400,
                    "Bad Request",
                    hdrs=None,
                    fp=io.BytesIO(b'{"error":{"message":"context_length_exceeded"}}'),
                )

        with patch.dict(os.environ, self._env(), clear=False), patch("server.app.build_opener", return_value=FakeOpener()):
            with self.assertRaises(HTTPException) as ctx:
                llm(Completion(messages=[Message(role="user", content="hi")], reasoning_effort="high"))
        self.assertEqual(ctx.exception.status_code, 502)
        self.assertEqual(calls, 1)


if __name__ == "__main__":
    unittest.main()
