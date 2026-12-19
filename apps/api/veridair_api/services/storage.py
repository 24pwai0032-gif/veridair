"""Object store. Local files in development; a bucket can implement the same four methods."""

from __future__ import annotations

from pathlib import Path


class LocalStore:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()

    def path(self, key: str) -> Path:
        path = (self.root / key).resolve()
        if not path.is_relative_to(self.root):
            raise ValueError("Object key leaves the store")
        return path

    def new(self, key: str) -> Path:
        """Path for a new object, with its folder created."""
        path = self.path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def exists(self, key: str) -> bool:
        return self.path(key).is_file()

    def delete(self, key: str) -> None:
        self.path(key).unlink(missing_ok=True)
