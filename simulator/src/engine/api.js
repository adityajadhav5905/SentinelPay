/**
 * Talks to the ingestion service as the bank's channel (x-api-key = BANK_CHANNEL_API_KEY).
 */

export async function loadReference(baseUrl, apiKey) {
  const res = await fetch(`${baseUrl}/v1/reference`, { headers: { 'x-api-key': apiKey } });
  if (res.status === 401) throw new Error('Invalid bank channel key (401)');
  if (!res.ok) throw new Error(`Reference request failed (${res.status})`);
  return res.json();
}

export async function sendPayment(baseUrl, apiKey, payment) {
  // eslint-disable-next-line no-unused-vars
  const { _merchant, ...body } = payment;
  const started = performance.now();
  try {
    const res = await fetch(`${baseUrl}/v1/transactions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return {
      ok: res.ok,
      status: res.status,
      latencyMs: Math.round(performance.now() - started),
      features: data.features ?? null,
      error: res.ok ? null : data.error || `HTTP ${res.status}`,
    };
  } catch (err) {
    return { ok: false, status: 0, latencyMs: Math.round(performance.now() - started), features: null, error: err.message };
  }
}
