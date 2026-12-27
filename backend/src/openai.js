/** Prices in USD per million tokens, and per web search call: https://developers.openai.com/api/docs/pricing (2026-12-27). */
export const MODEL = 'gpt-6.2-sol';
const PRICE = { input: 2, cached: 0.1, output: 10, search: 0.01 };

export const emptyUsage = () => ({ inputTokens: 0, cachedTokens: 0, outputTokens: 0, searches: 0, estimatedUsd: 0 });

function addUsage(total, body) {
  const input = body.usage?.input_tokens ?? 0;
  const cached = body.usage?.input_tokens_details?.cached_tokens ?? 0;
  const output = body.usage?.output_tokens ?? 0;
  const searches = (body.output ?? []).filter((o) => o.type === 'web_search_call' && (o.action?.type ?? 'search') === 'search').length;
  total.inputTokens += input;
  total.cachedTokens += cached;
  total.outputTokens += output;
  total.searches += searches;
  total.estimatedUsd += ((input - cached) * PRICE.input + cached * PRICE.cached + output * PRICE.output) / 1e6 + searches * PRICE.search;
}

/** Every page the model was really shown, from the search calls and from its citations. */
function sourcesOf(output) {
  const urls = output.filter((o) => o.type === 'web_search_call').flatMap((o) => [o.action?.url, ...(o.action?.sources ?? []).map((s) => s.url)]);
  const cited = output.flatMap((o) => o.content ?? []).flatMap((c) => c.annotations ?? []).map((a) => a.url);
  return [...urls, ...cited].filter((u) => typeof u === 'string');
}

/** Web search adds Markdown citations to the text itself. Checked sources are kept separately, so these are removed. */
const withoutCitations = (_, value) => typeof value === 'string' ? value.replace(/\s*\(?\[[^\]]*\]\(https?:[^)\s]*\)\)?/g, '').trim() : value;

/** Returns ask(): one agent's call to the OpenAI Responses API, answered in the given JSON schema. */
export function createModel({ apiKey, baseUrl = 'https://api.openai.com/v1', timeoutMs = 180_000 }) {
  return async function ask({ name, schema, instructions, input, effort, searches = 0, usage }) {
    const res = await fetch(`${baseUrl}/responses`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        model: MODEL,
        store: false,
        instructions,
        input: JSON.stringify(input),
        reasoning: { effort },
        max_output_tokens: 8000,
        text: { format: { type: 'json_schema', name, schema, strict: true } },
        ...(searches && {
          tools: [{ type: 'web_search', search_context_size: 'low' }],
          max_tool_calls: searches,
          include: ['web_search_call.action.sources']
        })
      })
    });
    const body = await res.json().catch(() => ({}));
    // OpenAI's error message can quote part of the key, so only its code is kept.
    if (!res.ok) throw new Error(`openai_${res.status}_${String(body.error?.code ?? 'error').replace(/\W/g, '_').slice(0, 40)}`);
    addUsage(usage, body);
    if (body.status !== 'completed') throw new Error(`openai_incomplete_${body.incomplete_details?.reason ?? 'unknown'}`);
    const output = body.output ?? [];
    const parts = output.filter((o) => o.type === 'message').flatMap((o) => o.content ?? []);
    if (parts.some((c) => c.type === 'refusal')) throw new Error('openai_refused');
    const text = parts.filter((c) => c.type === 'output_text').map((c) => c.text).join('');
    try {
      return { answer: JSON.parse(text, withoutCitations), sources: sourcesOf(output) };
    } catch {
      throw new Error('openai_bad_json');
    }
  };
}
