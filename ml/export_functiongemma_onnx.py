"""Export merged FunctionGemma 270M to Transformers.js WebGPU q4f16 ONNX and verify."""

import json
import os
import shutil
import subprocess
import numpy as np
import torch
import onnx
from onnx import numpy_helper
from huggingface_hub import hf_hub_download
from transformers import AutoModelForCausalLM, AutoTokenizer
import onnxruntime as ort
from onnxruntime.quantization.matmul_nbits_quantizer import MatMulNBitsQuantizer

COMMUNITY_REPO = "onnx-community/functiongemma-270m-it-ONNX"


def has_unsupported_web_ops(onnx_path):
    m = onnx.load(onnx_path, load_external_data=False)
    ops = {n.op_type for n in m.graph.node}
    return "GroupQueryAttention" in ops, ops


def try_builder_fp16(merged_dir, fp16_dir):
    os.makedirs(fp16_dir, exist_ok=True)
    cmd = [
        "python3", "-m", "onnxruntime_genai.models.builder",
        "-m", merged_dir, "-o", fp16_dir, "-p", "fp16", "-e", "cpu",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        print("[Export] builder failed:", res.stderr[-500:])
        return None
    for fn in os.listdir(fp16_dir):
        if fn.endswith(".onnx"):
            candidate = os.path.join(fp16_dir, fn)
            bad, ops = has_unsupported_web_ops(candidate)
            print(f"[Export] builder {fn} ops={sorted(ops)} unsupported_gqa={bad}")
            if not bad:
                return candidate
    return None


def map_node_to_pt_key(node_name):
    m_map = {
        "/lm_head/MatMul": "lm_head.weight",
    }
    if node_name in m_map:
        return m_map[node_name]
    if node_name.startswith("/model/layers."):
        parts = node_name.split("/")
        layer = parts[2]
        sub = parts[3] if len(parts) > 3 else ""
        proj = parts[4] if len(parts) > 4 else ""
        if sub == "attn" and proj in ("q_proj", "k_proj", "v_proj", "o_proj"):
            return f"model.{layer}.self_attn.{proj}.weight"
        if sub == "mlp" and proj in ("gate_proj", "up_proj", "down_proj"):
            return f"model.{layer}.mlp.{proj}.weight"
    return None


def build_explicit_weight_map(num_layers=18):
    """Map ONLY the 126 LoRA-tuned linear projections; leave frozen norms/embeddings untouched."""
    wmap = {}
    for i in range(num_layers):
        for proj in ("q_proj", "k_proj", "v_proj", "o_proj"):
            wmap[f"model.layers.{i}.attn.{proj}.MatMul.weight"] = f"model.layers.{i}.self_attn.{proj}.weight"
        for proj in ("gate_proj", "up_proj", "down_proj"):
            wmap[f"model.layers.{i}.mlp.{proj}.MatMul.weight"] = f"model.layers.{i}.mlp.{proj}.weight"
    return wmap


def replace_initializer(init, pt_w, replaced_names):
    if init.name in replaced_names:
        return False
    arr = numpy_helper.to_array(init)
    if pt_w.shape == arr.shape:
        init.CopyFrom(numpy_helper.from_array(pt_w.astype(arr.dtype), init.name))
        replaced_names.add(init.name)
        return True
    if pt_w.T.shape == arr.shape:
        init.CopyFrom(numpy_helper.from_array(pt_w.T.astype(arr.dtype), init.name))
        replaced_names.add(init.name)
        return True
    return False


def transplant_weights_into_community_fp16(merged_dir, fp16_dir):
    os.makedirs(fp16_dir, exist_ok=True)
    base_onnx = hf_hub_download(COMMUNITY_REPO, "onnx/model_fp16.onnx")
    base_data = hf_hub_download(COMMUNITY_REPO, "onnx/model_fp16.onnx_data")
    local_onnx = os.path.join(fp16_dir, "model_fp16.onnx")
    local_data = os.path.join(fp16_dir, "model_fp16.onnx_data")
    shutil.copy(base_onnx, local_onnx)
    shutil.copy(base_data, local_data)

    pt_model = AutoModelForCausalLM.from_pretrained(merged_dir, dtype=torch.bfloat16)
    sd = {k: v.detach().cpu().float().numpy().astype(np.float16) for k, v in pt_model.state_dict().items()}

    model = onnx.load(local_onnx, load_external_data=True)
    explicit_map = build_explicit_weight_map(pt_model.config.num_hidden_layers)
    replaced_names = set()

    for init in model.graph.initializer:
        if init.name in explicit_map and explicit_map[init.name] in sd:
            replace_initializer(init, sd[explicit_map[init.name]], replaced_names)

    print(f"[Export] Transplanted {len(replaced_names)} LoRA projection tensors into community fp16 ONNX graph.", flush=True)
    assert len(replaced_names) == 126, f"Expected exact 126 LoRA tensors, got {len(replaced_names)}"
    out_fp16 = os.path.join(fp16_dir, "transplanted_fp16.onnx")
    print("[Export] Saving transplanted fp16 ONNX model...", flush=True)
    onnx.save_model(
        model, out_fp16,
        save_as_external_data=True, all_tensors_to_one_file=True,
        location="transplanted_fp16.onnx_data", size_threshold=1024,
    )
    return out_fp16


def quantize_to_q4f16(fp16_onnx_path, export_onnx_dir):
    os.makedirs(export_onnx_dir, exist_ok=True)
    out_q4_onnx = os.path.join(export_onnx_dir, "model_q4f16.onnx")
    print("[Export] Quantizing fp16 ONNX to q4f16 (MatMulNBitsQuantizer)...", flush=True)
    quant = MatMulNBitsQuantizer(
        model=fp16_onnx_path,
        bits=4,
        block_size=32,
        is_symmetric=True,
        accuracy_level=4,
        nodes_to_exclude=["/lm_head/MatMul"],
    )
    quant.process()
    quant.model.save_model_to_file(out_q4_onnx, use_external_data_format=True)
    print("[Export] Repacking external data into model_q4f16.onnx_data...", flush=True)
    # Normalize external data filename to model_q4f16.onnx_data
    m = onnx.load(out_q4_onnx, load_external_data=True)
    for fn in os.listdir(export_onnx_dir):
        if fn.startswith("model_q4f16") and fn != "model_q4f16.onnx":
            os.remove(os.path.join(export_onnx_dir, fn))
    onnx.save_model(
        m, out_q4_onnx,
        save_as_external_data=True, all_tensors_to_one_file=True,
        location="model_q4f16.onnx_data", size_threshold=1024,
    )
    return out_q4_onnx


def verify_onnx_forward(q4_onnx_path, merged_dir):
    from train_functiongemma import TOOLS, DEV_SYSTEM_PROMPT
    tok = AutoTokenizer.from_pretrained(merged_dir)
    prompt_str = tok.apply_chat_template(
        [{"role": "developer", "content": DEV_SYSTEM_PROMPT}, {"role": "user", "content": "сколько вкладок с gmail?"}],
        tools=TOOLS, tokenize=False, add_generation_prompt=True,
    )
    enc = tok(prompt_str, add_special_tokens=False, return_tensors="np")
    input_ids = enc["input_ids"].astype(np.int64)
    attention_mask = enc["attention_mask"].astype(np.int64)
    seq_len = input_ids.shape[1]

    sess = ort.InferenceSession(q4_onnx_path, providers=["CPUExecutionProvider"])
    inputs_meta = {i.name: i for i in sess.get_inputs()}
    feed = {"input_ids": input_ids, "attention_mask": attention_mask}
    if "position_ids" in inputs_meta:
        feed["position_ids"] = np.arange(seq_len, dtype=np.int64)[None, :]
    for name, meta in inputs_meta.items():
        if name.startswith("past_key_values."):
            dtype = np.float16 if "float16" in str(meta.type) else np.float32
            shape = [1 if isinstance(d, str) or d is None else int(d) for d in meta.shape]
            if len(shape) == 4:
                shape[2] = 0
            feed[name] = np.zeros(shape, dtype=dtype)
    outs = sess.run(None, feed)
    next_id = int(np.argmax(outs[0][0, -1]))
    next_tok = tok.decode([next_id], skip_special_tokens=False)
    print(f"[Export Verify] ONNX forward OK! logits={outs[0].shape} top1_next={repr(next_tok)}", flush=True)
    assert "start_function_call" in next_tok, f"Expected <start_function_call>, got {repr(next_tok)}"


def main():
    work_dir = "/content"
    merged_dir = os.path.join(work_dir, "merged_functiongemma")
    fp16_dir = os.path.join(work_dir, "fg_fp16")
    export_dir = os.path.join(work_dir, "functiongemma-270m-tabs")
    export_onnx_dir = os.path.join(export_dir, "onnx")

    fp16_onnx = try_builder_fp16(merged_dir, fp16_dir)
    if not fp16_onnx:
        print("[Export] Falling back to weight transplantation on verified community graph...")
        fp16_onnx = transplant_weights_into_community_fp16(merged_dir, fp16_dir)

    q4_onnx = quantize_to_q4f16(fp16_onnx, export_onnx_dir)
    verify_onnx_forward(q4_onnx, merged_dir)

    # Copy tokenizer and Transformers.js metadata
    for fn in ["tokenizer.json", "tokenizer_config.json", "chat_template.jinja", "generation_config.json"]:
        src = os.path.join(merged_dir, fn)
        if os.path.exists(src):
            shutil.copy(src, os.path.join(export_dir, fn))
        else:
            dl = hf_hub_download(COMMUNITY_REPO, fn)
            shutil.copy(dl, os.path.join(export_dir, fn))

    with open(os.path.join(merged_dir, "config.json"), "r", encoding="utf-8") as f:
        cfg = json.load(f)
    cfg["transformers.js_config"] = {
        "use_external_data_format": {"model_q4f16.onnx": 1},
        "kv_cache_dtype": {"q4f16": "float16", "fp16": "float16"},
    }
    with open(os.path.join(export_dir, "config.json"), "w", encoding="utf-8") as f:
        json.dump(cfg, f, indent=2)

    data_mb = os.path.getsize(os.path.join(export_onnx_dir, "model_q4f16.onnx_data")) / (1024 * 1024)
    print(f"[Export] Complete! model_q4f16.onnx_data = {data_mb:.2f} MB")


if __name__ == "__main__":
    main()
