"""Stateless Python cloud backend: LLM gateway + Desktop release/download/update service."""
import hmac
import json
import base64
import logging
import os
import random
import re
import time
from typing import Literal
from urllib.request import Request, build_opener
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from fastapi import FastAPI, HTTPException, Request as FastAPIRequest
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field, model_validator
from becoming.models import NoRedirect
from server.releases import get_latest_release_version, router as releases_router

logger = logging.getLogger("becoming.gateway")
app = FastAPI(title="Becoming Cloud Backend (LLM Gateway & Releases)")
app.include_router(releases_router)


def _configured_gateway_tokens() -> list[str]:
    raw = (os.environ.get("BECOMING_GATEWAY_TOKEN") or "").strip()
    return [t.strip() for t in raw.split(",") if t.strip()]


@app.middleware("http")
async def gateway_auth_and_security_headers(request: FastAPIRequest, call_next):
    if request.url.path.startswith("/v1/llm/"):
        tokens = _configured_gateway_tokens()
        if tokens:
            auth = request.headers.get("authorization") or ""
            provided = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
            if not provided or not any(hmac.compare_digest(provided, expected) for expected in tokens):
                return JSONResponse(
                    status_code=401,
                    content={"detail": "Invalid or missing gateway token"},
                    headers={"WWW-Authenticate": "Bearer"},
                )
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    return response
MODEL_ID_RE = re.compile(r"^[A-Za-z0-9._:/-]{1,128}$")
NON_CHAT_MODEL_RE = re.compile(
    r"(?:^|[/_-])(image|embed|embedding|whisper|tts|audio|realtime|moderation|dall-e|sora)(?:$|[/_-])",
    re.I,
)
_MODEL_CACHE: dict[tuple[str, str, str, str], tuple[float, list[dict[str, str]]]] = {}
_UNSUPPORTED_PARAMS_CACHE: dict[tuple[str, str, str], tuple[float, set[str]]] = {}
_TRANSIENT_HTTP_CODES = frozenset({429, 502, 503, 504})
_RETRY_MAX_ATTEMPTS = 2
_RETRY_BASE_SECONDS = 0.4
_RETRY_MAX_WAIT_SECONDS = 4.0


def _gateway_config() -> tuple[str, str | None, str | None, bool]:
    base = os.environ.get("BECOMING_BASE_URL", os.environ.get("BECOMING_MODEL_BASE_URL", "https://api.openai.com/v1"))
    key = os.environ.get("BECOMING_API_KEY") or os.environ.get("BECOMING_MODEL_API_KEY")
    model = (os.environ.get("BECOMING_MODEL") or "").strip() or None
    parsed = urlparse(base)
    valid = bool(
        key
        and model
        and parsed.hostname
        and not (parsed.username or parsed.password or parsed.query or parsed.fragment)
        and (parsed.scheme == "https" or (parsed.scheme == "http" and parsed.hostname in ("localhost", "127.0.0.1", "::1")))
    )
    return base, key, model, valid


def _format_model_label(model_id: str, display_name: str | None = None) -> str:
    if isinstance(display_name, str) and display_name.strip():
        return display_name.strip()[:80]
    short = model_id.split("/", 1)[1] if "/" in model_id else model_id
    parts = re.split(r"[-_]+", short)
    formatted = []
    for part in parts:
        if not part:
            continue
        low = part.lower()
        if low == "gpt":
            formatted.append("GPT")
        elif low[0].isdigit():
            formatted.append(part)
        else:
            formatted.append(part[:1].upper() + part[1:])
    if len(formatted) >= 2 and formatted[0] == "GPT" and formatted[1][:1].isdigit():
        return "GPT-" + formatted[1] + (" " + " ".join(formatted[2:]) if len(formatted) > 2 else "")
    return " ".join(formatted) or short


