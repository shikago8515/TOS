from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


ProviderName = Literal["rules", "openai-compatible"]


class ModelConfigPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: ProviderName
    endpoint: str = Field(default="", max_length=2048)
    model: str = Field(default="", max_length=128)
    timeoutSeconds: float = Field(default=12.0, ge=1.0, le=120.0)
    apiKey: str | None = Field(default=None, max_length=2048)
    clearApiKey: bool = False

    @model_validator(mode="after")
    def validate_key_instruction(self) -> "ModelConfigPatch":
        if self.clearApiKey and self.apiKey and self.apiKey.strip():
            raise ValueError("apiKey and clearApiKey cannot be used together")
        return self


class ModelConfigTestRequest(ModelConfigPatch):
    pass


class ModelConfigPublic(BaseModel):
    provider: ProviderName
    endpoint: str
    model: str
    timeoutSeconds: float
    hasApiKey: bool
    keyHint: str


class ModelConfigSnapshot(BaseModel):
    provider: ProviderName
    endpoint: str = ""
    model: str = ""
    timeoutSeconds: float = 12.0
    apiKey: str = ""

    def public(self) -> ModelConfigPublic:
        return ModelConfigPublic(
            provider=self.provider,
            endpoint=self.endpoint,
            model=self.model,
            timeoutSeconds=self.timeoutSeconds,
            hasApiKey=bool(self.apiKey),
            keyHint=f"****{self.apiKey[-4:]}" if self.apiKey else "",
        )
