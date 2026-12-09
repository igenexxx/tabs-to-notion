"""Colab GPU training & quantized ONNX export for Smart Tab Topic Classifier + Vault Embedder."""

import json
import os
import shutil
import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import Dataset, DataLoader
from transformers import AutoTokenizer, AutoModelForSequenceClassification, get_cosine_schedule_with_warmup
import onnxruntime as ort
from onnxruntime.quantization import quantize_dynamic, QuantType

BASE_MODEL = "cointegrated/rubert-tiny2"
CATEGORIES = [
    "dev_code", "ai_research", "work_comms", "shopping",
    "media_social", "finance", "hardware_3d", "news_reading",
]


class TabTopicDataset(Dataset):
    def __init__(self, path, tokenizer, max_len=64):
        self.rows = []
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    self.rows.append(json.loads(line))
        self.enc = tokenizer(
            [r["text"] for r in self.rows],
            truncation=True,
            padding="max_length",
            max_length=max_len,
            return_tensors="pt",
        )
        self.labels = torch.tensor([r["label"] for r in self.rows], dtype=torch.long)

    def __len__(self):
        return len(self.rows)

    def __getitem__(self, idx):
        return {
            "input_ids": self.enc["input_ids"][idx],
            "attention_mask": self.enc["attention_mask"][idx],
            "token_type_ids": self.enc["token_type_ids"][idx],
            "labels": self.labels[idx],
        }


class DualHeadOnnxWrapper(nn.Module):
    """Exports both classification logits and L2-normalized mean-pooled embeddings."""

    def __init__(self, seq_model):
        super().__init__()
        self.bert = seq_model.bert
        self.dropout = seq_model.dropout
        self.classifier = seq_model.classifier

    def forward(self, input_ids, attention_mask, token_type_ids):
        outputs = self.bert(
            input_ids=input_ids,
            attention_mask=attention_mask,
            token_type_ids=token_type_ids,
            return_dict=True,
        )
        cls_out = outputs.pooler_output
        logits = self.classifier(self.dropout(cls_out))

        mask = attention_mask.unsqueeze(-1).type_as(outputs.last_hidden_state)
        summed = torch.sum(outputs.last_hidden_state * mask, dim=1)
        counts = torch.clamp(mask.sum(dim=1), min=1e-9)
        mean_pooled = F.normalize(summed / counts, p=2, dim=1)
        return logits, mean_pooled


def compute_macro_f1(y_true, y_pred, num_classes=8):
    f1s = []
    for c in range(num_classes):
        tp = sum(1 for t, p in zip(y_true, y_pred) if t == c and p == c)
        fp = sum(1 for t, p in zip(y_true, y_pred) if t != c and p == c)
        fn = sum(1 for t, p in zip(y_true, y_pred) if t == c and p != c)
        denom = 2 * tp + fp + fn
        f1s.append((2 * tp / denom) if denom > 0 else 0.0)
    return float(np.mean(f1s))


def evaluate(model, loader, device):
    model.eval()
    preds, trues = [], []
    with torch.no_grad():
        for batch in loader:
            out = model(
                input_ids=batch["input_ids"].to(device),
                attention_mask=batch["attention_mask"].to(device),
                token_type_ids=batch["token_type_ids"].to(device),
            )
            preds.extend(out.logits.argmax(dim=-1).cpu().tolist())
            trues.extend(batch["labels"].tolist())
    acc = sum(1 for t, p in zip(trues, preds) if t == p) / max(1, len(trues))
    return acc, compute_macro_f1(trues, preds, len(CATEGORIES))


