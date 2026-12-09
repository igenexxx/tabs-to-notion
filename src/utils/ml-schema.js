/**
 * Single Source of Truth (SSOT) for ML Categories, Input Formatting,
 * Bilingual Domain Aliases, and FunctionGemma Tool Declarations.
 */

import { extractDomain } from './domain-utils.js';

export const ML_MODEL_CATALOG = Object.freeze({
  tab_classifier: {
    key: 'tab_classifier',
    label: 'Tab Topic Classifier',
    sizeMb: 28,
    localDir: 'models/tab-topic-tiny-onnx',
    hfRepoId: 'igenexxx/tabs-topic-tiny-onnx',
    dtype: 'q8',
    requiredFile: 'onnx/model_quantized.onnx',
    files: Object.freeze([
      'config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/model_quantized.onnx'
    ])
  },
  functiongemma: {
    key: 'functiongemma',
    label: 'FunctionGemma 270M',
    sizeMb: 425,
    localDir: 'models/functiongemma-270m-tabs',
    hfRepoId: 'igenexxx/tabs-functiongemma-270m-onnx',
    dtype: 'q4f16',
    requiredFile: 'onnx/model_q4f16.onnx_data',
    files: Object.freeze([
      'config.json',
      'generation_config.json',
      'chat_template.jinja',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/model_q4f16.onnx',
      'onnx/model_q4f16.onnx_data'
    ])
  }
});

export const SMART_TAB_CATEGORIES = [
  { id: 'dev_code', labelId: 0, title: 'Dev & Code', color: 'blue', icon: 'code' },
  { id: 'ai_research', labelId: 1, title: 'AI & Research', color: 'purple', icon: 'spark' },
  { id: 'work_comms', labelId: 2, title: 'Mail & Workspace', color: 'cyan', icon: 'mail' },
  { id: 'shopping', labelId: 3, title: 'Shopping & Deals', color: 'orange', icon: 'shopping' },
  { id: 'media_social', labelId: 4, title: 'Media & Social', color: 'red', icon: 'play' },
  { id: 'finance', labelId: 5, title: 'Finance & Banking', color: 'green', icon: 'payments' },
  { id: 'hardware_3d', labelId: 6, title: '3D & Hardware', color: 'yellow', icon: 'memory' },
  { id: 'news_reading', labelId: 7, title: 'News & Articles', color: 'grey', icon: 'article' }
];

export const SMART_CATEGORY_BY_ID = Object.freeze(
  Object.fromEntries(SMART_TAB_CATEGORIES.map((cat) => [cat.id, cat]))
);

export const SMART_CATEGORY_BY_LABEL_ID = Object.freeze(
  Object.fromEntries(SMART_TAB_CATEGORIES.map((cat) => [cat.labelId, cat]))
);

export const DOMAIN_QUERY_ALIASES = Object.freeze({
  gmail: ['gmail', 'mail.google.com'],
  mail: ['mail.google.com', 'gmail', 'outlook', 'proton.me', 'mail.ru'],
  почта: ['mail.google.com', 'gmail', 'outlook', 'proton.me', 'mail.ru'],
  почт: ['mail.google.com', 'gmail', 'outlook', 'proton.me', 'mail.ru'],
  почтой: ['mail.google.com', 'gmail', 'outlook', 'proton.me', 'mail.ru'],
  мейл: ['mail.google.com', 'gmail', 'outlook', 'proton.me', 'mail.ru'],
  youtube: ['youtube.com', 'youtu.be'],
  ютуб: ['youtube.com', 'youtu.be'],
  ютубом: ['youtube.com', 'youtu.be'],
  github: ['github.com', 'gist.github.com'],
  гит: ['github.com', 'gitlab.com'],
  гитхаб: ['github.com', 'gist.github.com'],
  docs: ['docs.google.com', 'notion.so', 'confluence'],
  доки: ['docs.google.com', 'notion.so'],
  'гугл доки': ['docs.google.com'],
  telegram: ['telegram', 't.me', 'web.telegram.org'],
  телега: ['telegram', 't.me', 'web.telegram.org'],
  телеграм: ['telegram', 't.me', 'web.telegram.org'],
  телеграмом: ['telegram', 't.me', 'web.telegram.org']
});

