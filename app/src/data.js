const L = (k, d) => JSON.parse(localStorage.getItem("blinq.d." + k) || d);
const S = (k, v) => localStorage.setItem("blinq.d." + k, JSON.stringify(v));
export const contacts = () => L("c", "{}");
export const saveContact = (id, c) => { const a = contacts(); a[id] = { ...a[id], ...c, ...(("state" in c || "left" in c) && { bt: Date.now() }) }; S("c", a); }; // bt = time of the last block/unblock/leave, so sync can tell which phone changed it last
export const chat = (id) => L("m." + id, "[]");
export const saveChat = (id, m) => S("m." + id, m);
export const addMsg = (id, msg) => {
  const m = chat(id);
  if (!msg.o && msg.i && m.some((x) => !x.o && x.i === msg.i && x.u === msg.u)) return;
  m.push(msg); saveChat(id, m);
};
export const patchMsg = (id, i, fn) => { const m = chat(id), x = m.find((y) => y.i === i); if (x) { fn(x); saveChat(id, m); } };
export const myName = () => localStorage.getItem("blinq.name") || "";
export const setMyName = (n) => localStorage.setItem("blinq.name", n);
export const pref = (k, d) => localStorage.getItem("blinq.p." + k) ?? d;
export const setPref = (k, v) => localStorage.setItem("blinq.p." + k, String(v));
