# @hk/platform/edge

What every gateway does, whatever its routes (ADR 0121): the merchant gateway (`apps/gateway`) and
the admin gateway use it. What a gateway decides stays in it: its routes, what each needs, how it
asks core, and which limits it counts.

| Export                             | What                                                                                                                                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createPrefixTable`, `API_PREFIX`  | `/v1` and a prefix to a route, longest by whole segments; no route for a path read two ways                                                                           |
| `clientAddressOf`, `addressKey`    | The address a request came from, believing only our own proxies (ADR 0071); IPv6 counted by its /64                                                                   |
| `createRateLimiter`                | Named limits a minute, counted in Redis, in memory while Redis is away                                                                                                |
| `createForwarder`, `NOT_PASSED_ON` | Sends a request on with the gateway's token; drops cookies and what the client says of its address; an `exchange` reads a few answers whole to change them (ADR 0131) |
| `FORWARDING_ERRORS`                | 502 `GATEWAY_UPSTREAM_UNREACHABLE` and 504 `GATEWAY_UPSTREAM_TIMEOUT`                                                                                                 |
| `accessTokenOf`                    | The `Authorization: Bearer` token, or a 401                                                                                                                           |

It imports platform libs only. The merchant gateway's tests prove it as it is used; its own tests
cover what is not gateway-specific.

```sh
pnpm nx test platform-edge
```
