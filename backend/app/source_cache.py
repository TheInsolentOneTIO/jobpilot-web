import asyncio
import json
import time
from collections import OrderedDict

FRESH_SECONDS = 15 * 60
MAX_AGE_SECONDS = 24 * 60 * 60
MAX_ENTRIES = 64
MAX_BYTES = 16 * 1024 * 1024
MAX_PENDING = 32


class SourcePageCache:
    """Per-process cache of validated upstream pages, measured in serialized bytes."""

    def __init__(self):
        self.entries = OrderedDict()
        self.pending = {}
        self.size = 0

    def _remove(self, key):
        self.size -= len(self.entries.pop(key)[0])

    async def get(self, key, load):
        now = time.time()
        for expired in [k for k, (_, stamp) in self.entries.items() if now - stamp >= MAX_AGE_SECONDS]:
            self._remove(expired)
        cached = self.entries.get(key)
        if cached:
            self.entries.move_to_end(key)
            if now - cached[1] < FRESH_SECONDS:
                return json.loads(cached[0]), None, cached[1], "cache"
        task = self.pending.get(key)
        if task is None:
            if len(self.pending) >= MAX_PENDING:
                error = {"source": "Работа России", "status": 503, "detail": "Source busy"}
                if cached:
                    return json.loads(cached[0]), error, cached[1], "cache"
                return None, error, None, None
            task = self.pending[key] = asyncio.create_task(self._refresh(key, load))
            task.add_done_callback(lambda done: None if done.cancelled() else done.exception())
        page, error, stamp = await asyncio.shield(task)
        if error and cached and time.time() - cached[1] < MAX_AGE_SECONDS:
            return json.loads(cached[0]), error, cached[1], "cache"
        return page, error, stamp, "fresh" if page is not None else None

    async def _refresh(self, key, load):
        try:
            page, error = await load()
            if error:
                return None, error, None
            stamp = time.time()
            data = json.dumps(page, ensure_ascii=False, separators=(",", ":")).encode()
            if key in self.entries:
                self._remove(key)
            if len(data) <= MAX_BYTES:
                while len(self.entries) >= MAX_ENTRIES or self.size + len(data) > MAX_BYTES:
                    self._remove(next(iter(self.entries)))
                self.entries[key] = (data, stamp)
                self.size += len(data)
            return page, None, stamp
        finally:
            self.pending.pop(key, None)

    async def close(self):
        tasks = list(self.pending.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
