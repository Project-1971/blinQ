
// BLINQ fixed chat composer and keyboard behavior
// Imported once from app/src/main.js.

(() => {
  if (window.__blinqChatKeyboardFixInstalled) return;
  window.__blinqChatKeyboardFixInstalled = true;

  const style = document.createElement("style");
  style.id = "blinq-chat-keyboard-fix-style";
  style.textContent = `
    #chat {
      position: fixed !important;
      left: 0 !important;
      right: 0 !important;
      top: var(--blinq-vv-top, 0px) !important;
      bottom: auto !important;
      width: 100% !important;
      height: var(--blinq-chat-vh, 100dvh) !important;
      max-height: var(--blinq-chat-vh, 100dvh) !important;
      min-height: 0 !important;
      overflow: hidden !important;
      display: flex;
      flex-direction: column;
      overscroll-behavior: none;
    }

    #chat > header,
    #chat > footer {
      flex: 0 0 auto;
    }

    #msgs {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      overscroll-behavior: contain;
      -webkit-overflow-scrolling: touch;
    }

    #chat > footer {
      position: relative;
      width: 100%;
      padding-bottom: calc(8px + max(var(--sab, 0px), env(safe-area-inset-bottom, 0px)));
      touch-action: manipulation;
    }

    #chat > footer .fld {
      min-width: 0;
    }

    #chat > footer #inp {
      min-width: 0;
      touch-action: manipulation;
      -webkit-user-select: text;
      user-select: text;
    }

    html.blinq-kb-open #chat > footer {
      padding-bottom: 8px !important;
    }

    #chat, #chat > footer, #chat > footer .fld {
      -webkit-user-drag: none;
    }
  `;
  document.head.appendChild(style);

  const input = () => document.getElementById("inp");
  const chat = () => document.getElementById("chat");
  const messages = () => document.getElementById("msgs");

  let composerFocused = false;
  let keyboardWasVisible = false;
  let baselineHeight = Math.round(
    window.visualViewport?.height || window.innerHeight
  );

  function updateViewport() {
    const vv = window.visualViewport;
    const height = Math.round(vv?.height || window.innerHeight);
    const top = Math.round(vv?.offsetTop || 0);

    if (height > 0) {
      document.documentElement.style.setProperty(
        "--blinq-chat-vh",
        `${height}px`
      );
      document.documentElement.style.setProperty(
        "--blinq-vv-top",
        `${top}px`
      );
    }

    const keyboardVisible =
      composerFocused && baselineHeight - height > 120;

    // Back button hides the keyboard but leaves the box focused; tapping Send would reopen it.
    if (keyboardWasVisible && !keyboardVisible && composerFocused) {
      input()?.blur();
      composerFocused = false;
    }
    keyboardWasVisible = keyboardVisible;

    document.documentElement.classList.toggle(
      "blinq-kb-open",
      keyboardVisible
    );

    if (!composerFocused && height > 0) {
      baselineHeight = height;
    }

    if (keyboardVisible && chat() && !chat().hidden) {
      requestAnimationFrame(() => {
        const box = messages();
        if (box) box.scrollTop = box.scrollHeight;
      });
    }
  }

  // Keep keyboard open when Send is tapped.
  document.addEventListener(
    "pointerdown",
    (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (target.closest("#snd")) {
        event.preventDefault();
        return;
      }

      if (target.closest("#inp")) return;

      const el = input();
      if (el && (composerFocused || document.activeElement === el)) {
        el.blur();
        composerFocused = false;
        window.setTimeout(updateViewport, 80);
      }
    },
    true
  );

  document.addEventListener("focusin", (event) => {
    if (event.target === input()) {
      composerFocused = true;
      updateViewport();
    }
  });

  document.addEventListener("focusout", (event) => {
    if (event.target === input()) {
      composerFocused = false;
      window.setTimeout(updateViewport, 100);
    }
  });

  window.addEventListener("resize", updateViewport, {
    passive: true
  });

  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateViewport, {
      passive: true
    });
    window.visualViewport.addEventListener("scroll", updateViewport, {
      passive: true
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) updateViewport();
  });

  updateViewport();
})();