def _list_available_models(base: str, key: str, default_model: str) -> list[dict[str, str]]:
    allowed_env = (os.environ.get("BECOMING_ALLOWED_MODELS") or "").strip()
    cache_key = (base, key, default_model, allowed_env)
    now = time.monotonic()
    cached = _MODEL_CACHE.get(cache_key)
    if cached and cached[0] > now:
        return list(cached[1])

    models: list[dict[str, str]] = []
    seen: set[str] = set()

    def add(mid: str, display_name: str | None = None) -> None:
        if not isinstance(mid, str):
            return
        mid = mid.strip()
        if not mid or mid in seen or not MODEL_ID_RE.fullmatch(mid):
            return
        seen.add(mid)
        models.append({"id": mid, "label": _format_model_label(mid, display_name)})

    if allowed_env:
        for item in allowed_env.split(","):
            add(item)
        add(default_model)
    else:
        prefix = default_model.split("/", 1)[0] + "/" if "/" in default_model else ""
        try:
            req = Request(
                base.rstrip("/") + "/models",
                headers={"Authorization": "Bearer " + key, "Accept": "application/json"},
                method="GET",
            )
            with build_opener(NoRedirect()).open(req, timeout=8) as response:
                payload = json.load(response)
            rows = payload.get("data", payload) if isinstance(payload, dict) else payload
            if isinstance(rows, list):
                for row in rows:
                    if isinstance(row, dict):
                        mid = row.get("id")
                        name = row.get("display_name") or row.get("name")
                    elif isinstance(row, str):
                        mid, name = row, None
                    else:
                        continue
                    if not isinstance(mid, str):
                        continue
                    mid = mid.strip()
                    if prefix and not mid.startswith(prefix):
                        continue
                    if mid != default_model and NON_CHAT_MODEL_RE.search(mid):
                        continue
                    add(mid, name if isinstance(name, str) else None)
        except Exception:
            pass
        if default_model not in seen:
            add(default_model)

    if len(_MODEL_CACHE) >= 128:
        expired = [k for k, (exp, _) in _MODEL_CACHE.items() if exp <= now]
        for k in expired:
            _MODEL_CACHE.pop(k, None)
        if len(_MODEL_CACHE) >= 128:
            _MODEL_CACHE.pop(next(iter(_MODEL_CACHE)), None)
    _MODEL_CACHE[cache_key] = (now + 60.0, list(models))
    return models


def _resolve_chat_model(requested: str | None, base: str, key: str, default_model: str) -> str:
    if requested is None:
        return default_model
    candidate = requested.strip()
    if not candidate or not MODEL_ID_RE.fullmatch(candidate):
        raise HTTPException(400, "Invalid model identifier")
    if candidate == default_model:
        return default_model
    available = _list_available_models(base, key, default_model)
    if not any(item["id"] == candidate for item in available):
        raise HTTPException(400, "Unsupported model")
    return candidate
IMAGE_DATA_URL_RE = re.compile(r"^data:image/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\s]+$")
MAX_IMAGE_DATA_URL_LEN = 15_000_000
MAX_TOTAL_IMAGE_DATA_LEN = 22_000_000


def _content_sizes(content: str | list[dict] | None) -> tuple[int, int]:
    if content is None:
        return 0, 0
    if isinstance(content, str):
        return len(content), 0
    text_len = 0
    img_len = 0
    for part in content:
        if not isinstance(part, dict):
            continue
        if part.get("type") == "text":
            text_len += len(part.get("text") or "")
        elif part.get("type") == "image_url":
            img = part.get("image_url") or {}
            img_len += len(img.get("url") or "")
    return text_len, img_len


def _check_request_context_limits(messages: list["Message"]) -> None:
    total_text = 0
    total_img = 0
    for m in messages:
        t, img = _content_sizes(m.content)
        total_text += t
        total_img += img
    if total_text > 500000 or total_img > MAX_TOTAL_IMAGE_DATA_LEN:
        raise HTTPException(413, "Context too large")


