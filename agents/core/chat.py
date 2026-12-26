"""Ollama chat settings for the two council entry points."""
from __future__ import annotations

import inspect


class BoundedChat:
    """Bound council generation without changing shared Ollama client settings."""

    def __init__(self, client, *, tokens: int, schema: dict | None = None):
        self.client = client
        self.schema = schema
        self.tokens = tokens

    def chat(self, **kwargs):
        # Older supported SDKs have no think argument.
        params = inspect.signature(self.client.chat).parameters
        if "think" in params or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
            kwargs["think"] = False
        if self.schema is not None:
            kwargs["format"] = self.schema
        kwargs["options"] = dict(kwargs.get("options", {}), temperature=0, num_predict=self.tokens)
        return self.client.chat(**kwargs)
