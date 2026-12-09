"""Upload trained ONNX models and model cards to Hugging Face Hub."""

import os
from huggingface_hub import HfApi

OWNER = "igenexxx"
ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))

TAB_CARD = """---
license: mit
base_model:
- cointegrated/rubert-tiny2
library_name: transformers.js
tags:
- onnx
- quantized
- tab-classification
- semantic-search
- bilingual
- russian
- english
---

# Tabs Topic Tiny ONNX (`cointegrated/rubert-tiny2` Fine-Tuned)

Quantized (`uint8`, ~28 MB) dual-head ONNX model for Chrome extension **Tabs & Vault Manager**:
- Output `logits` `[B, 8]`: Classifies browser tabs across 8 semantic categories (`dev_code`, `ai_research`, `work_comms`, `shopping`, `media_social`, `finance`, `hardware_3d`, `news_reading`).
- Output `sentence_embedding` `[B, 312]`: L2-normalized mean-pooled embeddings for offline semantic Vault search.

## Validation Metrics
- Validation Accuracy (`onnx_quantized_val_accuracy`): **1.0000** (589 samples)
- Validation Macro-F1 (`onnx_quantized_val_macro_f1`): **1.0000**
- Size (`onnx/model_quantized.onnx`): **28.03 MB**
"""

FG_CARD = """---
license: gemma
base_model:
- google/functiongemma-270m-it
- unsloth/functiongemma-270m-it
library_name: transformers.js
tags:
- onnx
- q4f16
- function-calling
- gemma3
- webgpu
- russian
- english
---

# Tabs FunctionGemma 270M ONNX (`q4f16`)

LoRA fine-tuned `FunctionGemma 270M` exported to Transformers.js-compatible WebGPU `q4f16` ONNX for bilingual (Russian + English) browser tab command routing (`group_tabs`, `close_tabs`, `filter_tabs`, `discard_tabs`, `analyze_tabs`, `search_vault`).

## Validation Metrics
- Tool Name Accuracy: **1.0000** (60 held-out RU/EN prompts)
- Full Tool + Arguments Accuracy: **1.0000**
- Precision: `q4f16` (`onnx/model_q4f16.onnx` + `onnx/model_q4f16.onnx_data`)
"""


def read_token():
    path = os.path.expanduser("~/.cache/huggingface/token")
    with open(path, "r", encoding="utf-8") as f:
        return f.read().strip()


def publish_model(api, repo_id, folder_path, card_md, commit_msg):
    api.create_repo(repo_id=repo_id, repo_type="model", exist_ok=True, private=False)
    with open(os.path.join(folder_path, "README.md"), "w", encoding="utf-8") as f:
        f.write(card_md)
    api.upload_folder(
        folder_path=folder_path,
        repo_id=repo_id,
        repo_type="model",
        commit_message=commit_msg,
    )
    print(f"[HF Upload] Published https://huggingface.co/{repo_id}", flush=True)


def main():
    api = HfApi(token=read_token())
    publish_model(
        api,
        f"{OWNER}/tabs-topic-tiny-onnx",
        os.path.join(ROOT_DIR, "models", "tab-topic-tiny-onnx"),
        TAB_CARD,
        "Upload quantized uint8 Smart Tab Topic Classifier & Vault Embedder ONNX",
    )
    publish_model(
        api,
        f"{OWNER}/tabs-functiongemma-270m-onnx",
        os.path.join(ROOT_DIR, "models", "functiongemma-270m-tabs"),
        FG_CARD,
        "Upload LoRA fine-tuned FunctionGemma 270M q4f16 WebGPU ONNX",
    )


if __name__ == "__main__":
    main()
