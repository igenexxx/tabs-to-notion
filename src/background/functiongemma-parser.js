/**
 * FunctionGemma 270M Chat Template Formatter & <start_function_call> Output Parser
 */

import { FUNCTIONGEMMA_TOOLS } from '../utils/ml-schema.js';

function formatEscapedValue(value) {
  if (typeof value === 'string') return `<escape>${value}<escape>`;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return `[${value.map(formatEscapedValue).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.keys(value)
      .sort()
      .map((k) => `<escape>${k}<escape>:${formatEscapedValue(value[k])}`);
    return `{${entries.join(',')}}`;
  }
  return String(value);
}

function formatToolParameters(params) {
  if (!params || !params.properties) return '';
  const propKeys = Object.keys(params.properties).sort();
  const propChunks = propKeys.map((key) => {
    const val = params.properties[key] || {};
    const parts = [`description:<escape>${val.description || ''}<escape>`];
    const upperType = String(val.type || 'STRING').toUpperCase();
    if (upperType === 'STRING' && Array.isArray(val.enum) && val.enum.length > 0) {
      parts.push(`enum:${formatEscapedValue(val.enum)}`);
    }
    parts.push(`type:<escape>${upperType}<escape>`);
    return `${key}:{${parts.join(',')}}`;
  });

  const sections = [`properties:{${propChunks.join(',')}}`];
  if (Array.isArray(params.required) && params.required.length > 0) {
    const reqList = params.required.map((r) => `<escape>${r}<escape>`).join(',');
    sections.push(`required:[${reqList}]`);
  }
  if (params.type) {
    sections.push(`type:<escape>${String(params.type).toUpperCase()}<escape>`);
  }
  return `,parameters:{${sections.join(',')}}`;
}

export function formatFunctionDeclaration(tool) {
  const fn = tool?.function || tool;
  if (!fn || !fn.name) return '';
  const desc = fn.description || '';
  const paramsBlock = formatToolParameters(fn.parameters);
  return `<start_function_declaration>declaration:${fn.name}{description:<escape>${desc}<escape>${paramsBlock}}<end_function_declaration>`;
}

/**
 * Formats a prompt matching FunctionGemma's developer + tool declaration template.
 */
export function formatFunctionGemmaPrompt(userPrompt, tools = FUNCTIONGEMMA_TOOLS) {
  const declarations = (tools || []).map(formatFunctionDeclaration).join('');
  const cleanUser = String(userPrompt || '').trim();
  return (
    `<bos><start_of_turn>developer\n` +
    `You are a model that can do function calling with the following functions` +
    `${declarations}<end_of_turn>\n` +
    `<start_of_turn>user\n${cleanUser}<end_of_turn>\n` +
    `<start_of_turn>model\n`
  );
}

function parseScalarToken(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return trimmed.replace(/^["']|["']$/g, '');
}

/**
 * Parses FunctionGemma `<escape>...<escape>` key-value body safely even when
 * values contain colons, commas, quotes, Cyrillic text, or braces.
 */
function parseFunctionArgsBody(body) {
  const args = {};
  if (!body || typeof body !== 'string') return args;

  let i = 0;
  const len = body.length;
  while (i < len) {
    while (i < len && (body[i] === ',' || /\s/.test(body[i]))) i++;
    if (i >= len) break;

    const colonIdx = body.indexOf(':', i);
    if (colonIdx === -1) break;
    const key = body.slice(i, colonIdx).trim();
    i = colonIdx + 1;
    while (i < len && /\s/.test(body[i])) i++;
    if (!key) break;

    if (body.startsWith('<escape>', i)) {
      const valStart = i + '<escape>'.length;
      const valEnd = body.indexOf('<escape>', valStart);
      if (valEnd === -1) {
        args[key] = body.slice(valStart);
        break;
      }
      args[key] = body.slice(valStart, valEnd);
      i = valEnd + '<escape>'.length;
    } else {
      let endIdx = i;
      while (endIdx < len && body[endIdx] !== ',') endIdx++;
      args[key] = parseScalarToken(body.slice(i, endIdx));
      i = endIdx;
    }
  }
  return args;
}

function findMatchingBraceEnd(text, openBraceIdx) {
  let i = openBraceIdx + 1;
  let depth = 1;
  while (i < text.length) {
    if (text.startsWith('<escape>', i)) {
      const closeEsc = text.indexOf('<escape>', i + 8);
      if (closeEsc === -1) return -1;
      i = closeEsc + 8;
      continue;
    }
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/**
 * Parses `<start_function_call>call:NAME{...}<end_function_call>` or JSON fallback.
 */
export function parseFunctionGemmaOutput(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    return { ok: false, error: 'Empty output from FunctionGemma' };
  }

  const callMatch = rawText.match(/(?:<start_function_call>)?\s*call:([a-zA-Z0-9_]+)\s*\{/);
  if (callMatch && callMatch.index !== undefined) {
    const toolName = callMatch[1];
    const openBraceIdx = callMatch.index + callMatch[0].length - 1;
    const closeBraceIdx = findMatchingBraceEnd(rawText, openBraceIdx);
    if (closeBraceIdx !== -1) {
      const body = rawText.slice(openBraceIdx + 1, closeBraceIdx);
      const args = parseFunctionArgsBody(body);
      return { ok: true, toolName, args };
    }
  }

  // JSON fallback if model emitted raw JSON tool call
  const jsonStart = rawText.indexOf('{');
  const jsonEnd = rawText.lastIndexOf('}');
  if (jsonStart !== -1 && jsonEnd > jsonStart) {
    try {
      const obj = JSON.parse(rawText.slice(jsonStart, jsonEnd + 1));
      const toolName = obj.name || obj.tool || obj.action;
      if (toolName && typeof toolName === 'string') {
        const args = (obj.arguments && typeof obj.arguments === 'object')
          ? obj.arguments
          : (obj.args && typeof obj.args === 'object' ? obj.args : {});
        return { ok: true, toolName, args };
      }
    } catch {}
  }

  return { ok: false, error: 'No valid FunctionGemma call found in model output' };
}