class Message(BaseModel):
    role: Literal["system", "user", "assistant", "tool"]
    content: str | list[dict] | None = None
    tool_calls: list[dict] | None = Field(default=None,max_length=16)
    tool_call_id: str | None = Field(default=None,max_length=128)

    @model_validator(mode="after")
    def validate_message(self):
        if isinstance(self.content, str):
            if len(self.content) > 100000:
                raise ValueError("Message content too long")
        elif isinstance(self.content, list):
            if self.role != "user":
                raise ValueError("Multimodal content list is only allowed for user messages")
            if not self.content or len(self.content) > 12:
                raise ValueError("Invalid multimodal content parts count")
            text_total = 0
            image_count = 0
            for part in self.content:
                if not isinstance(part, dict):
                    raise ValueError("Invalid multimodal content part")
                ptype = part.get("type")
                if ptype == "text":
                    if set(part) != {"type", "text"} or not isinstance(part.get("text"), str):
                        raise ValueError("Invalid text content part")
                    text_total += len(part["text"])
                    if text_total > 100000:
                        raise ValueError("Text content too long")
                elif ptype == "image_url":
                    if set(part) != {"type", "image_url"} or not isinstance(part.get("image_url"), dict):
                        raise ValueError("Invalid image_url content part")
                    img = part["image_url"]
                    if not set(img).issubset({"url", "detail"}) or "url" not in img:
                        raise ValueError("Invalid image_url object")
                    url = img.get("url")
                    if not isinstance(url, str) or len(url) > MAX_IMAGE_DATA_URL_LEN or not IMAGE_DATA_URL_RE.fullmatch(url):
                        raise ValueError("Only inline base64 data:image/(png|jpeg|webp|gif) URLs are allowed")
                    if "detail" in img and img["detail"] not in ("auto", "low", "high"):
                        raise ValueError("Invalid image detail level")
                    image_count += 1
                    if image_count > 5:
                        raise ValueError("Too many images in a single message")
                else:
                    raise ValueError("Unsupported multimodal content part type")
        if self.role in ("system", "user", "tool") and not self.content:
            raise ValueError("Message content is required")
        if self.role == "tool" and not self.tool_call_id:
            raise ValueError("Tool message requires tool_call_id")
        if self.role == "assistant" and not self.content and not self.tool_calls:
            raise ValueError("Assistant message requires content or tool_calls")
        return self

class Completion(BaseModel):
    messages: list[Message] = Field(min_length=1,max_length=240)
    tools: list[dict] | None = Field(default=None,max_length=48)
    tool_choice: str | dict | None = None
    model: str | None = Field(default=None,min_length=1,max_length=128)
    reasoning_effort: Literal["low", "medium", "high"] | None = None
    include_usage: bool | None = None

    @model_validator(mode="after")
    def validate_tools(self):
        if self.tools is not None:
            names=set()
            for item in self.tools:
                if not isinstance(item,dict) or set(item)!={"type","function"} or item.get("type")!="function":
                    raise ValueError("Invalid tool definition")
                fn=item.get("function")
                if not isinstance(fn,dict) or not isinstance(fn.get("name"),str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}",fn["name"]):
                    raise ValueError("Invalid tool name")
                if fn["name"] in names:
                    raise ValueError("Duplicate tool name")
                names.add(fn["name"])
                if not isinstance(fn.get("description",""),str) or len(fn.get("description",""))>2048:
                    raise ValueError("Invalid tool description")
                schema=fn.get("parameters")
                if not isinstance(schema,dict) or schema.get("type")!="object":
                    raise ValueError("Tool parameters must be an object schema")
                if len(json.dumps(schema))>12000:
                    raise ValueError("Tool schema too large")
        if isinstance(self.tool_choice,str) and self.tool_choice not in ("auto","none","required"):
            raise ValueError("Invalid tool_choice")
        if isinstance(self.tool_choice,dict):
            if set(self.tool_choice)!={"type","function"} or self.tool_choice.get("type")!="function" or not isinstance(self.tool_choice.get("function"),dict) or set(self.tool_choice["function"])!={"name"}:
                raise ValueError("Invalid named tool_choice")
        return self

