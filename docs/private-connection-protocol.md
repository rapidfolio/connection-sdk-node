# Private Connection wire protocol

This document describes the outbound HTTP contract for clients written in any language.

## Identity

Use HTTPS to the Rapidfolio runner API. Send `Authorization: Bearer <connection token>` with every request. Sandbox and Live use different tokens. A token identifies one connection and environment. The client may send `X-Worker-ID` and `X-SDK-Version` for diagnostics. Keep tokens in the local secret manager.

## Register

`POST /v1/connect/register` with a JSON body:

```json
{
  "sdkVersion": "1.0.1",
  "immutableContracts": true,
  "functions": [{
    "name": "getLoan",
    "description": "Read one loan",
    "isRetryable": true,
    "inputSchema": {"type": "object", "properties": {"loanNumber": {"type": "string"}}, "required": ["loanNumber"]},
    "outputSchema": {"type": "object", "properties": {"status": {"type": "string"}}}
  }]
}
```

`outputSchema` is optional. Use simple object properties, required fields, primitive types, and enums. Function names start with a letter and contain letters, digits, or underscores. With `immutableContracts: true`, an existing function's contract cannot change or be removed under the same name. Register the same catalog in Sandbox and Live initially. A mismatched contract returns HTTP 409. Treat registration 4xx responses as configuration errors; retry network and 5xx failures with bounded backoff.

## Poll and execute

`GET /v1/connect/poll?limit=5` long-polls for at most 25 seconds. It returns `{"invocations":[],"queueDepth":0}` when idle. The maximum limit is 10. A claimed item contains `id`, `functionName`, `args`, and a context with environment, run ID, procedure ID, and version. Validate `args` locally before calling the customer system. Do not poll for more items than available handler slots. On 401, stop polling until the token is repaired. Back off on other transient errors, including 429.

A missing result does not establish whether an upstream side effect happened. Use read-only calls first, and use an upstream idempotency contract for writes.

## Result and heartbeat

`POST /v1/connect/result` with `{"invocationId":"...","success":true,"data":{...}}`, or `{"invocationId":"...","success":false,"error":{"code":"UPSTREAM_TIMEOUT","message":"The internal API did not respond"}}`. The result endpoint accepts a result only while that invocation is claimed by the token's connection and environment. A late or duplicate post is rejected. Keep the complete JSON request below 512 KB. Avoid sensitive response bodies in error messages.

`POST /v1/connect/heartbeat` with `{"invocationId":"..."}` while a handler is still progressing. Heartbeats extend the time available for a claimed call, subject to the procedure's timeout. Stop accepting new work on shutdown and allow in-flight handlers to finish.