def main():
    work_dir = "/content"
    train_path = os.path.join(work_dir, "tab_topics_train.jsonl")
    val_path = os.path.join(work_dir, "tab_topics_val.jsonl")
    export_dir = os.path.join(work_dir, "tab-topic-tiny-onnx")
    onnx_dir = os.path.join(export_dir, "onnx")
    os.makedirs(onnx_dir, exist_ok=True)

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"[TabClassifier] Using device: {device}")

    id2label = {i: c for i, c in enumerate(CATEGORIES)}
    label2id = {c: i for i, c in enumerate(CATEGORIES)}
    tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL)
    model = AutoModelForSequenceClassification.from_pretrained(
        BASE_MODEL, num_labels=len(CATEGORIES), id2label=id2label, label2id=label2id
    ).to(device)

    train_ds = TabTopicDataset(train_path, tokenizer)
    val_ds = TabTopicDataset(val_path, tokenizer)
    train_loader = DataLoader(train_ds, batch_size=64, shuffle=True)
    val_loader = DataLoader(val_ds, batch_size=64, shuffle=False)

    epochs = 6
    optimizer = torch.optim.AdamW(model.parameters(), lr=5e-5, weight_decay=0.01)
    total_steps = len(train_loader) * epochs
    scheduler = get_cosine_schedule_with_warmup(optimizer, int(total_steps * 0.1), total_steps)

    best_acc, best_f1 = 0.0, 0.0
    best_state = None
    for ep in range(1, epochs + 1):
        model.train()
        total_loss = 0.0
        for batch in train_loader:
            optimizer.zero_grad()
            out = model(
                input_ids=batch["input_ids"].to(device),
                attention_mask=batch["attention_mask"].to(device),
                token_type_ids=batch["token_type_ids"].to(device),
                labels=batch["labels"].to(device),
            )
            out.loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            optimizer.step()
            scheduler.step()
            total_loss += out.loss.item()
        acc, f1 = evaluate(model, val_loader, device)
        print(f"Epoch {ep}/{epochs} | loss={total_loss/len(train_loader):.4f} | val_acc={acc:.4f} | val_f1={f1:.4f}")
        if acc >= best_acc:
            best_acc, best_f1 = acc, f1
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    if best_state is not None:
        model.load_state_dict(best_state)

    model_cpu = model.to("cpu").eval()
    tokenizer.save_pretrained(export_dir)
    model_cpu.config.save_pretrained(export_dir)

    fp32_path = os.path.join(onnx_dir, "model.onnx")
    quant_path = os.path.join(onnx_dir, "model_quantized.onnx")

    wrapper = DualHeadOnnxWrapper(model_cpu).eval()
    dummy = tokenizer("github.com | pull 1 | Fix bug", return_tensors="pt", padding="max_length", max_length=32)
    with torch.no_grad():
        torch.onnx.export(
            wrapper,
            (dummy["input_ids"], dummy["attention_mask"], dummy["token_type_ids"]),
            fp32_path,
            input_names=["input_ids", "attention_mask", "token_type_ids"],
            output_names=["logits", "sentence_embedding"],
            dynamic_axes={
                "input_ids": {0: "batch", 1: "seq"},
                "attention_mask": {0: "batch", 1: "seq"},
                "token_type_ids": {0: "batch", 1: "seq"},
                "logits": {0: "batch"},
                "sentence_embedding": {0: "batch"},
            },
            opset_version=14,
            dynamo=False,
        )

    quantize_dynamic(fp32_path, quant_path, weight_type=QuantType.QUInt8)
    os.remove(fp32_path)

    # Validate quantized ONNX accuracy
    sess = ort.InferenceSession(quant_path, providers=["CPUExecutionProvider"])
    onnx_preds, onnx_trues = [], []
    emb_norm_ok = True
    for batch in val_loader:
        logits, embs = sess.run(
            ["logits", "sentence_embedding"],
            {
                "input_ids": batch["input_ids"].numpy(),
                "attention_mask": batch["attention_mask"].numpy(),
                "token_type_ids": batch["token_type_ids"].numpy(),
            },
        )
        onnx_preds.extend(np.argmax(logits, axis=-1).tolist())
        onnx_trues.extend(batch["labels"].numpy().tolist())
        norms = np.linalg.norm(embs, axis=-1)
        if not np.allclose(norms, 1.0, atol=1e-2):
            emb_norm_ok = False

    onnx_acc = sum(1 for t, p in zip(onnx_trues, onnx_preds) if t == p) / max(1, len(onnx_trues))
    onnx_f1 = compute_macro_f1(onnx_trues, onnx_preds, len(CATEGORIES))
    size_mb = os.path.getsize(quant_path) / (1024 * 1024)
    print(f"[TabClassifier ONNX] acc={onnx_acc:.4f} f1={onnx_f1:.4f} size={size_mb:.2f} MB emb_norm_ok={emb_norm_ok}")

    metrics = {
        "base_model": BASE_MODEL,
        "num_categories": len(CATEGORIES),
        "val_samples": len(val_ds),
        "fp32_val_accuracy": round(best_acc, 4),
        "fp32_val_macro_f1": round(best_f1, 4),
        "onnx_quantized_val_accuracy": round(onnx_acc, 4),
        "onnx_quantized_val_macro_f1": round(onnx_f1, 4),
        "onnx_size_mb": round(size_mb, 2),
        "embedding_dim": int(embs.shape[-1]),
        "embedding_l2_normalized": bool(emb_norm_ok),
    }
    os.makedirs(os.path.join(work_dir, "reports"), exist_ok=True)
    with open(os.path.join(work_dir, "reports", "tab_classifier_metrics.json"), "w", encoding="utf-8") as f:
        json.dump(metrics, f, indent=2)

    assert onnx_acc >= 0.90, f"Quantized ONNX accuracy {onnx_acc} below 0.90!"


if __name__ == "__main__":
    main()