class ImageGenerationRequest(BaseModel):
    prompt: str = Field(min_length=1,max_length=4000)
    size: Literal["1024x1024","1024x1536","1536x1024"] = "1024x1024"

@app.get("/health")
def health():
    _, _, _, configured = _gateway_config()
    return {
        "ok": True,
        "model_configured": configured,
        "auth_required": bool(_configured_gateway_tokens()),
        "latest_release": get_latest_release_version(),
    }

@app.get("/v1/llm/models")
def list_models():
    base, key, default_model, configured = _gateway_config()
    if not configured or not key or not default_model:
        return {"default_model": default_model, "models": []}
    return {"default_model": default_model, "models": _list_available_models(base, key, default_model)}

def _read_http_error_detail(exc: HTTPError) -> str:
    try:
        raw = exc.read()
        return raw.decode("utf-8", errors="ignore")[:500] if raw else ""
    except Exception:
        return ""
    finally:
        try:
            exc.close()
        except Exception:
            pass


def _get_unsupported_params(base: str, model: str, endpoint: str) -> set[str]:
    now = time.monotonic()
    entry = _UNSUPPORTED_PARAMS_CACHE.get((base, model, endpoint))
    if entry and entry[0] > now:
        return set(entry[1])
    if entry:
        _UNSUPPORTED_PARAMS_CACHE.pop((base, model, endpoint), None)
    return set()


def _mark_unsupported_param(base: str, model: str, endpoint: str, param: str) -> None:
    now = time.monotonic()
    if len(_UNSUPPORTED_PARAMS_CACHE) >= 256:
        for k in [k for k, (exp, _) in _UNSUPPORTED_PARAMS_CACHE.items() if exp <= now]:
            _UNSUPPORTED_PARAMS_CACHE.pop(k, None)
        if len(_UNSUPPORTED_PARAMS_CACHE) >= 256:
            _UNSUPPORTED_PARAMS_CACHE.pop(next(iter(_UNSUPPORTED_PARAMS_CACHE)), None)
    existing = _get_unsupported_params(base, model, endpoint)
    existing.add(param)
    _UNSUPPORTED_PARAMS_CACHE[(base, model, endpoint)] = (now + 1800.0, existing)


def _match_specific_param(detail: str, *markers: str) -> bool:
    low = detail.lower()
    return any(m in low for m in markers)


def _is_generic_param_error(detail: str) -> bool:
    low = detail.lower()
    return "unsupported" in low or "unknown parameter" in low or "extra_forbidden" in low


def _should_retry_without_param(detail: str, *markers: str) -> bool:
    return _match_specific_param(detail, *markers) or _is_generic_param_error(detail)


def _retry_delay_seconds(exc: Exception, attempt: int) -> float:
    if isinstance(exc, HTTPError) and exc.headers:
        retry_after = exc.headers.get("Retry-After")
        if retry_after:
            try:
                return max(0.05, min(float(retry_after), _RETRY_MAX_WAIT_SECONDS))
            except ValueError:
                pass
    base = _RETRY_BASE_SECONDS * (2 ** attempt)
    return min(base + random.uniform(0, base * 0.25), _RETRY_MAX_WAIT_SECONDS)


def _open_with_retry(req_factory, *, timeout: int, allow_retry: bool = True):
    attempts = (_RETRY_MAX_ATTEMPTS + 1) if allow_retry else 1
    for attempt in range(attempts):
        req = req_factory()
        try:
            return build_opener(NoRedirect()).open(req, timeout=timeout)
        except HTTPError as exc:
            if allow_retry and exc.code in _TRANSIENT_HTTP_CODES and attempt < attempts - 1:
                delay = _retry_delay_seconds(exc, attempt)
                detail = _read_http_error_detail(exc)
                logger.warning("Transient upstream HTTP %s (attempt %s/%s), retrying in %.2fs: %s", exc.code, attempt + 1, attempts, delay, detail[:160])
                time.sleep(delay)
                continue
            raise
        except (URLError, TimeoutError, OSError) as exc:
            if allow_retry and attempt < attempts - 1:
                delay = _retry_delay_seconds(exc, attempt)
                logger.warning("Transient upstream network error (%s, attempt %s/%s), retrying in %.2fs", type(exc).__name__, attempt + 1, attempts, delay)
                time.sleep(delay)
                continue
            raise


