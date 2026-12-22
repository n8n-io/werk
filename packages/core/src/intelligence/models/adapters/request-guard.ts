/**
 * The last check before a request leaves: what the adapter built, as it goes over the wire. The app sizes requests from
 * the conversation; this catches what that sizing can't see, whichever adapter built the request.
 */

/** No provider takes a request this large; one this large means something was sent that shouldn't have been. */
const MAX_BODY_CHARS = 64 * 1024 * 1024;

/**
 * A media part of the conversation serialized into a string of the request, where the model reads its bytes as text, a
 * token for every few characters: what an adapter does with a tool's image when it only sends tool results as text.
 * The quotes are escaped because it sits inside a string; its bytes follow as a JSON object of numbers or as base64.
 * Files the agent read that happen to hold a data URL don't look like this.
 */
const MEDIA_AS_TEXT =
  /\\"mediaType\\":\\"[\w-]+\/[\w.+-]+\\",\\"data\\":(?:\{\\"type\\":\\"data\\",\\"data\\":\{\\"0\\":|\\"[A-Za-z0-9+/]{1000})/;

/** Raised instead of sending a request that would cost far more than the app sized it at. */
class RequestGuardError extends Error {}

/** Wraps a fetch implementation, refusing requests that carry images as text or exceed the provider size cap. */
export function withRequestGuard(fetchFn: typeof fetch): typeof fetch {
  return (input, init) => {
    const body = init?.body;

    if (typeof body === 'string') {
      if (body.length > MAX_BODY_CHARS)
        return Promise.reject(
          new RequestGuardError(
            `The request was ${Math.round(body.length / 1024 / 1024)} MB, more than any model provider takes, so it wasn't sent.`,
          ),
        );

      if (MEDIA_AS_TEXT.test(body))
        return Promise.reject(
          new RequestGuardError(
            "The request carried an image as text, which the model would read as hundreds of thousands of tokens, so it wasn't sent. This adapter needs to send images as images.",
          ),
        );
    }

    return fetchFn(input, init);
  };
}

/** `fetch`, refusing a request that carries images as text or is larger than any provider takes. */
export const guardedFetch: typeof fetch = withRequestGuard((...args) =>
  globalThis.fetch(...args),
);
