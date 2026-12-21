// Cloudflare Worker entrypoint for PyAI Omni + Cloudflare Realtime SFU SIP dial-in.
//
// Routes:
//   GET  /health                  -> liveness
//   POST /webhooks/sip            -> verifies HMAC-SHA256, dispatches to CallSession DO, returns 204
//   GET  /ws/{ingest|egress}/:id  -> authenticated WebSocket adapter endpoints for Cloudflare SFU

import { timingSafeEqualText, verifyCloudflareWebhook } from "./webhook.mjs";
export { CallSession } from "./call-session.mjs";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/health" && request.method === "GET") {
      return Response.json({
        ok: true,
        service: "pyai-cloudflare-sip-omni",
        configured: Boolean(
          env.CF_APP_ID &&
          env.CF_APP_SECRET &&
          env.CF_SIP_SIGNING_SECRET &&
          env.PYAI_API_KEY &&
          env.WS_ADAPTER_SECRET,
        ),
      });
    }

    if (url.pathname === "/webhooks/sip" && request.method === "POST") {
      const rawBody = new Uint8Array(await request.arrayBuffer());
      let event;
      try {
        event = await verifyCloudflareWebhook({
          rawBody,
          headers: request.headers,
          signingSecret: env.CF_SIP_SIGNING_SECRET,
          expectedAppId: env.CF_APP_ID || undefined,
        });
      } catch (err) {
        return Response.json({ error: err.message }, { status: 401 });
      }

      const stub = env.CALL_SESSION.get(env.CALL_SESSION.idFromName(event.callId));
      const dispatch = stub.fetch("https://do/event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(event),
      });
      // Acknowledge quickly with 204 so Cloudflare does not retry while call control runs.
      if (ctx?.waitUntil) ctx.waitUntil(dispatch);
      else await dispatch;
      return new Response(null, { status: 204 });
    }

    const wsMatch = url.pathname.match(/^\/ws\/(ingest|egress)\/([^/]+)$/);
    if (wsMatch) {
      if (!env.WS_ADAPTER_SECRET) {
        return new Response("adapter auth unconfigured", { status: 503 });
      }
      const token = url.searchParams.get("token") ?? "";
      if (!timingSafeEqualText(token, env.WS_ADAPTER_SECRET)) {
        return new Response("unauthorized", { status: 401 });
      }
      const callId = decodeURIComponent(wsMatch[2]);
      const stub = env.CALL_SESSION.get(env.CALL_SESSION.idFromName(callId));
      return stub.fetch(request);
    }

    return new Response("not found", { status: 404 });
  },
};
