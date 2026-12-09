"""Colab GPU LoRA fine-tuning for FunctionGemma 270M on bilingual RU+EN tab commands."""

import json
import os
import re
import torch
from torch.utils.data import Dataset, DataLoader
from transformers import AutoTokenizer, AutoModelForCausalLM, get_cosine_schedule_with_warmup
from peft import LoraConfig, get_peft_model

BASE_MODEL = "unsloth/functiongemma-270m-it"
DEV_SYSTEM_PROMPT = "You are a model that can do function calling with the following functions"

TOOLS = [
    {"type": "function", "function": {"name": "group_tabs", "description": "Group open browser tabs either semantically by topic or strictly by domain.", "parameters": {"type": "OBJECT", "properties": {"strategy": {"type": "STRING", "enum": ["semantic", "domain"], "description": "Grouping strategy."}}, "required": ["strategy"]}}},
    {"type": "function", "function": {"name": "close_tabs", "description": "Close open browser tabs matching a keyword, duplicate URLs, or stale tabs.", "parameters": {"type": "OBJECT", "properties": {"mode": {"type": "STRING", "enum": ["keyword", "duplicates", "stale"], "description": "Closure mode."}, "query": {"type": "STRING", "description": "Domain or keyword."}}, "required": ["mode"]}}},
    {"type": "function", "function": {"name": "filter_tabs", "description": "Filter visible tabs by category or keyword.", "parameters": {"type": "OBJECT", "properties": {"category": {"type": "STRING", "enum": ["all", "stale", "heavy"], "description": "Category filter."}, "query": {"type": "STRING", "description": "Search keyword."}}, "required": ["category"]}}},
    {"type": "function", "function": {"name": "discard_tabs", "description": "Unload inactive or heavy memory tabs from RAM.", "parameters": {"type": "OBJECT", "properties": {"heavy_only": {"type": "BOOLEAN", "description": "Prefer heavy tabs."}, "query": {"type": "STRING", "description": "Keyword filter."}}, "required": []}}},
    {"type": "function", "function": {"name": "analyze_tabs", "description": "Answer analytical questions about open tabs.", "parameters": {"type": "OBJECT", "properties": {"metric": {"type": "STRING", "enum": ["count", "oldest", "top_domains", "summary"], "description": "Metric."}, "query": {"type": "STRING", "description": "Keyword to count."}}, "required": ["metric"]}}},
    {"type": "function", "function": {"name": "search_vault", "description": "Search or restore saved tabs in Chrome Storage Vault.", "parameters": {"type": "OBJECT", "properties": {"action": {"type": "STRING", "enum": ["filter", "restore"], "description": "Vault action."}, "query": {"type": "STRING", "description": "Search query."}, "pinned_only": {"type": "BOOLEAN", "description": "Pinned only."}}, "required": ["action"]}}},
]


def format_tool_call_target(tool_name, tool_args):
    parts = []
    for k in sorted(tool_args.keys()):
        v = tool_args[k]
        if isinstance(v, bool):
            parts.append(f"{k}:{'true' if v else 'false'}")
        elif isinstance(v, str):
            parts.append(f"{k}:<escape>{v}<escape>")
        else:
            parts.append(f"{k}:{v}")
    return f"<start_function_call>call:{tool_name}{{{','.join(parts)}}}<end_function_call><end_of_turn>"


