# Network Access (`ctx.fetch`)

Extensions reach the network only through the host, and only for domains they declare.

## Permission and domains

```js
permissions: ['network'],
domains: ['api.example.com', '*.example.org']
```

`ctx.fetch` throws if `network` is not declared, and rejects hosts outside `domains`. Wildcards are supported as `*.example.com` (matches subdomains, not the bare domain).

## `ctx.fetch(url, init)`

Proxied by default: the request goes through the Atoll server's extension proxy, which is SSRF-guarded (no private addresses, redirects limited, scheme must be http/https).

```js
const res = await ctx.fetch('https://api.example.com/items', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ hello: true })
})
```

## `ctx.fetchUserUrl(url, init)`

Same guard, but the server uses the requesting user's IP for the outbound request. Use it for endpoints that need user attribution.

## Transport selection

`transport: 'proxy' | 'direct' | 'auto'` selects how the request leaves the app:

- `proxy` (default) - server-side request, SSRF-guarded.
- `direct` - the browser makes the request itself. Required when you must send an `Authorization` header.
- `auto` - direct when the request carries auth headers, proxy otherwise.

```js
await ctx.fetch(url, { headers: { authorization: 'Bearer ...' }, transport: 'direct' })
```

## Origin consent

Direct requests to an origin the user has not approved trigger the host's origin consent flow before the request is made. Do not try to bypass it.

## Rules

- Never fetch a host you did not declare.
- Do not send credentials through the proxy; use `direct`.
- Handle non-2xx responses yourself; the host does not throw on HTTP errors (network failures do throw).