@app.post("/v1/llm/complete")
def llm(request: Completion):
    _check_request_context_limits(request.messages)
    try:
        base, key, default_model, configured = _gateway_config()
        if not configured or not key or not default_model:
            raise HTTPException(503,"Model not configured")
        model = _resolve_chat_model(request.model, base, key, default_model)
        payload={"model":model,"messages":[m.model_dump(exclude_none=True) for m in request.messages]}
        unsupported=_get_unsupported_params(base, model, "complete")
        if request.tools:
            payload["tools"]=request.tools
            if request.tool_choice is not None: payload["tool_choice"]=request.tool_choice
        if request.reasoning_effort is not None and "reasoning_effort" not in unsupported:
            payload["reasoning_effort"]=request.reasoning_effort
        def call_upstream(body_dict: dict):
            encoded=json.dumps(body_dict).encode()
            url=base.rstrip("/")+"/chat/completions"
            headers={"Authorization":"Bearer "+key,"Content-Type":"application/json"}
            with _open_with_retry(lambda: Request(url,data=encoded,headers=headers,method="POST"),timeout=180) as response:
                return json.load(response)
        try:
            result=call_upstream(payload)
        except HTTPError as exc:
            detail=_read_http_error_detail(exc)
            if exc.code == 400 and "reasoning_effort" in payload and _should_retry_without_param(detail, "reasoning"):
                _mark_unsupported_param(base, model, "complete", "reasoning_effort")
                fallback_payload={k:v for k,v in payload.items() if k!="reasoning_effort"}
                result=call_upstream(fallback_payload)
            else:
                logger.warning("Upstream complete failed HTTP %s: %s", exc.code, detail[:200])
                raise
        choice=result["choices"][0]
        message=choice["message"]
        content=message.get("content") or ""
        tool_calls=message.get("tool_calls") or []
        if not isinstance(content,str) or len(content)>64000 or not isinstance(tool_calls,list) or len(tool_calls)>16 or (not content.strip() and not tool_calls):
            raise ValueError("Invalid model response")
        for call in tool_calls:
            if not isinstance(call,dict):
                raise ValueError("Invalid tool call response")
            fn=call.get("function")
            if not isinstance(call.get("id"),str) or call.get("type")!="function" or not isinstance(fn,dict) or not isinstance(fn.get("name"),str) or not isinstance(fn.get("arguments"),str) or len(fn["arguments"])>12000:
                raise ValueError("Invalid tool call response")
        reasoning=message.get("reasoning_content") or message.get("reasoning") or None
        return {"text":content.strip(),"tool_calls":tool_calls,"finish_reason":choice.get("finish_reason"),"usage":result.get("usage"),**({"reasoning":reasoning} if isinstance(reasoning,str) and reasoning.strip() else {})}
    except HTTPException:
        raise
    except HTTPError as exc:
        raise HTTPException(502,f"Upstream model request failed (HTTP {exc.code})") from None
    except Exception as exc:
        logger.warning("Upstream complete exception (%s)", type(exc).__name__)
        raise HTTPException(502,"Upstream model request failed") from None


