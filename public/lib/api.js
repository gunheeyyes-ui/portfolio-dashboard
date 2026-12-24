const shared = new Map();

export async function fetchJson(url, { timeoutMs = 30000, errorText = "데이터를 불러오지 못했습니다.", ...init } = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), ...init });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.message || payload.error || `${errorText} (HTTP ${response.status})`);
  }
  return response.json();
}

export function postJson(url, body, options = {}) {
  return fetchJson(url, {
    ...options,
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
}

// Several modules on one page can need the same answer; they get one request.
export function sharedJson(url, options) {
  if (!shared.has(url)) {
    const request = fetchJson(url, options);
    shared.set(url, request);
    request.catch(() => shared.delete(url));
  }
  return shared.get(url);
}