export const FUNCTIONGEMMA_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'group_tabs',
      description: 'Group open browser tabs either semantically by topic or strictly by domain.',
      parameters: {
        type: 'OBJECT',
        properties: {
          strategy: {
            type: 'STRING',
            enum: ['semantic', 'domain'],
            description: 'Grouping strategy: semantic topic classification or domain grouping.'
          }
        },
        required: ['strategy']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'close_tabs',
      description: 'Close open browser tabs matching a keyword, duplicate URLs, or stale/inactive tabs.',
      parameters: {
        type: 'OBJECT',
        properties: {
          mode: {
            type: 'STRING',
            enum: ['keyword', 'duplicates', 'stale'],
            description: 'Closure selection mode.'
          },
          query: {
            type: 'STRING',
            description: 'Optional domain or title keyword when mode is keyword.'
          }
        },
        required: ['mode']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'filter_tabs',
      description: 'Filter visible tabs in the popup list by category or keyword.',
      parameters: {
        type: 'OBJECT',
        properties: {
          category: {
            type: 'STRING',
            enum: ['all', 'stale', 'heavy'],
            description: 'Diagnostic filter category.'
          },
          query: {
            type: 'STRING',
            description: 'Optional domain, title, or URL search keyword.'
          }
        },
        required: ['category']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'discard_tabs',
      description: 'Unload inactive or heavy memory tabs from RAM without closing them.',
      parameters: {
        type: 'OBJECT',
        properties: {
          heavy_only: {
            type: 'BOOLEAN',
            description: 'Whether to prefer discarding heavy memory tabs.'
          },
          query: {
            type: 'STRING',
            description: 'Optional keyword filter for tabs to discard.'
          }
        },
        required: []
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'analyze_tabs',
      description: 'Answer analytical questions about open tabs such as counts, oldest tabs, top domains, or summary.',
      parameters: {
        type: 'OBJECT',
        properties: {
          metric: {
            type: 'STRING',
            enum: ['count', 'oldest', 'top_domains', 'summary'],
            description: 'Analytics metric to compute.'
          },
          query: {
            type: 'STRING',
            description: 'Optional keyword or domain to count and filter.'
          }
        },
        required: ['metric']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_vault',
      description: 'Search or restore saved tabs in the Chrome Storage Vault.',
      parameters: {
        type: 'OBJECT',
        properties: {
          action: {
            type: 'STRING',
            enum: ['filter', 'restore'],
            description: 'Filter saved vault tabs or restore matching tabs.'
          },
          query: {
            type: 'STRING',
            description: 'Topic, keyword, or date phrase to search in Vault.'
          },
          pinned_only: {
            type: 'BOOLEAN',
            description: 'Restrict search to pinned saved tabs.'
          }
        },
        required: ['action']
      }
    }
  }
];

function extractCleanPathSegments(urlStr) {
  if (!urlStr) return '';
  try {
    const parsed = new URL(urlStr);
    const segments = (parsed.pathname || '')
      .split('/')
      .map((seg) => decodeURIComponent(seg).trim())
      .filter((seg) => seg.length > 0)
      .filter((seg) => !/^[0-9a-f]{8,}$/i.test(seg))
      .filter((seg) => !/^[0-9a-f]{8}-[0-9a-f-]{12,}$/i.test(seg))
      .map((seg) => seg.replace(/[-_]+/g, ' '))
      .slice(0, 4);
    return segments.join(' ');
  } catch {
    return '';
  }
}

/**
 * Normalizes a tab or Vault item into the exact string representation used
 * during both Colab training and browser ONNX inference.
 */
export function formatTabClassifierInput(tab) {
  if (!tab || typeof tab !== 'object') return 'unknown |  | Untitled';
  const domain = String(tab.domain || extractDomain(tab.url) || 'unknown')
    .replace(/^www\./i, '')
    .toLowerCase();
  const cleanPath = extractCleanPathSegments(tab.url);
  const cleanTitle = String(tab.title || 'Untitled')
    .replace(/\s+/g, ' ')
    .trim();
  const combined = `${domain} | ${cleanPath} | ${cleanTitle}`;
  return combined.slice(0, 180);
}

export function expandDomainQueryTerms(query) {
  const clean = String(query || '').trim().toLowerCase();
  if (!clean) return [];
  const terms = new Set([clean]);
  if (DOMAIN_QUERY_ALIASES[clean]) {
    for (const alias of DOMAIN_QUERY_ALIASES[clean]) {
      terms.add(alias);
    }
  }
  for (const [key, aliases] of Object.entries(DOMAIN_QUERY_ALIASES)) {
    if (clean === key || (clean.length >= 4 && clean.includes(key))) {
      for (const alias of aliases) {
        terms.add(alias);
      }
    }
  }
  return Array.from(terms);
}
