// The default streaming server belongs to the host PC, including on remote devices.
const nativeFetch = self.fetch.bind(self);
self.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (request.method === 'GET' && url.protocol === 'https:' && /\/(?:stream|subtitles)\/[^/]+\/[^/]+(?:\/[^/]+)?\.json$/.test(url.pathname)) {
        // Resolve and read debrid URLs from the same network, including on cellular.
        return nativeFetch(new URL('/api/resolve', self.location.origin), {
            method: 'POST', credentials: 'same-origin',
            headers: {'Content-Type':'application/json'}, body: JSON.stringify({url:url.href}),
            signal: request.signal,
        });
    }
    if (url.origin === 'http://127.0.0.1:11470' || url.origin === 'http://localhost:11470') {
        return nativeFetch(new URL('/service' + url.pathname + url.search, self.location.origin), {
            method: request.method, headers: request.headers, credentials: 'same-origin',
            body: ['GET','HEAD'].includes(request.method) ? undefined : await request.arrayBuffer(),
        });
    }
    return nativeFetch(request);
};
require('@stremio/stremio-core-web/worker');
