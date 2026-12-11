import sodium from "libsodium-wrappers";

export const RELAY = (import.meta.env.VITE_RELAY_URL || "http://localhost:8787").replace(/\/+$/, "");

export function connect(me, onMessage, onStatus, onReady, onLive) {
  const ws = new WebSocket(RELAY.replace(/^http/, "ws") + "/ws/" + me.id);
  ws.onopen = () => onStatus("Connecting…");
  ws.onclose = () => { onStatus("Disconnected…"); setTimeout(() => connect(me, onMessage, onStatus, onReady, onLive), 3000); };
  ws.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.t === "challenge") {
      const sig = sodium.crypto_sign_detached("mess-auth-v1:" + m.c, me.sk);
      ws.send(JSON.stringify({ t: "auth", sig: sodium.to_base64(sig, sodium.base64_variants.URLSAFE_NO_PADDING) }));
    } else if (m.t === "ready") {
      onStatus("Connected"); onReady?.(ws);
    } else if (m.t === "msg" && m.e) {
      try { onLive?.(m); } catch {} // live-only (Last seen): nothing to acknowledge
    } else if (m.t === "msg") {
      if ((await onMessage(m)) !== false) ws.send(JSON.stringify({ t: "ack", ids: [m.id] }));
    }
  };
}