@app.post("/v1/llm/stream")
def llm_stream(request: Completion):
    """Forward provider SSE chunks without interpreting or storing conversation data."""
    _check_request_context_limits(request.messages)
    try:
        base, key, default_model, configured = _gateway_config()
        if not configured or not key or not default_model:
            raise HTTPException(503,"Model not configured")
        model = _resolve_chat_model(request.model, base, key, default_model)
        payload={"model":model,"messages":[m.model_dump(exclude_none=True) for m in request.messages],"stream":True}
        unsupported=_get_unsupported_params(base, model, "stream")
        if request.tools:
            payload["tools"]=request.tools
            if request.tool_choice is not None: payload["tool_choice"]=request.tool_choice
        if request.reasoning_effort is not None and "reasoning_effort" not in unsupported:
            payload["reasoning_effort"]=request.reasoning_effort
        if request.include_usage is True and "stream_options" not in unsupported:
            payload["stream_options"]={"include_usage":True}
        def open_stream(body_dict: dict):
            encoded=json.dumps(body_dict).encode()
            url=base.rstrip("/")+"/chat/completions"
            headers={"Authorization":"Bearer "+key,"Content-Type":"application/json","Accept":"text/event-stream"}
            return _open_with_retry(lambda: Request(url,data=encoded,headers=headers,method="POST"),timeout=180)
        upstream=None
        current_payload=dict(payload)
        for _ in range(3):
            try:
                upstream=open_stream(current_payload)
                break
            except HTTPError as exc:
                detail=_read_http_error_detail(exc)
                if exc.code != 400:
                    raise
                stripped=False
                # Strip specifically named unsupported parameter(s) first so rejecting stream_options never strips reasoning_effort.
                named_reasoning="reasoning_effort" in current_payload and _match_specific_param(detail, "reasoning")
                named_stream="stream_options" in current_payload and _match_specific_param(detail, "stream_options", "include_usage")
                if named_reasoning:
                    _mark_unsupported_param(base, model, "stream", "reasoning_effort")
                    current_payload={k:v for k,v in current_payload.items() if k!="reasoning_effort"}
                    stripped=True
                if named_stream:
                    _mark_unsupported_param(base, model, "stream", "stream_options")
                    current_payload={k:v for k,v in current_payload.items() if k!="stream_options"}
                    stripped=True
                if not stripped and _is_generic_param_error(detail):
                    # Generic fallback: strip optional stream_options before reasoning_effort, one per attempt.
                    if "stream_options" in current_payload:
                        _mark_unsupported_param(base, model, "stream", "stream_options")
                        current_payload={k:v for k,v in current_payload.items() if k!="stream_options"}
                        stripped=True
                    elif "reasoning_effort" in current_payload:
                        _mark_unsupported_param(base, model, "stream", "reasoning_effort")
                        current_payload={k:v for k,v in current_payload.items() if k!="reasoning_effort"}
                        stripped=True
                if not stripped:
                    logger.warning("Upstream stream failed HTTP 400: %s", detail[:200])
                    raise
        if upstream is None:
            raise HTTPException(502,"Upstream model stream failed")
        if upstream.headers.get_content_type()!="text/event-stream":
            upstream.close()
            raise HTTPException(502,"Upstream did not return an SSE stream")
        def chunks():
            try:
                while True:
                    chunk=upstream.readline()
                    if not chunk:
                        break
                    yield chunk
            finally:
                upstream.close()
        return StreamingResponse(chunks(),media_type="text/event-stream",headers={"Cache-Control":"no-cache, no-transform","X-Accel-Buffering":"no"})
    except HTTPException:
        raise
    except HTTPError as exc:
        logger.warning("Upstream stream failed HTTP %s", exc.code)
        raise HTTPException(502,f"Upstream model stream failed (HTTP {exc.code})") from None
    except Exception as exc:
        logger.warning("Upstream stream exception (%s)", type(exc).__name__)
        raise HTTPException(502,f"Upstream model stream failed ({type(exc).__name__})") from None

class EmbeddingRequest(BaseModel):
    texts: list[str] = Field(min_length=1,max_length=32)

