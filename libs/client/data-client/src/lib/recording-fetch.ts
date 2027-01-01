/**
 * For tests of anything that talks to the gateway: a fetch that answers
 * from a list, in order, and keeps what it was asked.
 */
export function recordingFetch(
  ...answers: (Response | Error | (() => Promise<Response>))[]
) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fake = async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), init: init ?? {} });
    const next = answers.shift();
    if (next === undefined) throw new Error('No answer left');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  };
  return { fetch: fake as typeof fetch, asked };
}

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
