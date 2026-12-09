(() => {
  "use strict";

  const appEl = document.getElementById("app");
  const connPill = document.getElementById("conn-pill");
  const connDot = document.getElementById("conn-dot");
  const connLabel = document.getElementById("conn-label");
  const actionBadge = document.getElementById("action-badge");
  const sensSlider = document.getElementById("sensitivity-slider");
  const sensValue = document.getElementById("sensitivity-value");

  const modeMouseBtn = document.getElementById("mode-mouse-btn");
  const modeKeyboardBtn = document.getElementById("mode-keyboard-btn");

  const trackpadArea = document.getElementById("trackpad-area");
  const keyboardArea = document.getElementById("keyboard-area");
  const keyboardDeck = document.getElementById("keyboard-deck");
  const nativeInputForm = document.getElementById("native-input-form");
  const nativeTextInput = document.getElementById("native-text-input");
  const nativeSendBtn = document.getElementById("native-send-btn");

  const mouse3d = document.getElementById("mouse-3d");
  const btnLeft = document.getElementById("btn-left");
  const btnRight = document.getElementById("btn-right");
  const scrollWheel = document.getElementById("scroll-wheel");
  const scrollTicks = document.getElementById("scroll-wheel-ticks");
  const arrowUp = document.getElementById("arrow-up");
  const arrowDown = document.getElementById("arrow-down");

  // --- WebSocket Client with Auto-Reconnect & Connect/Disconnect Toggle ---
  let ws = null;
  let reconnectTimer = null;
  let reconnectDelayMs = 800;
  let manualDisconnect = false;

  function setConnectedState(connected) {
    connDot.classList.toggle("connected", connected);
    connDot.classList.toggle("disconnected", !connected);
    connLabel.textContent = connected ? "Connected" : "Disconnected";
  }

  function sendCmd(msg) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
      return true;
    }
    return false;
  }

  function sendSensitivity(val) {
    sendCmd(`SENS:${Number(val).toFixed(2)}`);
  }

  function connectWebSocket() {
    if (manualDisconnect) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";

    try {
      ws = new WebSocket(`${wsProtocol}//${location.host}/ws${location.search}`);
    } catch (_err) {
      scheduleReconnect();
      return;
    }

    ws.addEventListener("open", () => {
      reconnectDelayMs = 800;
      setConnectedState(true);
      setBadge("Connected", "emerald");
      sendSensitivity(sensSlider.value);
    });

    ws.addEventListener("close", () => {
      setConnectedState(false);
      if (manualDisconnect) {
        setBadge("Disconnected", "amber");
      } else {
        setBadge("Reconnecting...", "amber");
        scheduleReconnect();
      }
    });

    ws.addEventListener("error", () => {
      if (ws && ws.readyState !== WebSocket.CLOSED) {
        ws.close();
      }
    });
  }

  function scheduleReconnect() {
    if (manualDisconnect || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectWebSocket();
    }, reconnectDelayMs);
    reconnectDelayMs = Math.min(3500, Math.round(reconnectDelayMs * 1.4));
  }

  connPill.addEventListener("click", () => {
    vibrate(12);
    const isActive = ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);
    if (isActive || !manualDisconnect && reconnectTimer) {
      manualDisconnect = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (ws && ws.readyState !== WebSocket.CLOSED) {
        ws.close();
      }
      setConnectedState(false);
      setBadge("Disconnected", "amber");
    } else {
      manualDisconnect = false;
      reconnectDelayMs = 800;
      setBadge("Connecting...", "cyan");
      connectWebSocket();
    }
  });

  // --- Sensitivity Slider ---
  function updateSensitivityUI() {
    const val = parseFloat(sensSlider.value).toFixed(1);
    sensValue.textContent = `${val}x`;
  }

  sensSlider.addEventListener("input", () => {
    updateSensitivityUI();
    sendSensitivity(sensSlider.value);
    setBadge(`Sens ${parseFloat(sensSlider.value).toFixed(1)}x`, "cyan");
  });

  // --- Haptics & Visual Feedback ---
  function vibrate(pattern) {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try {
        navigator.vibrate(pattern);
      } catch (_err) {
        // Ignore on unsupported browsers.
      }
    }
  }

  let badgeTimer = null;
  function setBadge(text, tone = "") {
    actionBadge.textContent = text;
    actionBadge.className = "action-badge pulse";
    if (tone) {
      actionBadge.classList.add(tone);
    }
    if (badgeTimer) clearTimeout(badgeTimer);
    badgeTimer = setTimeout(() => {
      actionBadge.classList.remove("pulse");
    }, 140);
  }

  const activeTimers = new WeakMap();
  function flashElement(el, durationMs = 190) {
    if (!el) return;
    el.classList.add("active");
    const prev = activeTimers.get(el);
    if (prev) clearTimeout(prev);
    const tid = setTimeout(() => {
      el.classList.remove("active");
      activeTimers.delete(el);
    }, durationMs);
    activeTimers.set(el, tid);
  }

  // Dynamic 3D perspective tilt & translation following finger direction/speed
  const BASE_ROT_X = 15;
  const BASE_ROT_Y = -5;
  let targetDeltaRotX = 0;
  let targetDeltaRotY = 0;
  let targetTx = 0;
  let targetTy = 0;
  let curRotX = BASE_ROT_X;
  let curRotY = BASE_ROT_Y;
  let curTx = 0;
  let curTy = 0;
  let bodyActiveTimer = null;
  let wheelTickOffset = 0;

  function nudgeMouseVisual(dx, dy) {
    targetTx = Math.max(-10, Math.min(10, targetTx + dx * 0.22));
    targetTy = Math.max(-10, Math.min(10, targetTy + dy * 0.22));
    targetDeltaRotY = Math.max(-15, Math.min(15, targetDeltaRotY + dx * 0.55));
    targetDeltaRotX = Math.max(-15, Math.min(15, targetDeltaRotX - dy * 0.55));

    trackpadArea.classList.add("moving");
    mouse3d.classList.add("body-active");
    if (bodyActiveTimer) clearTimeout(bodyActiveTimer);
    bodyActiveTimer = setTimeout(() => {
      trackpadArea.classList.remove("moving");
      mouse3d.classList.remove("body-active");
    }, 180);
  }

  function animateVisualLoop() {
    const targetRotX = BASE_ROT_X + targetDeltaRotX;
    const targetRotY = BASE_ROT_Y + targetDeltaRotY;

    curRotX += (targetRotX - curRotX) * 0.26;
    curRotY += (targetRotY - curRotY) * 0.26;
    curTx += (targetTx - curTx) * 0.26;
    curTy += (targetTy - curTy) * 0.26;

    // Spring gently back to resting 3D isometric angle
    targetDeltaRotX *= 0.82;
    targetDeltaRotY *= 0.82;
    targetTx *= 0.82;
    targetTy *= 0.82;

    mouse3d.style.transform =
      `translate3d(${curTx.toFixed(2)}px, ${curTy.toFixed(2)}px, 0) ` +
      `rotateX(${curRotX.toFixed(2)}deg) rotateY(${curRotY.toFixed(2)}deg)`;

    requestAnimationFrame(animateVisualLoop);
  }
  requestAnimationFrame(animateVisualLoop);

  // --- Action Emitters ---
  function triggerLeftClick() {
    sendCmd("C:L");
    flashElement(btnLeft, 200);
    vibrate(18);
    setBadge("Left Click", "cyan");
  }

  function triggerDoubleClick() {
    sendCmd("C:D");
    flashElement(btnLeft, 280);
    vibrate([18, 35, 22]);
    setBadge("Double Click", "cyan");
  }

  function triggerRightClick() {
    sendCmd("C:R");
    flashElement(btnRight, 220);
    vibrate(25);
    setBadge("Right Click", "magenta");
  }

  let scrollAccumHaptic = 0;
  function triggerScroll(dyPx) {
    if (Math.abs(dyPx) < 0.3) return;
    // Natural scroll: swipe up (dyPx < 0) -> S:<negative> -> scroll page down.
    const scrollDelta = dyPx / 16;
    sendCmd(`S:${scrollDelta.toFixed(3)}`);

    flashElement(scrollWheel, 220);
    if (dyPx < 0) {
      flashElement(arrowUp, 180);
      setBadge("Scroll Down", "emerald");
    } else {
      flashElement(arrowDown, 180);
      setBadge("Scroll Up", "emerald");
    }

    wheelTickOffset = ((wheelTickOffset + dyPx * 0.35) % 9 + 9) % 9 - 4.5;
    scrollTicks.setAttribute("transform", `translate(0, ${wheelTickOffset.toFixed(1)})`);

    scrollAccumHaptic += Math.abs(dyPx);
    if (scrollAccumHaptic >= 28) {
      scrollAccumHaptic = 0;
      vibrate(8);
    }
  }

  // --- Touch Gesture State Machine ---
  const TAP_MAX_MS = 230;
  const TAP_MOVE_THRESHOLD_PX = 9;
  const DOUBLE_TAP_WINDOW_MS = 210;
  const LONG_PRESS_DRAG_MS = 330;

  let mode = "idle"; // "idle" | "one" | "two"
  let activeZone = "body"; // "left" | "right" | "wheel" | "body"
  let startTime = 0;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;
  let maxMoveDist = 0;
  let movedPastThreshold = false;

  let isDragging = false;
  let longPressTimer = null;
  let pendingSingleTapTimer = null;
  let lastTapEndTime = 0;
  let lastTapZone = null;

  // Two-finger tracking
  let twoStartPoints = [];
  let twoLastAvgY = 0;
  let twoMaxMove = 0;
  let twoStartTime = 0;
  let twoDidScroll = false;

  function detectZone(target) {
    if (!target || typeof target.closest !== "function") return "body";
    if (target.closest("#scroll-wheel")) return "wheel";
    if (target.closest("#btn-left")) return "left";
    if (target.closest("#btn-right")) return "right";
    return "body";
  }

  function clearLongPressTimer() {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function clearPendingSingleTap() {
    if (pendingSingleTapTimer) {
      clearTimeout(pendingSingleTapTimer);
      pendingSingleTapTimer = null;
    }
  }

  function startDragMode() {
    if (isDragging) return;
    isDragging = true;
    sendCmd("D:START");
    mouse3d.classList.add("drag-active");
    vibrate(32);
    setBadge("Drag Start", "amber");
  }

  function endDragMode() {
    if (!isDragging) return;
    isDragging = false;
    sendCmd("D:END");
    mouse3d.classList.remove("drag-active");
    vibrate(15);
    setBadge("Drag Drop", "amber");
  }

  let lastTouchTimestamp = 0;

  trackpadArea.addEventListener(
    "touchstart",
    (e) => {
      e.preventDefault();
      lastTouchTimestamp = performance.now();

      const touches = e.touches;
      clearLongPressTimer();

      if (touches.length === 1) {
        const t = touches[0];
        mode = "one";
        activeZone = detectZone(e.target);
        startTime = performance.now();
        startX = t.clientX;
        startY = t.clientY;
        lastX = t.clientX;
        lastY = t.clientY;
        maxMoveDist = 0;
        movedPastThreshold = false;

        // Instant subtle visual touch feedback for buttons & wheel
        if (activeZone === "left") {
          flashElement(btnLeft, 150);
        } else if (activeZone === "right") {
          flashElement(btnRight, 150);
        } else if (activeZone === "wheel") {
          flashElement(scrollWheel, 160);
        }

        // Tap-and-hold (2nd tap immediately held) enters Drag-and-Drop
        const sinceLastTap = startTime - lastTapEndTime;
        const canTapAndHoldDrag =
          pendingSingleTapTimer !== null &&
          sinceLastTap <= DOUBLE_TAP_WINDOW_MS &&
          (lastTapZone === "body" || lastTapZone === "left");

        if (activeZone === "left" || activeZone === "body") {
          const holdDelay = canTapAndHoldDrag ? 140 : LONG_PRESS_DRAG_MS;
          longPressTimer = setTimeout(() => {
            if (mode === "one" && !movedPastThreshold && !isDragging) {
              clearPendingSingleTap();
              startDragMode();
            }
          }, holdDelay);
        }
      } else if (touches.length === 2) {
        // Transition cleanly to two-finger gesture (right click tap or 2-finger scroll)
        clearPendingSingleTap();
        if (isDragging) {
          endDragMode();
        }
        mode = "two";
        twoStartTime = performance.now();
        twoDidScroll = false;
        twoMaxMove = 0;
        twoStartPoints = [
          { x: touches[0].clientX, y: touches[0].clientY },
          { x: touches[1].clientX, y: touches[1].clientY },
        ];
        twoLastAvgY = (touches[0].clientY + touches[1].clientY) * 0.5;
      }
    },
    { passive: false }
  );

  trackpadArea.addEventListener(
    "touchmove",
    (e) => {
      e.preventDefault();
      lastTouchTimestamp = performance.now();
      const touches = e.touches;

      if (mode === "one" && touches.length === 1) {
        const t = touches[0];
        const dx = t.clientX - lastX;
        const dy = t.clientY - lastY;
        lastX = t.clientX;
        lastY = t.clientY;

        const distFromStart = Math.hypot(t.clientX - startX, t.clientY - startY);
        if (distFromStart > maxMoveDist) {
          maxMoveDist = distFromStart;
        }

        if (!movedPastThreshold && distFromStart >= TAP_MOVE_THRESHOLD_PX) {
          movedPastThreshold = true;
          clearLongPressTimer();

          // If this is the 2nd tap of a quick double-tap-and-drag on body/left, begin drag!
          const sinceLastTap = performance.now() - lastTapEndTime;
          if (
            pendingSingleTapTimer !== null &&
            sinceLastTap <= DOUBLE_TAP_WINDOW_MS &&
            activeZone !== "wheel" &&
            !isDragging
          ) {
            clearPendingSingleTap();
            startDragMode();
          }
        }

        if (activeZone === "wheel" && !isDragging) {
          triggerScroll(dy);
        } else if (movedPastThreshold || isDragging) {
          if (dx !== 0 || dy !== 0) {
            sendCmd(`M:${dx.toFixed(2)},${dy.toFixed(2)}`);
            nudgeMouseVisual(dx, dy);
            if (!isDragging) {
              setBadge("Moving");
            }
          }
        }
      } else if (touches.length >= 2) {
        mode = "two";
        const t0 = touches[0];
        const t1 = touches[1];
        const avgY = (t0.clientY + t1.clientY) * 0.5;
        const dy = avgY - twoLastAvgY;
        twoLastAvgY = avgY;

        if (twoStartPoints.length === 2) {
          const d0 = Math.hypot(t0.clientX - twoStartPoints[0].x, t0.clientY - twoStartPoints[0].y);
          const d1 = Math.hypot(t1.clientX - twoStartPoints[1].x, t1.clientY - twoStartPoints[1].y);
          twoMaxMove = Math.max(twoMaxMove, d0, d1);
        }

        if (twoMaxMove >= TAP_MOVE_THRESHOLD_PX) {
          twoDidScroll = true;
          triggerScroll(dy);
        }
      }
    },
    { passive: false }
  );

  trackpadArea.addEventListener(
    "touchend",
    (e) => {
      e.preventDefault();
      lastTouchTimestamp = performance.now();
      clearLongPressTimer();

      const now = performance.now();

      if (mode === "two") {
        // Fire right click only after all fingers lift from a crisp 2-finger tap
        if (e.touches.length === 0) {
          const elapsed = now - twoStartTime;
          if (!twoDidScroll && twoMaxMove < TAP_MOVE_THRESHOLD_PX && elapsed <= 260) {
            triggerRightClick();
          }
          mode = "idle";
        }
        return;
      }

      if (mode === "one" && e.touches.length === 0) {
        if (isDragging) {
          endDragMode();
          mode = "idle";
          return;
        }

        const elapsed = now - startTime;
        const isQuickTap = !movedPastThreshold && elapsed <= TAP_MAX_MS;

        if (isQuickTap) {
          if (activeZone === "right") {
            clearPendingSingleTap();
            triggerRightClick();
          } else if (activeZone === "left" || activeZone === "body") {
            const sincePrevTap = now - lastTapEndTime;
            if (
              pendingSingleTapTimer !== null &&
              sincePrevTap <= DOUBLE_TAP_WINDOW_MS &&
              (lastTapZone === "left" || lastTapZone === "body")
            ) {
              clearPendingSingleTap();
              lastTapEndTime = 0;
              lastTapZone = null;
              triggerDoubleClick();
            } else {
              clearPendingSingleTap();
              lastTapEndTime = now;
              lastTapZone = activeZone;
              pendingSingleTapTimer = setTimeout(() => {
                pendingSingleTapTimer = null;
                triggerLeftClick();
              }, DOUBLE_TAP_WINDOW_MS);
            }
          }
        }

        mode = "idle";
      }
    },
    { passive: false }
  );

  trackpadArea.addEventListener(
    "touchcancel",
    (e) => {
      e.preventDefault();
      clearLongPressTimer();
      clearPendingSingleTap();
      if (isDragging) {
        endDragMode();
      }
      mode = "idle";
    },
    { passive: false }
  );

  // --- Desktop Mouse Fallback (ignored immediately after real touch events) ---
  let mouseDown = false;
  let mouseMoved = false;
  let mouseLastX = 0;
  let mouseLastY = 0;
  let mouseZone = "body";

  trackpadArea.addEventListener("mousedown", (e) => {
    if (performance.now() - lastTouchTimestamp < 600) return;
    if (e.button !== 0) return;
    mouseDown = true;
    mouseMoved = false;
    mouseLastX = e.clientX;
    mouseLastY = e.clientY;
    mouseZone = detectZone(e.target);
  });

  window.addEventListener("mousemove", (e) => {
    if (!mouseDown) return;
    const dx = e.clientX - mouseLastX;
    const dy = e.clientY - mouseLastY;
    mouseLastX = e.clientX;
    mouseLastY = e.clientY;
    if (Math.hypot(dx, dy) > 1.5) {
      mouseMoved = true;
    }
    if (mouseMoved) {
      if (mouseZone === "wheel") {
        triggerScroll(dy);
      } else {
        sendCmd(`M:${dx.toFixed(2)},${dy.toFixed(2)}`);
        nudgeMouseVisual(dx, dy);
        setBadge("Moving");
      }
    }
  });

  window.addEventListener("mouseup", (e) => {
    if (!mouseDown) return;
    mouseDown = false;
    if (!mouseMoved) {
      if (mouseZone === "right") {
        triggerRightClick();
      } else if (mouseZone === "left" || mouseZone === "body") {
        if (e.detail === 2) {
          clearPendingSingleTap();
          triggerDoubleClick();
        } else {
          clearPendingSingleTap();
          pendingSingleTapTimer = setTimeout(() => {
            pendingSingleTapTimer = null;
            triggerLeftClick();
          }, DOUBLE_TAP_WINDOW_MS);
        }
      }
    }
  });

  trackpadArea.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      triggerScroll(-e.deltaY * 0.25);
    },
    { passive: false }
  );

  // Block iOS Safari pinch-zoom gesture events & context menu (allow inside native text input)
  ["gesturestart", "gesturechange", "gestureend", "contextmenu"].forEach((evt) => {
    document.addEventListener(
      evt,
      (e) => {
        if (evt === "contextmenu" && e.target && e.target.closest && e.target.closest("#native-text-input")) {
          return;
        }
        e.preventDefault();
      },
      { passive: false }
    );
  });

  // --- Mode Switcher (Mouse <-> 3D Keyboard, preserving WebSocket) ---
  let currentControllerMode = "mouse";

  function setControllerMode(nextMode) {
    if (nextMode !== "mouse" && nextMode !== "keyboard") return;
    if (currentControllerMode === nextMode) return;

    currentControllerMode = nextMode;
    const isKeyboard = nextMode === "keyboard";

    if (isKeyboard && isDragging) {
      endDragMode();
    }

    appEl.classList.toggle("mode-mouse", !isKeyboard);
    appEl.classList.toggle("mode-keyboard", isKeyboard);
    trackpadArea.hidden = isKeyboard;
    keyboardArea.hidden = !isKeyboard;

    modeMouseBtn.classList.toggle("active", !isKeyboard);
    modeMouseBtn.setAttribute("aria-selected", String(!isKeyboard));
    modeKeyboardBtn.classList.toggle("active", isKeyboard);
    modeKeyboardBtn.setAttribute("aria-selected", String(isKeyboard));

    vibrate(12);
    setBadge(isKeyboard ? "Keyboard Mode" : "Mouse Mode", isKeyboard ? "purple" : "cyan");
  }

  modeMouseBtn.addEventListener("click", () => setControllerMode("mouse"));
  modeKeyboardBtn.addEventListener("click", () => setControllerMode("keyboard"));

  // --- 3D Mechanical Keyboard Logic, Sticky Modifiers & Native Input Fallback ---
  const MOD_ORDER = ["CTRL", "ALT", "WIN", "SHIFT"];
  const MOD_LABELS = {
    CTRL: "Ctrl",
    ALT: "Alt",
    WIN: "Win",
    SHIFT: "Shift",
  };
  const REPEATABLE_SPECIALS = new Set([
    "BACKSPACE",
    "DELETE",
    "UP",
    "DOWN",
    "LEFT",
    "RIGHT",
    "VOL_UP",
    "VOL_DOWN",
  ]);

  const activeModifiers = new Set();
  const modButtons = Array.from(keyboardDeck.querySelectorAll(".key-mod"));

  function syncModifierUI() {
    for (const btn of modButtons) {
      const mod = btn.dataset.mod;
      const isOn = activeModifiers.has(mod);
      btn.classList.toggle("sticky-active", isOn);
      btn.setAttribute("aria-pressed", String(isOn));
    }
    keyboardDeck.classList.toggle("shift-active", activeModifiers.has("SHIFT"));
  }

  function clearStickyModifiers() {
    if (activeModifiers.size === 0) return;
    activeModifiers.clear();
    syncModifierUI();
  }

  function formatModChain(mods) {
    return mods.map((m) => MOD_LABELS[m] || m).join(" + ");
  }

  function triggerKeyboardKey(btn) {
    if (!btn) return;

    const modName = btn.dataset.mod;
    if (modName) {
      if (activeModifiers.has(modName)) {
        activeModifiers.delete(modName);
      } else {
        activeModifiers.add(modName);
      }
      syncModifierUI();
      vibrate(15);

      if (activeModifiers.size > 0) {
        const ordered = MOD_ORDER.filter((m) => activeModifiers.has(m));
        setBadge(`Mod: ${formatModChain(ordered)}`, "purple");
      } else {
        setBadge("Mods Cleared", "cyan");
      }
      return;
    }

    const orderedMods = MOD_ORDER.filter((m) => activeModifiers.has(m));
    const hasNonShiftMod =
      activeModifiers.has("CTRL") || activeModifiers.has("ALT") || activeModifiers.has("WIN");
    const hasShift = activeModifiers.has("SHIFT");

    const specialName = btn.dataset.special;
    const rawChar = btn.dataset.char;

    if (specialName) {
      const displayLabel = btn.dataset.label || specialName;
      if (orderedMods.length > 0) {
        sendCmd(`K:COMBO:${orderedMods.join("+")}:${specialName}`);
        setBadge(`Key: ${formatModChain(orderedMods)} + ${displayLabel}`, "purple");
      } else {
        sendCmd(`K:SPECIAL:${specialName}`);
        setBadge(`Key: ${displayLabel}`, "cyan");
      }
    } else if (rawChar) {
      if (hasNonShiftMod) {
        const comboTarget = btn.dataset.combo || rawChar;
        sendCmd(`K:COMBO:${orderedMods.join("+")}:${comboTarget}`);
        const keyDisp = comboTarget.length === 1 ? comboTarget.toUpperCase() : comboTarget;
        setBadge(`Key: ${formatModChain(orderedMods)} + ${keyDisp}`, "purple");
      } else if (hasShift) {
        const shifted = btn.dataset.shift || rawChar.toUpperCase();
        sendCmd(`K:CHAR:${shifted}`);
        setBadge(`Key: ${shifted}`, "cyan");
      } else {
        sendCmd(`K:CHAR:${rawChar}`);
        setBadge(`Key: ${rawChar}`, "cyan");
      }
    }

    vibrate(15);
    clearStickyModifiers();
  }

  const pressedReleaseTimers = new WeakMap();
  const activeKeyPointers = new Map();
  let keyRepeatDelayTimer = null;
  let keyRepeatIntervalTimer = null;

  function clearKeyRepeat() {
    if (keyRepeatDelayTimer) {
      clearTimeout(keyRepeatDelayTimer);
      keyRepeatDelayTimer = null;
    }
    if (keyRepeatIntervalTimer) {
      clearInterval(keyRepeatIntervalTimer);
      keyRepeatIntervalTimer = null;
    }
  }

  function releaseKeycapVisual(btn, minFlashMs = 130) {
    if (!btn) return;
    const startTs = Number(btn.dataset.pressTs || 0);
    const elapsed = performance.now() - startTs;
    const remaining = Math.max(0, minFlashMs - elapsed);

    const prevTimer = pressedReleaseTimers.get(btn);
    if (prevTimer) clearTimeout(prevTimer);

    const tid = setTimeout(() => {
      btn.classList.remove("pressed");
      pressedReleaseTimers.delete(btn);
    }, remaining);
    pressedReleaseTimers.set(btn, tid);
  }

  keyboardDeck.addEventListener("pointerdown", (e) => {
    const btn = e.target && e.target.closest ? e.target.closest(".keycap") : null;
    if (!btn) return;
    e.preventDefault();

    const prevTimer = pressedReleaseTimers.get(btn);
    if (prevTimer) {
      clearTimeout(prevTimer);
      pressedReleaseTimers.delete(btn);
    }

    btn.dataset.pressTs = String(performance.now());
    btn.classList.add("pressed");
    activeKeyPointers.set(e.pointerId, btn);

    triggerKeyboardKey(btn);

    clearKeyRepeat();
    const special = btn.dataset.special;
    if (special && REPEATABLE_SPECIALS.has(special)) {
      keyRepeatDelayTimer = setTimeout(() => {
        keyRepeatIntervalTimer = setInterval(() => {
          triggerKeyboardKey(btn);
        }, 75);
      }, 420);
    }
  });

  function handleKeyPointerEnd(e) {
    const btn = activeKeyPointers.get(e.pointerId);
    if (!btn) return;
    activeKeyPointers.delete(e.pointerId);
    clearKeyRepeat();
    releaseKeycapVisual(btn);
  }

  window.addEventListener("pointerup", handleKeyPointerEnd);
  window.addEventListener("pointercancel", handleKeyPointerEnd);

  // Native Phone Keyboard / Voice Dictation Fallback
  function sendNativeInputText(pressEnter) {
    const text = nativeTextInput.value;
    if (text) {
      sendCmd(`K:TEXT:${text}`);
    }
    if (pressEnter) {
      sendCmd("K:SPECIAL:ENTER");
    }

    if (text || pressEnter) {
      vibrate(15);
      if (text && pressEnter) {
        setBadge("Text + Enter", "purple");
      } else if (pressEnter) {
        setBadge("Key: Enter", "cyan");
      } else {
        const preview = text.length > 10 ? `${text.slice(0, 10)}...` : text;
        setBadge(`Text: ${preview}`, "cyan");
      }
    }

    nativeTextInput.value = "";
  }

  nativeSendBtn.addEventListener("click", () => {
    sendNativeInputText(false);
    nativeTextInput.focus();
  });

  nativeInputForm.addEventListener("submit", (e) => {
    e.preventDefault();
    sendNativeInputText(true);
    nativeTextInput.focus();
  });

  // Boot
  updateSensitivityUI();
  connectWebSocket();
})();