@app.post("/v1/llm/images")
def generate_image(request: ImageGenerationRequest):
    """Optional OpenAI-compatible image generation proxy; image credentials stay in Python."""
    try:
        base=os.environ.get("BECOMING_IMAGE_BASE_URL",os.environ.get("BECOMING_BASE_URL",os.environ.get("BECOMING_MODEL_BASE_URL","https://api.openai.com/v1")))
        key=os.environ.get("BECOMING_IMAGE_API_KEY") or os.environ.get("BECOMING_API_KEY") or os.environ.get("BECOMING_MODEL_API_KEY")
        model=os.environ.get("BECOMING_IMAGE_MODEL")
        parsed=urlparse(base)
        if not key or not model or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or not (parsed.scheme=="https" or (parsed.scheme=="http" and parsed.hostname in ("localhost","127.0.0.1","::1"))):
            raise HTTPException(503,"Image generation not configured")
        payload={"model":model,"prompt":request.prompt,"size":request.size,"n":1}
        req=Request(base.rstrip("/")+"/images/generations",data=json.dumps(payload).encode(),headers={"Authorization":"Bearer "+key,"Content-Type":"application/json"},method="POST")
        with build_opener(NoRedirect()).open(req,timeout=180) as response:
            result=json.load(response)
        rows=result.get("data")
        if not isinstance(rows,list) or len(rows)!=1 or not isinstance(rows[0],dict) or not isinstance(rows[0].get("b64_json"),str):
            raise ValueError("Provider must return one base64-encoded image")
        encoded=rows[0]["b64_json"]
        if len(encoded)>20000000:
            raise ValueError("Generated image is too large")
        raw=base64.b64decode(encoded,validate=True)
        if not raw or len(raw)>15000000:
            raise ValueError("Generated image is too large")
        if raw.startswith(b"\x89PNG\r\n\x1a\n"):
            mime="image/png"
        elif raw.startswith(b"\xff\xd8\xff"):
            mime="image/jpeg"
        elif len(raw)>12 and raw[:4]==b"RIFF" and raw[8:12]==b"WEBP":
            mime="image/webp"
        else:
            raise ValueError("Unsupported generated image format")
        return {"image_base64":encoded,"mime_type":mime,"revised_prompt":rows[0].get("revised_prompt")}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(502,"Upstream image generation failed") from None


@app.post("/v1/llm/embeddings")
def embeddings(request: EmbeddingRequest):
    """Optional model forwarding for the existing embedding retrieval experiment."""
    if any(not t or len(t)>16000 for t in request.texts) or sum(map(len,request.texts))>150000:
        raise HTTPException(413,"Embedding input too large")
    try:
        base=os.environ.get("BECOMING_BASE_URL",os.environ.get("BECOMING_MODEL_BASE_URL","https://api.openai.com/v1"))
        key=os.environ.get("BECOMING_API_KEY") or os.environ.get("BECOMING_MODEL_API_KEY")
        model=os.environ.get("BECOMING_EMBEDDING_MODEL")
        parsed=urlparse(base)
        if not key or not model or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment or not (parsed.scheme=="https" or (parsed.scheme=="http" and parsed.hostname in ("localhost","127.0.0.1","::1"))):
            raise HTTPException(503,"Embedding model not configured")
        req=Request(base.rstrip("/")+"/embeddings",data=json.dumps({"model":model,"input":request.texts}).encode(),headers={"Authorization":"Bearer "+key,"Content-Type":"application/json"},method="POST")
        with build_opener(NoRedirect()).open(req,timeout=60) as response:
            result=json.load(response)
        rows=result["data"]
        if not isinstance(rows,list) or len(rows)!=len(request.texts):
            raise ValueError("Invalid embedding batch")
        import math
        indexed={}
        for row in rows:
            i,v=row["index"],row["embedding"]
            if type(i) is not int or not 0<=i<len(rows) or i in indexed or not isinstance(v,list) or not 0<len(v)<=8192 or any(type(x) not in (int,float) or not math.isfinite(x) for x in v):
                raise ValueError("Invalid embedding row")
            indexed[i]=v
        return {"vectors":[indexed[i] for i in range(len(rows))],"usage":result.get("usage")}
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(502,"Upstream embedding request failed") from None
