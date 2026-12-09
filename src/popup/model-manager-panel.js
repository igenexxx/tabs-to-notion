/**
 * In-UI Hugging Face Model Download & Cache Manager Panel (Material 3, Zero Emoji, 100% English UI)
 */

import { escapeHtml } from '../utils/date-utils.js';
import { renderIcon } from './icons.js';

const STATE_META = {
  loaded: { label: 'Ready (Loaded)', cls: 'loaded' },
  local: { label: 'Local Bundle', cls: 'local' },
  cached: { label: 'Cached Offline', cls: 'cached' },
  not_downloaded: { label: 'Not Downloaded', cls: 'missing' }
};

function renderModelRows(models = [], listEl, onDownloadSingle) {
  if (!listEl) return;
  listEl.innerHTML = '';

  for (const model of models) {
    const meta = STATE_META[model.state] || STATE_META.not_downloaded;
    const isAvailable = model.state === 'loaded' || model.state === 'local' || model.state === 'cached';
    const sizeInfo = model.cachedMb > 0 ? `${model.cachedMb} MB cached` : `~${model.sizeMb} MB`;

    const row = document.createElement('div');
    row.className = 'model-row';
    row.innerHTML = `
      <div class="model-row-info">
        <div class="model-row-title">${escapeHtml(model.label)}</div>
        <div class="model-row-sub">${escapeHtml(model.hfRepoId)} · ${escapeHtml(sizeInfo)}</div>
      </div>
      <div class="model-row-actions">
        <span class="model-state-pill ${meta.cls}">${meta.label}</span>
        <button class="btn-mini-action model-dl-btn" data-model-key="${escapeHtml(model.key)}" title="${isAvailable ? 'Reload or verify model' : 'Download model from Hugging Face Hub'}">
          ${renderIcon(isAvailable ? 'refresh' : 'download', 'md-icon--xs')}
        </button>
      </div>
    `;

    const dlBtn = row.querySelector('.model-dl-btn');
    dlBtn?.addEventListener('click', () => onDownloadSingle(model.key));
    listEl.appendChild(row);
  }
}

export function initModelManagerPanel(elements, callbacks) {
  const {
    btnToggleModels,
    modelsManagerPanel,
    modelsDeviceBadge,
    modelsListEl,
    modelsProgressWrap,
    modelsProgressFill,
    modelsProgressText,
    btnDownloadAllModels,
    btnClearModelsCache
  } = elements;
  const { showToast } = callbacks;

  let isDownloading = false;

  function applyDownloadProgress(msg) {
    if (!msg) return;
    if (modelsProgressWrap) modelsProgressWrap.classList.remove('hidden');
    const pct = Number(msg.progress || 0);
    if (modelsProgressFill) modelsProgressFill.style.width = `${pct}%`;
    if (modelsProgressText) {
      const shortFile = String(msg.file || msg.modelKey || 'weights').split('/').pop();
      const mbLabel = msg.totalMb > 0 ? ` (${msg.loadedMb}/${msg.totalMb} MB)` : '';
      modelsProgressText.textContent = `${msg.modelKey || 'model'}: ${shortFile} · ${pct}%${mbLabel}`;
    }
  }

  function setBusy(busy) {
    isDownloading = busy;
    if (btnDownloadAllModels) {
      btnDownloadAllModels.disabled = busy;
      btnDownloadAllModels.innerHTML = busy
        ? `${renderIcon('spinner', 'md-icon--spin')}<span>Downloading...</span>`
        : `${renderIcon('download')}<span>Download Models</span>`;
    }
    if (btnClearModelsCache) btnClearModelsCache.disabled = busy;
    modelsListEl?.querySelectorAll('.model-dl-btn').forEach((b) => {
      b.disabled = busy;
    });
  }

  async function refreshModelsStatus() {
    if (modelsListEl) {
      modelsListEl.innerHTML = '<div class="model-loading-note">Checking local &amp; Browser Cache status...</div>';
    }
    try {
      const res = await chrome.runtime.sendMessage({ action: 'GET_ML_MODELS_STATUS' });
      if (!res || !res.ok) throw new Error(res?.error || 'Failed to query ML status');
      if (modelsDeviceBadge) {
        modelsDeviceBadge.textContent = res.hasWebGpu ? 'WebGPU Ready' : 'WASM CPU';
        modelsDeviceBadge.className = `model-device-badge ${res.hasWebGpu ? 'webgpu' : 'wasm'}`;
      }
      renderModelRows(res.models || [], modelsListEl, (key) => triggerDownload(key));
      if (res.activeDownload?.inProgress) {
        setBusy(true);
        applyDownloadProgress(res.activeDownload);
      }
    } catch (err) {
      if (modelsListEl) {
        modelsListEl.innerHTML = `<div class="model-loading-note">Status check failed: ${escapeHtml(err.message)}</div>`;
      }
    }
  }

  async function triggerDownload(modelKey = 'all') {
    if (isDownloading) return;
    setBusy(true);
    if (modelsProgressWrap) modelsProgressWrap.classList.remove('hidden');
    if (modelsProgressFill) modelsProgressFill.style.width = '4%';
    if (modelsProgressText) modelsProgressText.textContent = 'Connecting to Hugging Face Hub...';

    try {
      const res = await chrome.runtime.sendMessage({
        action: 'DOWNLOAD_ML_MODELS',
        modelKey
      });
      if (!res || !res.ok) throw new Error(res?.error || 'Model download failed');
      if (modelsProgressFill) modelsProgressFill.style.width = '100%';
      if (modelsProgressText) modelsProgressText.textContent = 'Models ready & cached locally!';
      renderModelRows(res.models || [], modelsListEl, (k) => triggerDownload(k));
      showToast('Local AI models downloaded & cached!');
    } catch (err) {
      if (modelsProgressText) modelsProgressText.textContent = `Download error: ${err.message}`;
      showToast(err.message || 'Model download failed');
    } finally {
      setBusy(false);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || msg.target !== 'popup-ml-progress' || msg.type !== 'ML_DOWNLOAD_PROGRESS') {
        return false;
      }
      applyDownloadProgress(msg);
      return false;
    });
  }

  btnToggleModels?.addEventListener('click', () => {
    const isHidden = modelsManagerPanel?.classList.toggle('hidden');
    if (!isHidden) {
      refreshModelsStatus();
    }
  });

  btnDownloadAllModels?.addEventListener('click', () => triggerDownload('all'));

  btnClearModelsCache?.addEventListener('click', async () => {
    if (isDownloading) return;
    setBusy(true);
    try {
      const res = await chrome.runtime.sendMessage({
        action: 'CLEAR_ML_MODEL_CACHE',
        modelKey: 'all'
      });
      if (!res || !res.ok) throw new Error(res?.error || 'Failed to clear cache');
      if (modelsProgressWrap) modelsProgressWrap.classList.add('hidden');
      renderModelRows(res.models || [], modelsListEl, (k) => triggerDownload(k));
      showToast(`Cleared ${res.deletedEntries || 0} cached model file(s)!`);
    } catch (err) {
      showToast(err.message || 'Failed to clear model cache');
    } finally {
      setBusy(false);
    }
  });

  return { refreshModelsStatus };
}
