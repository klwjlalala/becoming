import base64
import hashlib
import json
import os
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from fastapi.testclient import TestClient

from server.app import app
from server.releases import compare_versions


class CloudBackendAndReleasesTest(unittest.TestCase):
    def test_semver_comparison(self):
        self.assertLess(compare_versions("0.2.0-beta.1", "0.2.0"), 0)
        self.assertLess(compare_versions("0.2.0", "0.2.1"), 0)
        self.assertLess(compare_versions("0.2.9", "0.10.0"), 0)
        self.assertEqual(compare_versions("1.0.0", "1.0.0"), 0)

    @patch("server.app.build_opener")
    def test_gateway_bearer_token_protection_and_rotation(self, opener):
        response = MagicMock()
        response.read.return_value = json.dumps({"choices": [{"message": {"content": "pong"}}]}).encode()
        opener.return_value.open.return_value.__enter__.return_value = response

        env = {
            "BECOMING_BASE_URL": "http://127.0.0.1:9999/v1",
            "BECOMING_API_KEY": "upstream-secret",
            "BECOMING_MODEL": "test-model",
            "BECOMING_GATEWAY_TOKEN": "client-tok-1,client-tok-2",
        }
        with patch.dict(os.environ, env):
            with TestClient(app) as client:
                # /health remains public and reports auth_required=True
                h = client.get("/health")
                self.assertEqual(h.status_code, 200)
                self.assertEqual(h.json()["auth_required"], True)

                # Missing or invalid token rejected with 401
                self.assertEqual(client.get("/v1/llm/models").status_code, 401)
                self.assertEqual(
                    client.post("/v1/llm/complete", json={"messages": [{"role": "user", "content": "hi"}]}).status_code,
                    401,
                )
                self.assertEqual(
                    client.post(
                        "/v1/llm/complete",
                        headers={"Authorization": "Bearer wrong-token"},
                        json={"messages": [{"role": "user", "content": "hi"}]},
                    ).status_code,
                    401,
                )

                # Both rotated tokens succeed
                ok1 = client.post(
                    "/v1/llm/complete",
                    headers={"Authorization": "Bearer client-tok-1"},
                    json={"messages": [{"role": "user", "content": "hi"}]},
                )
                self.assertEqual(ok1.status_code, 200)
                self.assertEqual(ok1.json()["text"], "pong")

                ok2 = client.post(
                    "/v1/llm/complete",
                    headers={"Authorization": "Bearer client-tok-2"},
                    json={"messages": [{"role": "user", "content": "hi"}]},
                )
                self.assertEqual(ok2.status_code, 200)

    def test_release_publish_download_update_check_portal_and_security(self):
        with tempfile.TemporaryDirectory(prefix="becoming-releases-") as tmp:
            env = {
                "BECOMING_RELEASES_DIR": tmp,
                "BECOMING_ADMIN_TOKEN": "admin-secret-token",
                "BECOMING_PUBLIC_BASE_URL": "https://becoming.test",
            }
            payload = b"PK\x03\x04becoming-desktop-test-binary-payload-v0.2.1"
            sha = hashlib.sha256(payload).hexdigest()
            notes = "新增本地陪伴助手 <script>alert(1)</script>\n修复缓存命中率"
            notes_b64 = base64.b64encode(notes.encode("utf-8")).decode("ascii")

            with patch.dict(os.environ, env):
                with TestClient(app) as client:
                    # Before any release: check returns update_available=False, portal renders cleanly
                    empty_check = client.get("/api/releases/check", params={"version": "0.2.0", "platform": "linux"})
                    self.assertEqual(empty_check.status_code, 200)
                    self.assertEqual(empty_check.json()["update_available"], False)

                    # Unauthorized publish blocked
                    self.assertEqual(
                        client.post(
                            "/api/releases/publish",
                            content=payload,
                            headers={
                                "X-Release-Version": "0.2.1",
                                "X-Release-Platform": "linux",
                                "X-Release-Filename": "becoming-0.2.1.tar.gz",
                            },
                        ).status_code,
                        401,
                    )

                    # Bad SHA-256 rejected
                    self.assertEqual(
                        client.post(
                            "/api/releases/publish",
                            content=payload,
                            headers={
                                "Authorization": "Bearer admin-secret-token",
                                "X-Release-Version": "0.2.1",
                                "X-Release-Platform": "linux",
                                "X-Release-Filename": "becoming-0.2.1.tar.gz",
                                "X-Release-SHA256": "0" * 64,
                            },
                        ).status_code,
                        400,
                    )

                    # Path traversal filename rejected
                    self.assertEqual(
                        client.post(
                            "/api/releases/publish",
                            content=payload,
                            headers={
                                "Authorization": "Bearer admin-secret-token",
                                "X-Release-Version": "0.2.1",
                                "X-Release-Platform": "linux",
                                "X-Release-Filename": "../evil.sh",
                            },
                        ).status_code,
                        400,
                    )

                    # Valid publish succeeds
                    pub = client.post(
                        "/api/releases/publish",
                        content=payload,
                        headers={
                            "Authorization": "Bearer admin-secret-token",
                            "X-Release-Version": "0.2.1",
                            "X-Release-Platform": "linux",
                            "X-Release-Arch": "x64",
                            "X-Release-Filename": "becoming-desktop-0.2.1-linux-x64.tar.gz",
                            "X-Release-SHA256": sha,
                            "X-Release-Notes-B64": notes_b64,
                        },
                    )
                    self.assertEqual(pub.status_code, 200, pub.text)
                    pub_json = pub.json()
                    self.assertEqual(pub_json["asset"]["sha256"], sha)
                    self.assertEqual(
                        pub_json["asset"]["download_url"],
                        "https://becoming.test/releases/files/0.2.1/becoming-desktop-0.2.1-linux-x64.tar.gz",
                    )

                    # /health advertises latest_release
                    self.assertEqual(client.get("/health").json()["latest_release"], "0.2.1")

                    # Update check from 0.2.0 -> update available; from 0.2.1 -> up to date
                    chk_old = client.get(
                        "/api/releases/check",
                        params={"version": "0.2.0", "platform": "linux", "arch": "x64"},
                    )
                    self.assertEqual(chk_old.status_code, 200)
                    self.assertEqual(chk_old.json()["update_available"], True)
                    self.assertEqual(chk_old.json()["asset"]["sha256"], sha)

                    chk_cur = client.get(
                        "/api/releases/check",
                        params={"version": "0.2.1", "platform": "linux", "arch": "x64"},
                    )
                    self.assertEqual(chk_cur.json()["update_available"], False)

                    # Binary download streams exact bytes with ETag & attachment header
                    dl = client.get("/releases/files/0.2.1/becoming-desktop-0.2.1-linux-x64.tar.gz")
                    self.assertEqual(dl.status_code, 200)
                    self.assertEqual(dl.content, payload)
                    self.assertEqual(dl.headers.get("etag"), f'"{sha}"')
                    self.assertIn("attachment", dl.headers.get("content-disposition", ""))

                    # Download portal renders safely and escapes HTML/script in release notes
                    portal = client.get("/download")
                    self.assertEqual(portal.status_code, 200)
                    self.assertIn("Becoming Desktop v0.2.1", portal.text)
                    self.assertNotIn("<script>alert(1)</script>", portal.text)
                    self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", portal.text)

                    # Admin delete cleans up release
                    deleted = client.delete("/api/releases/0.2.1", headers={"Authorization": "Bearer admin-secret-token"})
                    self.assertEqual(deleted.status_code, 200)
                    self.assertEqual(client.get("/releases/files/0.2.1/becoming-desktop-0.2.1-linux-x64.tar.gz").status_code, 404)


if __name__ == "__main__":
    unittest.main()
