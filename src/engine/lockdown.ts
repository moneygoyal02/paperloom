/**
 * Closes the ways out of a page or a worker that this application does not use.
 *
 * A Content-Security-Policy is the wall; this is the second lock. Some doors a policy cannot shut
 * in today's browsers (a WebRTC connection is not covered by `connect-src`), and a dependency that
 * misbehaves should find nothing to send with. It does not protect against a changed copy of the
 * site: whoever can change the scripts can change this one too.
 *
 * What it does, in the scope it is given:
 * - removes `RTCPeerConnection`, `WebSocket`, `EventSource`, `WebTransport` and the other names in `REMOVED`,
 *   plus any further names the caller lists;
 * - makes `navigator.sendBeacon` refuse;
 * - limits `fetch` and `XMLHttpRequest` to GET requests without a body for this site's own files
 *   and for `blob:` and `data:` addresses (PDF.js reads a chosen file through a `blob:` address).
 *
 * IMPORTANT: this function must stay self-contained - no imports, no helpers outside its body, no
 * syntax newer than ES2017. The static build writes its source text into a script that runs before
 * anything else in every page (scripts/harden-static.ts).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the global scope of a page or a worker, used by name
export function lockdown(scope: any, alsoRemove?: string[]): string[] {
  const closed: string[] = [];
  const REMOVED = ["RTCPeerConnection", "webkitRTCPeerConnection", "mozRTCPeerConnection", "RTCDataChannel", "WebSocket", "WebSocketStream", "EventSource", "WebTransport"].concat(alsoRemove || []);
  const origin: string = scope.location && scope.location.origin ? scope.location.origin : "";
  const base: string | undefined = scope.location && scope.location.href ? scope.location.href : undefined;

  function refuse(what: string): TypeError {
    return new TypeError("This application does not send data (" + what + " is closed).");
  }

  function fix(target: object, name: string, value: unknown): boolean {
    try {
      Object.defineProperty(target, name, { value: value, writable: false, configurable: false, enumerable: false });
      return true;
    } catch (_error) {
      return false;
    }
  }

  /** Is this a GET for one of this site's files, or for data the page already holds? */
  function allowed(method: unknown, address: unknown): boolean {
    try {
      if (String(method || "GET").toUpperCase() !== "GET") {
        return false;
      }
      const url = new URL(String(address), base);
      return url.protocol === "blob:" || url.protocol === "data:" || (origin !== "" && origin !== "null" && url.origin === origin);
    } catch (_error) {
      return false;
    }
  }

  for (let index = 0; index < REMOVED.length; index += 1) {
    const name = REMOVED[index];
    if (name in scope && fix(scope, name, undefined)) {
      closed.push(name);
    }
  }

  if (scope.navigator && typeof scope.navigator.sendBeacon === "function") {
    const never = function sendBeacon(): boolean {
      return false;
    };
    if (fix(Object.getPrototypeOf(scope.navigator), "sendBeacon", never) || fix(scope.navigator, "sendBeacon", never)) {
      closed.push("sendBeacon");
    }
  }

  const nativeFetch = scope.fetch;
  if (typeof nativeFetch === "function") {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the arguments of fetch, passed on unchanged
    const guardedFetch = function fetch(input: any, init?: any): Promise<unknown> {
      const isRequest = input && typeof input === "object" && typeof input.url === "string";
      const method = init && init.method ? init.method : isRequest ? input.method : "GET";
      const address = isRequest ? input.url : input;
      const hasBody = (init && init.body !== undefined && init.body !== null) || (isRequest && input.body !== undefined && input.body !== null);
      if (!allowed(method, address) || hasBody) {
        return Promise.reject(refuse("fetch to " + String(address).slice(0, 80)));
      }
      return nativeFetch.call(scope, input, init);
    };
    if (fix(scope, "fetch", guardedFetch)) {
      closed.push("fetch");
    }
  }

  const NativeRequest = scope.XMLHttpRequest;
  if (typeof NativeRequest === "function" && NativeRequest.prototype) {
    const nativeOpen = NativeRequest.prototype.open;
    const nativeSend = NativeRequest.prototype.send;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the arguments of open and send, passed on unchanged
    const guardedOpen = function open(this: any, method: any, address: any): unknown {
      if (!allowed(method, address)) {
        throw refuse("XMLHttpRequest to " + String(address).slice(0, 80));
      }
      // eslint-disable-next-line prefer-rest-params -- `arguments` keeps the optional parameters exactly as given
      return nativeOpen.apply(this, arguments);
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
    const guardedSend = function send(this: any, body?: any): unknown {
      if (body !== undefined && body !== null) {
        throw refuse("XMLHttpRequest with a body");
      }
      // eslint-disable-next-line prefer-rest-params -- as above
      return nativeSend.apply(this, arguments);
    };
    if (fix(NativeRequest.prototype, "open", guardedOpen) && fix(NativeRequest.prototype, "send", guardedSend)) {
      closed.push("XMLHttpRequest");
    }
  }

  // The list is kept where the check page and the tests can read it.
  fix(scope, "__paperloomClosed", closed.slice());
  return closed;
}