class FunctionGemmaDataset(Dataset):
    def __init__(self, path, tokenizer, max_len=1024):
        self.samples = []
        with open(path, "r", encoding="utf-8") as f:
            for line in f:
                if line.strip():
                    self.samples.append(json.loads(line))
        self.tokenizer = tokenizer
        self.max_len = max_len

    def __len__(self):
        return len(self.samples)

    def __getitem__(self, idx):
        row = self.samples[idx]
        prompt_str = self.tokenizer.apply_chat_template(
            [
                {"role": "developer", "content": DEV_SYSTEM_PROMPT},
                {"role": "user", "content": row["user"]},
            ],
            tools=TOOLS,
            tokenize=False,
            add_generation_prompt=True,
        )
        target_str = format_tool_call_target(row["tool_name"], row["tool_args"])
        prompt_ids = self.tokenizer(prompt_str, add_special_tokens=False)["input_ids"]
        target_ids = self.tokenizer(target_str, add_special_tokens=False)["input_ids"]
        assert len(target_ids) >= 4, f"Target too short: {target_ids}"
        full_ids = (prompt_ids + target_ids)[:self.max_len]
        labels = ([-100] * len(prompt_ids) + target_ids)[:self.max_len]
        assert any(lbl != -100 for lbl in labels), f"All labels masked! prompt_len={len(prompt_ids)}"
        return {"input_ids": full_ids, "labels": labels}


def make_collate_fn(pad_id):
    def collate_batch(batch):
        max_len = max(len(x["input_ids"]) for x in batch)
        input_ids, attn_mask, labels = [], [], []
        for x in batch:
            pad_n = max_len - len(x["input_ids"])
            input_ids.append(x["input_ids"] + [pad_id] * pad_n)
            attn_mask.append([1] * len(x["input_ids"]) + [0] * pad_n)
            labels.append(x["labels"] + [-100] * pad_n)
        return {
            "input_ids": torch.tensor(input_ids, dtype=torch.long),
            "attention_mask": torch.tensor(attn_mask, dtype=torch.long),
            "labels": torch.tensor(labels, dtype=torch.long),
        }
    return collate_batch


def parse_call(text):
    m = re.search(r"<start_function_call>call:([a-zA-Z0-9_]+)\{([^}]*)\}", text)
    if not m:
        return None, {}
    name, body = m.group(1), m.group(2)
    args = {}
    for km in re.finditer(r"([a-zA-Z0-9_]+):(?:<escape>([\s\S]*?)<escape>|(true|false|-?\d+(?:\.\d+)?))", body):
        k = km.group(1)
        if km.group(2) is not None:
            args[k] = km.group(2)
        elif km.group(3) in ("true", "false"):
            args[k] = km.group(3) == "true"
        else:
            args[k] = float(km.group(3)) if "." in km.group(3) else int(km.group(3))
    return name, args


def evaluate_generation(model, tokenizer, val_rows, device, limit=60):
    model.eval()
    subset = val_rows[:limit]
    name_ok, exact_ok = 0, 0
    samples_preview = []
    for idx, row in enumerate(subset, 1):
        prompt_str = tokenizer.apply_chat_template(
            [
                {"role": "developer", "content": DEV_SYSTEM_PROMPT},
                {"role": "user", "content": row["user"]},
            ],
            tools=TOOLS,
            tokenize=False,
            add_generation_prompt=True,
        )
        enc = tokenizer(prompt_str, add_special_tokens=False, return_tensors="pt").to(device)
        with torch.no_grad():
            out_ids = model.generate(**enc, max_new_tokens=48, do_sample=False)
        gen_text = tokenizer.decode(out_ids[0][enc["input_ids"].shape[1]:], skip_special_tokens=False)
        pred_name, pred_args = parse_call(gen_text)
        if pred_name == row["tool_name"]:
            name_ok += 1
        if pred_name == row["tool_name"] and pred_args == row["tool_args"]:
            exact_ok += 1
        if len(samples_preview) < 8:
            samples_preview.append({"user": row["user"], "expected": [row["tool_name"], row["tool_args"]], "pred": [pred_name, pred_args], "raw": gen_text[:140]})
        if idx % 15 == 0 or idx == len(subset):
            print(f"  Eval {idx}/{len(subset)} | tool_acc={name_ok/idx:.3f}", flush=True)
    n = max(1, len(subset))
    return name_ok / n, exact_ok / n, samples_preview


