---
"effect": patch
---

Add experimental `LanguageModel.layerProviderTransformer` to wrap every language model provider request, and `AiError.RequestRejectedError` for requests refused locally. Update exhaustive matches on `AiErrorReason` to handle the new tag.
