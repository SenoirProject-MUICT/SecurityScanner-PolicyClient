"""A download that is sent only once all of it has been read.

An error raised while a response is being streamed never reaches the client here: the HTTP
middleware (`BaseHTTPMiddleware`) then closes the response normally, so a partial file looks
complete. Built first, a failed read is an ordinary error response instead.
"""

import tempfile
from collections.abc import Iterable, Iterator
from typing import IO

_MEMORY_BYTES = 5 * 1024 * 1024  # a larger file is built on disk


def whole_file(chunks: Iterable[str | bytes]) -> tuple[Iterator[bytes], int]:
    """The file made of `chunks`, ready to stream, and its size for `Content-Length`. Whatever
    `chunks` raises comes out of this call, before anything has been sent."""
    file = tempfile.SpooledTemporaryFile(max_size=_MEMORY_BYTES)
    try:
        for chunk in chunks:
            file.write(chunk.encode() if isinstance(chunk, str) else chunk)
        size = file.tell()
        file.seek(0)
    except BaseException:
        file.close()
        raise
    return _read(file), size


def _read(file: IO[bytes]) -> Iterator[bytes]:
    with file:
        while piece := file.read(64 * 1024):
            yield piece
