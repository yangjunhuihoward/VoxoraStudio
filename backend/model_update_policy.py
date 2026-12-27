"""Data formats and source-specific limits for Local Models updates."""

from production_engines import CANARY, CANARY_QWEN, CHATTERBOX, GPT_SOVITS, PARAKEET


WHISPER_MODELS = {"whisper-small", "whisper-medium", "whisper-large-v3-turbo", "whisper-tiny-en"}
HUB_INSTALL_MODELS = WHISPER_MODELS | {PARAKEET, CHATTERBOX}
HUB_CHECK_ONLY = {
    "kokoro-82m": "composite",
    CANARY: "conversion_review",
    CANARY_QWEN: "conversion_review",
    GPT_SOVITS: "composite",
}

WHISPER_REQUIRED = {"model.bin", "config.json", "tokenizer.json"}
WHISPER_VOCABULARY = {"vocabulary.json", "vocabulary.txt"}
WEIGHT_SUFFIXES = (".safetensors", ".onnx", ".bin")


def model_files(definition):
    if definition.id in WHISPER_MODELS:
        required = WHISPER_REQUIRED | set(definition.support_files)
        return required, required | WHISPER_VOCABULARY | {"preprocessor_config.json"}
    required = {path for path, _, _ in definition.pinned_artifacts()} | set(definition.support_files)
    return required, required


def valid_files(names, required, allowed, *, whisper=False):
    return required <= names <= allowed and (not whisper or len(names & WHISPER_VOCABULARY) == 1)
