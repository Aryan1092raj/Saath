from __future__ import annotations

import os

from fastapi import APIRouter, Depends
from fastapi.responses import FileResponse

from ..config import Settings
from ..db import Database
from ..deps import get_db, get_settings, signed_media
from ..errors import not_found

router = APIRouter(prefix="/api")


@router.get("/audio/{turn_id}.wav", dependencies=[Depends(signed_media)])
def turn_audio(turn_id: int, db: Database = Depends(get_db), settings: Settings = Depends(get_settings)):
    turn = db.get_turn(turn_id)
    if not turn or not turn["audio_path"]:
        raise not_found("Audio")
    # The file name comes from our own database (the turn id), never from the request.
    path = settings.audio_dir / os.path.basename(turn["audio_path"])
    if not path.is_file():
        raise not_found("Audio")
    return FileResponse(path, media_type="audio/wav")
