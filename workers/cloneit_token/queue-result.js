// Results of OrgConfig calls: Durable Object RPC keeps only an error's message, so OrgConfig returns errors as
// data ({ error: { message, status, extra } }) and callers turn them back into errors with their status.

/** Runs `fn` and returns { value } or { error }, never throwing. */
export async function asResult(fn) {
  try {
    return { value: await fn() };
  } catch (e) {
    return { error: { message: e.message || String(e), status: e.status, extra: e.extra } };
  }
}

/** The value of an OrgConfig result, or its error thrown again with the status it had. */
export function fromResult({ value, error }) {
  if (error) throw Object.assign(new Error(error.message), { status: error.status, extra: error.extra });
  return value;
}
