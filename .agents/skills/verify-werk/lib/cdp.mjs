// A minimal Chrome DevTools Protocol client over Node's built-in WebSocket: one connection per command,
// request/response by id, and event listeners. Only talks to 127.0.0.1.

/** The CDP targets the instance on `port` exposes, or [] when nothing answers there. */
export async function targets(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(2000),
    });

    return await res.json();
  } catch {
    return [];
  }
}

/** The app's own window: the page target served by the renderer (Vite dev server or the built index.html). */
export function appTarget(list, rendererUrl) {
  const pages = list.filter(t => t.type === 'page');

  return (
    pages.find(t => rendererUrl && t.url.startsWith(rendererUrl)) ??
    pages.find(
      t =>
        /^http:\/\/localhost:\d+\/($|\?|#)/.test(t.url) ||
        /\/renderer\/index\.html/.test(t.url),
    )
  );
}

export class Cdp {
  /** @param {string} wsUrl */
  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);

    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = () => reject(new Error(`can't connect to ${wsUrl}`));
    });

    return new Cdp(ws);
  }

  #ws;
  #next = 1;
  #pending = new Map();
  #listeners = new Map();

  constructor(ws) {
    this.#ws = ws;

    ws.onmessage = m => {
      const msg = JSON.parse(String(m.data));

      if (msg.id !== undefined) {
        const p = this.#pending.get(msg.id);

        if (!p) return;
        this.#pending.delete(msg.id);
        if (msg.error) p.reject(new Error(`${p.method}: ${msg.error.message}`));
        else p.resolve(msg.result);
      } else {
        for (const fn of this.#listeners.get(msg.method) ?? []) fn(msg.params);
      }
    };

    ws.onclose = () => {
      for (const p of this.#pending.values())
        p.reject(new Error(`${p.method}: connection closed`));
      this.#pending.clear();
    };
  }

  send(method, params = {}, timeoutMs = 30_000) {
    const id = this.#next++;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`${method}: no answer in ${timeoutMs} ms`));
      }, timeoutMs);

      this.#pending.set(id, {
        method,
        resolve: v => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: e => {
          clearTimeout(timer);
          reject(e);
        },
      });

      this.#ws.send(JSON.stringify({id, method, params}));
    });
  }

  on(event, fn) {
    if (!this.#listeners.has(event)) this.#listeners.set(event, []);
    this.#listeners.get(event).push(fn);
  }

  /** Evaluates `expression` in the page and returns its value; page exceptions become errors. */
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });

    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error(d.exception?.description ?? d.text ?? 'page exception');
    }

    return r.result.value;
  }

  close() {
    this.#ws.close();
  }
}
