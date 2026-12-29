"""Filesystem boundaries shared by the CLI, snapshot manager and HTTP service."""
from collections.abc import Callable
import json
import os
from pathlib import Path
import stat
import tempfile


PROJECT_ROOT = Path(__file__).resolve().parents[2]


def private_dir(path: Path) -> Path:
    """Reject both lexical and resolved overlap, including parent directories."""
    path = Path(path).expanduser()
    if os.name == "nt" and (path.drive.startswith("\\") or
                            any(":" in p for p in path.parts[1:])):
        raise ValueError("需要本地私有目录")
    root = PROJECT_ROOT.resolve()
    absolute = Path(os.path.abspath(path))
    resolved = absolute.resolve()
    for candidate in (absolute, resolved):
        if candidate.is_relative_to(root) or root.is_relative_to(candidate):
            raise ValueError("私有目录必须独立于项目")
    if resolved.exists() and not resolved.is_dir():
        raise ValueError("私有目录无效")
    return resolved


def standalone(path: Path) -> bool:
    """Only accept a regular file. Never follow filesystem links to other trees."""
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return (stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
            not getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def atomic_json(path: Path, data: dict, *, replace: bool = True,
                before_replace: Callable[[], None] | None = None) -> None:
    directory = private_dir(path.parent)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    destination = directory / path.name
    stream = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=directory, delete=False)
    tmp = Path(stream.name)
    try:
        with stream:
            json.dump(data, stream, ensure_ascii=False, allow_nan=False)
            stream.flush()
            os.fsync(stream.fileno())
        if before_replace:
            before_replace()
        if replace:
            os.replace(tmp, destination)
        else:
            # Atomic create-only publication, even for competing initializations.
            os.link(tmp, destination)
    finally:
        tmp.unlink(missing_ok=True)
