"""Sarvam Vision (Document AI parse) in the provider layer. Stub SDK, no network, no waiting."""

from __future__ import annotations

import io
import zipfile
from types import SimpleNamespace as NS

import httpx
import pytest
from sarvamai.core.api_error import ApiError

from app.sarvam import FakeSarvam, RealSarvam, SarvamError

from .test_sarvam_provider import Recorder, stub_client

IMG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16


def block(text, order):
    return NS(text=text, reading_order=order, layout_tag="paragraph")


def results(*pages, language="hi-IN"):
    return NS(type="digitise", status="completed",
              documents=[NS(language=language, pages=[NS(page_num=i + 1, blocks=b) for i, b in enumerate(pages)])])


def doc_client(parse=None, status=None, res=None, download=None):
    client, parts = stub_client()
    doc = NS(
        parse=parse or Recorder(NS(job_id="job-1", status="pending", run_id="r")),
        get_status=status or Recorder(results=[NS(status="running"), NS(status="completed", error=None)]),
        get_results=res or Recorder(results([block("second", 2), block("first", 1)])),
        get_download_url=download or Recorder(NS(method="GET", url="https://files.example/out.zip", headers={})),
    )
    client.doc_ai = doc
    return client, doc


def provider(client, downloader=None):
    sleeps = []
    p = RealSarvam(client=client, sleep=sleeps.append, downloader=downloader)
    return p, sleeps


def test_parse_document_full_job_flow():
    client, doc = doc_client()
    p, sleeps = provider(client)
    out = p.parse_document(IMG, "share.png", "image/png", "hi-IN")
    assert out == {"text": "first\n\nsecond", "language": "hi-IN", "pages": 1}

    kw = doc.parse.calls[0]
    assert kw["file"] == [("share.png", IMG, "image/png")]
    assert kw["output_format"] == "md"
    assert kw["model"] == "sarvam-vision-v1"
    assert kw["language"] == "hi-IN" and "language_code" not in kw
    assert doc.get_status.calls == [{"job_id": "job-1"}, {"job_id": "job-1"}]
    assert doc.get_results.calls == [{"job_id": "job-1"}]
    assert doc.get_download_url.calls == []  # JSON results had text
    assert sleeps == [2.0, 2.0]


def test_parse_document_leaves_language_out_when_unknown():
    client, doc = doc_client(res=Recorder(results([block("x", 1)], language="indic")))
    out = provider(client)[0].parse_document(IMG, "a.png", "image/png")
    assert "language" not in doc.parse.calls[0]
    assert out["language"] is None


def test_parse_document_already_completed_skips_polling():
    client, doc = doc_client(parse=Recorder(NS(job_id="job-1", status="completed")))
    p, sleeps = provider(client)
    assert p.parse_document(IMG, "a.png", "image/png")["text"] == "first\n\nsecond"
    assert doc.get_status.calls == [] and sleeps == []


def test_parse_document_falls_back_to_markdown_zip():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("manifest.json", "{}")
        z.writestr("out/document.md", "# Title\n\nBody")
    fetched = []

    def downloader(url, headers):
        fetched.append(url)
        return buf.getvalue()

    client, doc = doc_client(res=Recorder(results([])))
    out = provider(client, downloader)[0].parse_document(IMG, "a.png", "image/png")
    assert out["text"] == "# Title\n\nBody"
    assert fetched == ["https://files.example/out.zip"]


def test_parse_document_ignores_non_https_download():
    calls = []
    client, _ = doc_client(
        res=Recorder(results([])),
        download=Recorder(NS(method="GET", url="http://insecure/out.zip", headers={})),
    )
    out = provider(client, lambda u, h: calls.append(u) or b"")[0].parse_document(IMG, "a.png", "image/png")
    assert out["text"] == "" and calls == []


def test_parse_document_bad_zip_is_upstream_error():
    client, _ = doc_client(res=Recorder(results([])))
    with pytest.raises(SarvamError) as e:
        provider(client, lambda u, h: b"not a zip")[0].parse_document(IMG, "a.png", "image/png")
    assert e.value.code == "upstream_error"


@pytest.mark.parametrize(
    "final,code",
    [
        (NS(status="failed", error=NS(code="DOCUMENT_UNREADABLE", message="m", retryable=False)), "bad_input"),
        (NS(status="failed", error=None, documents=[NS(error=NS(code="OCR_FAILED"))]), "bad_input"),
        (NS(status="rejected", error=None), "bad_input"),
        (NS(status="failed", error=NS(code="SERVICE_UNAVAILABLE", message="m", retryable=True)), "upstream_error"),
    ],
)
def test_parse_document_failed_job(final, code):
    client, doc = doc_client(status=Recorder(results=[final]))
    with pytest.raises(SarvamError) as e:
        provider(client)[0].parse_document(IMG, "a.png", "image/png")
    assert e.value.code == code
    assert doc.get_results.calls == []


def test_parse_document_times_out(monkeypatch):
    monkeypatch.setenv("SARVAM_DOC_TIMEOUT_S", "0")
    client, _ = doc_client(status=Recorder(NS(status="running")))
    with pytest.raises(SarvamError) as e:
        provider(client)[0].parse_document(IMG, "a.png", "image/png")
    assert e.value.code == "upstream_error" and "too long" in e.value.message


@pytest.mark.parametrize("status,code", [(402, "out_of_credit"), (403, "bad_key"), (429, "rate_limited"), (400, "bad_input"), (500, "upstream_error")])
def test_parse_document_api_errors_map(status, code):
    err = ApiError(status_code=status, headers={"api-subscription-key": "sk_secret"}, body={"error": {"message": "x"}})
    client, _ = doc_client(parse=Recorder(error=err))
    with pytest.raises(SarvamError) as e:
        provider(client)[0].parse_document(IMG, "a.png", "image/png")
    assert e.value.code == code
    assert "sk_secret" not in e.value.message


def test_parse_document_poll_network_error():
    client, _ = doc_client(status=Recorder(error=httpx.ConnectError("boom")))
    with pytest.raises(SarvamError) as e:
        provider(client)[0].parse_document(IMG, "a.png", "image/png")
    assert e.value.code == "upstream_error"


def test_parse_document_missing_job_id_and_empty_file():
    client, _ = doc_client(parse=Recorder(NS(status="pending")))
    with pytest.raises(SarvamError):
        provider(client)[0].parse_document(IMG, "a.png", "image/png")
    with pytest.raises(SarvamError) as e:
        provider(client)[0].parse_document(b"", "a.png", "image/png")
    assert e.value.code == "bad_input"


def test_language_id_input_is_capped():
    client, parts = stub_client()
    RealSarvam(client=client).detect_language("a" * 5000)
    assert len(parts["lid"].calls[0]["input"]) == 1000


def test_fake_parse_document():
    f = FakeSarvam()
    out = f.parse_document(IMG, "a.png", "image/png", "ta-IN")
    assert out["language"] == "ta-IN" and out["text"] and out["pages"] == 1
    with pytest.raises(SarvamError):
        f.parse_document(b"", "a.png", "image/png")
