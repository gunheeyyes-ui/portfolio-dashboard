// Pure number helpers. No DOM access: the server imports this through home-candidates.js.
export function finite(value) {
  return value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
}

export function numberOrNull(value) {
  return finite(value) ? Number(value) : null;
}