def main():
    work_dir = "/content"
    train_path = os.path.join(work_dir, "functiongemma_train.jsonl")
    val_path = os.path.join(work_dir, "functiongemma_val.jsonl")
    merged_dir = os.path.join(work_dir, "merged_functiongemma")

    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    dtype = torch.bfloat16 if torch.cuda.is_available() else torch.float32
    print(f"[FunctionGemma] device={device} dtype={dtype}", flush=True)

    tokenizer = AutoTokenizer.from_pretrained(BASE_MODEL)
    model = AutoModelForCausalLM.from_pretrained(BASE_MODEL, dtype=dtype).to(device)

    lora_cfg = LoraConfig(
        r=16, lora_alpha=32, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()

    train_ds = FunctionGemmaDataset(train_path, tokenizer, max_len=1024)
    print(f"[FunctionGemma] Sample #0 len={len(train_ds[0]['input_ids'])} tokens", flush=True)
    with open(val_path, "r", encoding="utf-8") as f:
        val_rows = [json.loads(line) for line in f if line.strip()]

    pad_id = tokenizer.pad_token_id or 0
    batch_size = 2
    grad_accum = 4
    loader = DataLoader(train_ds, batch_size=batch_size, shuffle=True, collate_fn=make_collate_fn(pad_id))
    epochs = 3
    optimizer = torch.optim.AdamW(model.parameters(), lr=1.5e-4, weight_decay=0.01)
    total_opt_steps = max(1, (len(loader) // grad_accum) * epochs)
    scheduler = get_cosine_schedule_with_warmup(optimizer, int(total_opt_steps * 0.08), total_opt_steps)

    for ep in range(1, epochs + 1):
        model.train()
        loss_sum = 0.0
        optimizer.zero_grad()
        for step, batch in enumerate(loader, 1):
            out = model(
                input_ids=batch["input_ids"].to(device),
                attention_mask=batch["attention_mask"].to(device),
                labels=batch["labels"].to(device),
            )
            if torch.isnan(out.loss) or torch.isinf(out.loss):
                raise RuntimeError(f"NaN/Inf loss detected at epoch {ep} step {step}")
            loss_val = out.loss.item()
            (out.loss / grad_accum).backward()
            loss_sum += loss_val

            if step % grad_accum == 0 or step == len(loader):
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
                optimizer.step()
                scheduler.step()
                optimizer.zero_grad()

            if step % 80 == 0 or step == len(loader):
                print(f"  Epoch {ep} step {step}/{len(loader)} | loss={loss_val:.4f}", flush=True)
        print(f"Epoch {ep}/{epochs} | avg_loss={loss_sum/len(loader):.4f}", flush=True)

    tool_acc, exact_acc, preview = evaluate_generation(model, tokenizer, val_rows, device, limit=60)
    print(f"[FunctionGemma Eval] tool_name_acc={tool_acc:.4f} | full_exact_acc={exact_acc:.4f}", flush=True)
    for s in preview:
        print("  SAMPLE:", s, flush=True)

    merged = model.merge_and_unload()
    os.makedirs(merged_dir, exist_ok=True)
    merged.save_pretrained(merged_dir)
    tokenizer.save_pretrained(merged_dir)

    os.makedirs(os.path.join(work_dir, "reports"), exist_ok=True)
    metrics = {
        "base_model": BASE_MODEL,
        "train_samples": len(train_ds),
        "val_evaluated": min(60, len(val_rows)),
        "tool_name_accuracy": round(tool_acc, 4),
        "full_tool_and_args_accuracy": round(exact_acc, 4),
        "samples": preview,
    }
    with open(os.path.join(work_dir, "reports", "functiongemma_metrics.json"), "w", encoding="utf-8") as f:
        json.dump(metrics, f, indent=2, ensure_ascii=False)

    assert tool_acc >= 0.90, f"Tool accuracy {tool_acc} below 0.90!"


if __name__ == "__main__":
    main()
