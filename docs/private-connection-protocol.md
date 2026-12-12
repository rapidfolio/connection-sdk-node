# Private Connection wire protocol

This document describes the current outbound HTTP protocol so a client can be written in any language. It covers callable functions. Incoming records and long-running job completion need separate contracts.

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

`outputSchema` is optional. The JSON Schema subset accepted by the procedure tool is limited; use simple object properties, required fields, primitive types, and enums. Function names start with a letter and contain letters, digits, or underscores. Clients that set `immutableContracts: true` cannot change or remove an existing function under its name. This lock persists for that connection environment. Existing clients that omit it retain their prior registration behavior. Sandbox and Live must initially register the same catalog. Once both catalogs are locked, newly named functions may be staged in one environment before the other; shared names must keep identical contracts. A mismatch returns HTTP 409. A client should treat registration 4xx as a configuration error, and may retry network/5xx failures with bounded backoff.

## Poll and execute

`GET /v1/connect/poll?limit=5` long-polls for at most 25 seconds. It returns `{"invocations":[],"queueDepth":0}` when idle. The maximum limit is 10. A claimed item contains `id`, `functionName`, `args`, and a context with environment, run ID, procedure ID, and version. Validate `args` locally before calling the customer system. Do not poll for more items than available handler slots. On 401, stop polling until the token is repaired. Back off on other transient errors, including 429.

The runner atomically claims work. Pending items can time out 60 seconds after creation; claimed items can time out 90 seconds after their last heartbeat. The procedure executor also has a bounded wait. A client must not assume that a missing result means its upstream side effect did not happen. Read-only calls are the safe initial use case.

## Result and heartbeat

`POST /v1/connect/result` with `{"invocationId":"...","success":true,"data":{...}}`, or `{"invocationId":"...","success":false,"error":{"code":"UPSTREAM_TIMEOUT","message":"The internal API did not respond"}}`. The result endpoint accepts a result only while that invocation is claimed by the token's connection and environment. A late or duplicate post is rejected. Keep the complete JSON request below 512 KB. Avoid sensitive response bodies in error messages.

`POST /v1/connect/heartbeat` with `{"invocationId":"..."}` while a handler is still progressing. Heartbeats extend the claimed lease but do not make a procedure wait indefinitely. Stop accepting new work on shutdown and allow in-flight handlers to finish.

This is the current protocol, not a promise of durable asynchronous jobs. The next protocol version should explicitly identify itself at registration, support idempotent result acknowledgement, and define action version routing before independent language SDKs are broadly released.
