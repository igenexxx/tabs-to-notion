/**
 * Local Gemini Nano Chrome Built-In AI Engine & JSON Extraction
 */

export function getLanguageModelApi() {
  if (typeof globalThis.ai !== 'undefined' && globalThis.ai && globalThis.ai.languageModel) {
    return globalThis.ai.languageModel;
  }
  if (typeof globalThis.LanguageModel !== 'undefined' && globalThis.LanguageModel) {
    return globalThis.LanguageModel;
  }
  return null;
}

export async function checkPromptApiAvailability() {
  try {
    const lm = getLanguageModelApi();
    if (!lm) {
      return { isAvailable: false, reason: 'LanguageModel API is not present on globalThis (Check chrome://flags/#prompt-api-for-gemini-nano)' };
    }
    if (typeof lm.capabilities === 'function') {
      const capabilities = await lm.capabilities();
      if (capabilities.available === 'readily' || capabilities.available === 'after-download') {
        return { isAvailable: true, availableState: capabilities.available };
      }
      return { isAvailable: false, reason: `Model availability state: ${capabilities.available}` };
    }
    if (typeof lm.create === 'function') {
      return { isAvailable: true, availableState: 'readily' };
    }
    return { isAvailable: false, reason: 'LanguageModel API lacks capabilities() or create() methods' };
  } catch (err) {
    return { isAvailable: false, reason: err.message };
  }
}

/**
 * Robust JSON extraction from raw model response.
 * Handles raw JSON, markdown-wrapped JSON (```json ... ```), and substring extraction ({...}).
 */
export function extractAndParseJson(text) {
  if (!text || typeof text !== 'string') {
    throw new Error('Empty response received from LLM model');
  }

  let cleaned = text.trim();

  // Strip markdown codeblock backticks if present
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }

  // First attempt: Direct JSON.parse
  try {
    return JSON.parse(cleaned);
  } catch {}

  // Second attempt: Substring extraction finding outer '{' and '}'
  const startIdx = cleaned.indexOf('{');
  const endIdx = cleaned.lastIndexOf('}');

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const jsonSubstring = cleaned.substring(startIdx, endIdx + 1);
    try {
      return JSON.parse(jsonSubstring);
    } catch (parseErr) {
      throw new Error(`Extracted JSON block invalid: ${parseErr.message}`);
    }
  }

  throw new Error(`No valid JSON object delimiters '{...}' found in output: "${text.slice(0, 40)}..."`);
}

export async function runGeminiStreamingInference(compactTabsList, userPrompt, safePost) {
  const lm = getLanguageModelApi();
  if (!lm || typeof lm.create !== 'function') {
    throw new Error('LanguageModel API create() method not available');
  }

  const systemPrompt = `You are a Chrome Tab Analytics & Management AI.
Open tabs context:
${compactTabsList}

Return ONLY raw JSON in this format:
{
  "action": "close_tabs" | "close_duplicates" | "group_by_domain" | "filter" | "filter_stale" | "filter_heavy" | "discard_tabs" | "pin_tabs" | "answer" | "summarize",
  "explanation": "Direct analytical answer or description of action taken",
  "filterTerm": "string keyword or null",
  "tabIds": []
}

Rules:
- Whenever the user asks about tabs with a specific domain/keyword (e.g. "how many tabs with gmail", "show youtube tabs"), extract that domain/keyword and set 'filterTerm' (e.g. "gmail") so the UI list filters to show matching tabs!
- When asked about stale/idle/forgotten tabs, set action="filter_stale". When asked about heavy/RAM/resource-intensive tabs, set action="filter_heavy" (or action="discard_tabs" if asked to unload/discard memory).
- When asked which tabs have been open the longest / oldest tabs / висят дольше всего, analyze the age (e.g. 3.2d ago) and list the top oldest tabs with titles and how long they've been open in 'explanation'.
- If user requests to close/remove tabs matching a domain or keyword, set action="close_tabs" and tabIds=[...].
- Output MUST be valid JSON starting with '{' and ending with '}'. Do NOT output plain text without JSON!`;

  const session = await lm.create({
    initialPrompts: [{ role: 'system', content: systemPrompt }]
  });

  safePost({
    type: 'STATUS',
    stage: 'PROMPTING',
    step: 3,
    message: 'Streaming response from Gemini Nano model...'
  });

  const promptText = `Action for: ${userPrompt}`;
  console.log('[Gemini Nano Engine] Sending prompt:', promptText);

  let rawResponse = '';
  if (typeof session.promptStreaming === 'function') {
    try {
      const stream = session.promptStreaming(promptText);
      for await (const chunk of stream) {
        rawResponse = chunk;
        safePost({
          type: 'STREAM_CHUNK',
          chunkText: chunk,
          rawLength: chunk.length
        });
      }
    } catch (streamErr) {
      console.warn('[Gemini Nano Engine] promptStreaming generator error:', streamErr);
    }
  }

  // Retry with session.prompt if streaming returned truncated text without '{'
  if (!rawResponse || !rawResponse.includes('{')) {
    console.log('[Gemini Nano Engine] Streaming returned truncated response. Retrying with session.prompt()...');
    rawResponse = await session.prompt(promptText);
    safePost({
      type: 'STREAM_CHUNK',
      chunkText: rawResponse,
      rawLength: rawResponse.length
    });
  }

  session.destroy();
  console.log('[Gemini Nano Engine] Raw response received:', rawResponse);

  const aiResult = extractAndParseJson(rawResponse);
  console.log('[Gemini Nano Engine] Successfully parsed AI result:', aiResult);
  return { aiResult, rawResponse };
}
