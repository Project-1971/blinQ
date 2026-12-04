// BLINQ chat keyboard visibility fix
// Import this file once from app/src/main.js:
// import "./chat-keyboard-fix.js";

(() => {
  if (window.__blinqChatKeyboardFixInstalled) return;
  window.__blinqChatKeyboardFixInstalled = true;

  const style = document.createElement("style");
  style.id = "blinq-chat-keyboard-fix-style";
  style.textContent = `
    #chat {
      height: var(--blinq-chat-vh, 100%);
      max-height: var(--blinq-chat-vh, 100%);
      min-height: 0;
      overflow: hidden;
    }
    #msgs {
      min-height: 0;
      overscroll-behavior: contain;
      -webkit-overflow-scrolling: touch;
    }
    #chat > footer {
      flex: 0 0 auto;
    }
    html.blinq-kb-open #chat > footer {
      padding-bottom: 8px;
    }
  `;
  document.head.appendChild(style);

  const input = () => document.getElementById("inp");
  const chat = () => document.getElementById("chat");
  const messages = () => document.getElementById("msgs");
  let composerFocused = false;
  let lastHeight = 0;

  function updateViewport() {
    const vv = window.visualViewport;
    const height = Math.round(vv && vv.height ? vv.height : window.innerHeight);
    if (height > 0 && height !== lastHeight) {
      document.documentElement.style.setProperty("--blinq-chat-vh", `${height}px`);
      lastHeight = height;
    }

    const keyboardVisible = !!(
      vv &&
      window.innerHeight - vv.height - (vv.offsetTop || 0) > 120
    );
    document.documentElement.classList.toggle("blinq-kb-open", keyboardVisible);

    if (keyboardVisible && composerFocused && chat() && !chat().hidden) {
      requestAnimationFrame(() => {
        const box = messages();
        if (box) box.scrollTop = box.scrollHeight;
      });
    }
  }

  document.addEventListener("focusin", (event) => {
    if (event.target && event.target.id === "inp") {
      composerFocused = true;
      updateViewport();
    }
  });

  document.addEventListener("focusout", (event) => {
    if (event.target && event.target.id === "inp") {
      composerFocused = false;
      window.setTimeout(updateViewport, 120);
    }
  });

  window.addEventListener("resize", updateViewport, { passive: true });

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateViewport, { passive: true });
    window.visualViewport.addEventListener("scroll", updateViewport, { passive: true });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) updateViewport();
  });

  updateViewport();
})();
