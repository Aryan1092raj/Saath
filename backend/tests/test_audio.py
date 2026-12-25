import struct

import pytest

from app.audio import check_wav, parse_wav
from app.errors import ApiError

from .fakes import make_wav


def test_parse_wav_duration():
    info = parse_wav(make_wav(2.5))
    assert info.sample_rate == 16000
    assert info.channels == 1
    assert info.duration_s == pytest.approx(2.5)


def test_parse_wav_streaming_size_uses_available_bytes():
    data = bytearray(make_wav(1.0))
    struct.pack_into("<I", data, 40, 0xFFFFFFFF)  # data chunk size of a streaming encoder
    assert parse_wav(bytes(data)).duration_s == pytest.approx(1.0)


@pytest.mark.parametrize("data", [b"", b"OggS" + b"\x00" * 40, b"RIFF\x00\x00\x00\x00WAVE"])
def test_bad_inputs_rejected(data):
    with pytest.raises(ApiError) as e:
        check_wav(data, min_s=0.3, max_s=30)
    assert e.value.code in {"no_audio", "bad_input"}


def test_too_long_and_too_short():
    with pytest.raises(ApiError) as e:
        check_wav(make_wav(31), min_s=0.3, max_s=30)
    assert e.value.code == "audio_too_long"
    with pytest.raises(ApiError) as e:
        check_wav(make_wav(0.1), min_s=0.3, max_s=30)
    assert e.value.code == "no_audio"
