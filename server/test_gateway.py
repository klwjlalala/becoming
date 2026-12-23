import json
import os
import unittest
from unittest.mock import patch,MagicMock
from fastapi.testclient import TestClient
from server.app import app

class GatewayTest(unittest.TestCase):
    @patch.dict(os.environ,{"BECOMING_BASE_URL":"http://127.0.0.1:9999/v1","BECOMING_API_KEY":"test-only","BECOMING_MODEL":"test-model"})
    @patch("server.app.build_opener")
    def test_forward(self,opener):
        response=MagicMock()
        response.read.return_value=json.dumps({"choices":[{"message":{"content":"hello"}}],"usage":{"prompt_tokens":1}}).encode()
        opener.return_value.open.return_value.__enter__.return_value=response
        with TestClient(app) as client:
            result=client.post("/v1/llm/complete",json={"messages":[{"role":"user","content":"hi"}]})
        self.assertEqual(result.status_code,200)
        self.assertEqual(result.json(),{"text":"hello","tool_calls":[],"finish_reason":None,"usage":{"prompt_tokens":1}})
        req=opener.return_value.open.call_args.args[0]
        self.assertEqual(req.full_url,"http://127.0.0.1:9999/v1/chat/completions")
        self.assertEqual(json.loads(req.data),{"model":"test-model","messages":[{"role":"user","content":"hi"}]})
    @patch.dict(os.environ,{"BECOMING_BASE_URL":"http://example.org/v1","BECOMING_API_KEY":"test","BECOMING_MODEL":"m"})
    def test_insecure_provider_refused(self):
        with TestClient(app) as client:
            self.assertEqual(client.post("/v1/llm/complete",json={"messages":[{"role":"user","content":"hi"}]}).status_code,503)

    @patch.dict(os.environ,{"BECOMING_BASE_URL":"http://127.0.0.1:9999/v1","BECOMING_API_KEY":"test-only","BECOMING_MODEL":"test-model"})
    @patch("server.app.build_opener")
    def test_stream_forward(self,opener):
        response=MagicMock()
        response.headers.get_content_type.return_value="text/event-stream"
        response.readline.side_effect=[b'data: {"choices":[{"delta":{"content":"hello"}}]}\n',b'\n',b'data: [DONE]\n',b'\n',b'']
        opener.return_value.open.return_value=response
        with TestClient(app) as client:
            result=client.post("/v1/llm/stream",json={"messages":[{"role":"user","content":"hi"}]})
        self.assertEqual(result.status_code,200)
        self.assertIn('"content":"hello"',result.text)
        req=opener.return_value.open.call_args.args[0]
        self.assertEqual(json.loads(req.data),{"model":"test-model","messages":[{"role":"user","content":"hi"}],"stream":True})
        response.close.assert_called_once()
    @patch.dict(os.environ,{"BECOMING_BASE_URL":"http://127.0.0.1:9999/v1","BECOMING_API_KEY":"test-only","BECOMING_MODEL":"test-model"})
    @patch("server.app.build_opener")
    def test_stream_rejects_non_sse_upstream(self,opener):
        response=MagicMock()
        response.headers.get_content_type.return_value="application/json"
        opener.return_value.open.return_value=response
        with TestClient(app) as client:
            result=client.post("/v1/llm/stream",json={"messages":[{"role":"user","content":"hi"}]})
        self.assertEqual(result.status_code,502)
        response.close.assert_called_once()

    @patch.dict(os.environ,{"BECOMING_BASE_URL":"http://127.0.0.1:9999/v1","BECOMING_API_KEY":"test-only","BECOMING_MODEL":"codex/gpt-6-luna"})
    @patch("server.app.build_opener")
    def test_models_list_filters_provider_prefix_and_non_chat(self,opener):
        from server import app as gateway_mod
        gateway_mod._MODEL_CACHE.clear()
        response=MagicMock()
        response.read.return_value=json.dumps({"data":[
            {"id":"sichang/other-model"},
            {"id":"codex/gpt-6.2-sol"},
            {"id":"codex/gpt-6-luna"},
            {"id":"codex/gpt-image-2"},
        ]}).encode()
        opener.return_value.open.return_value.__enter__.return_value=response
        with TestClient(app) as client:
            result=client.get("/v1/llm/models")
        self.assertEqual(result.status_code,200)
        body=result.json()
        self.assertEqual(body["default_model"],"codex/gpt-6-luna")
        self.assertEqual([item["id"] for item in body["models"]],["codex/gpt-6.2-sol","codex/gpt-6-luna"])
        self.assertEqual(body["models"][0]["label"],"GPT-6.2 Sol")

    @patch.dict(os.environ,{"BECOMING_BASE_URL":"http://127.0.0.1:9999/v1","BECOMING_API_KEY":"test-only","BECOMING_MODEL":"codex/gpt-6-luna"})
    @patch("server.app.build_opener")
    def test_override_model_allowed_and_unknown_rejected(self,opener):
        from server import app as gateway_mod
        gateway_mod._MODEL_CACHE.clear()
        models_resp=MagicMock()
        models_resp.read.return_value=json.dumps({"data":[{"id":"codex/gpt-6-luna"},{"id":"codex/gpt-6.2-astra"}]}).encode()
        chat_resp=MagicMock()
        chat_resp.read.return_value=json.dumps({"choices":[{"message":{"content":"ok"}}]}).encode()
        opener.return_value.open.return_value.__enter__.side_effect=[models_resp,chat_resp]
        with TestClient(app) as client:
            ok_res=client.post("/v1/llm/complete",json={"model":"codex/gpt-6.2-astra","messages":[{"role":"user","content":"hi"}]})
            bad_res=client.post("/v1/llm/complete",json={"model":"sichang/unauthorized","messages":[{"role":"user","content":"hi"}]})
            invalid_res=client.post("/v1/llm/complete",json={"model":"bad model\nname","messages":[{"role":"user","content":"hi"}]})
        self.assertEqual(ok_res.status_code,200)
        chat_req=opener.return_value.open.call_args_list[1].args[0]
        self.assertEqual(json.loads(chat_req.data)["model"],"codex/gpt-6.2-astra")
        self.assertEqual(bad_res.status_code,400)
        self.assertEqual(invalid_res.status_code,400)
