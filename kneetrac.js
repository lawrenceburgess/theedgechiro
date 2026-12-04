(() => {
  const FRAME_COUNT = 200; // push-in -> crossfade -> knee joint decompression, extracted at 16fps
  const DESKTOP_DIR = "frames/kneetrac/desktop";
  const LOAD_CONCURRENCY = 6;

  // Same three-budget scroll structure as drx9000.js: an intro scrub through
  // the push-in and crossfade, a hold while the subheading fades in, and a
  // slower motion scrub through the knee decompressing.
  const VH_INTRO = 4.4;
  const VH_HOLD = 1.0;
  const VH_MOTION = 2.0;
  const TOTAL_VH = VH_INTRO + VH_HOLD + VH_MOTION;

  const P_INTRO_END = VH_INTRO / TOTAL_VH;
  const P_HOLD_END = (VH_INTRO + VH_HOLD) / TOTAL_VH;

  // 0-indexed frame where the crossfade has resolved to the knee-joint shot
  // (combined video: push-in+crossfade run to 8.04s of 12.5s at 16fps) —
  // held during VH_HOLD and the motion segment's start frame.
  const CROSSFADE_END_FRAME = 129;
  const LAST_FRAME = FRAME_COUNT - 1;

  const HEADLINE_FADEOUT = [3.12 / TOTAL_VH, 3.60 / TOTAL_VH];
  const WORD_STAGGER = 0.15 / TOTAL_VH;
  const WORD_FADEIN_DUR = 0.3 / TOTAL_VH;
  const SUBHEAD_WINDOW = [P_INTRO_END, P_HOLD_END, 1.05, 1.05];

  const canvas = document.getElementById("kneetrac-canvas");
  const ctx = canvas.getContext("2d");
  const stage = document.getElementById("kneetrac-stage");
  const pinSection = document.getElementById("kneetrac-pin-section");
  const loadingEl = document.getElementById("kneetrac-loading-indicator");
  const words = Array.from(document.querySelectorAll("#kneetrac-headline .drx-word"));
  const lines = Array.from(document.querySelectorAll("#kneetrac-copy .line"));

  const reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  const reducedMotion = reducedMotionQuery.matches;

  const seq = { images: new Array(FRAME_COUNT), loadedCount: 0, currentIndex: -1 };

  function frameSrc(i) {
    return `${DESKTOP_DIR}/frame_${String(i + 1).padStart(4, "0")}.webp`;
  }

  function setStageHeight() {
    stage.style.height = `${window.innerHeight}px`;
  }

  function sizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(stage.clientWidth * dpr);
    const h = Math.round(stage.clientHeight * dpr);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
  }

  function drawCover(img) {
    const cw = canvas.width, ch = canvas.height;
    const portrait = ch > cw;
    let s;
    if (portrait) {
      const containS = Math.min(cw / img.naturalWidth, ch / img.naturalHeight);
      const coverS = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
      s = (containS + coverS) / 2;
    } else {
      s = Math.max(cw / img.naturalWidth, ch / img.naturalHeight);
    }
    const w = img.naturalWidth * s, h = img.naturalHeight * s;
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, (cw - w) / 2, (ch - h) / 2, w, h);
  }

  function isReady(img) {
    return !!img && img.complete && img.naturalWidth > 0;
  }

  function nearestLoaded(idx) {
    if (isReady(seq.images[idx])) return idx;
    for (let d = 1; d < FRAME_COUNT; d++) {
      const back = idx - d, fwd = idx + d;
      if (back >= 0 && isReady(seq.images[back])) return back;
      if (fwd < FRAME_COUNT && isReady(seq.images[fwd])) return fwd;
    }
    return -1;
  }

  function triWindow(p, a, b, c, d) {
    if (p <= a || p >= d) return 0;
    if (p < b) return (p - a) / (b - a);
    if (p < c) return 1;
    return 1 - (p - c) / (d - c);
  }

  // Once a pin's own scroll range is almost fully used up, GSAP's post-pin
  // transform can leave the section's box overlapping whatever comes next
  // instead of cleanly scrolling away. A *gradual* fade here just turns
  // that stale overlap into a translucent veil over whatever's already
  // fully rendered underneath, so this cuts the section out abruptly
  // instead (see main.js, where this issue — and a proper per-section
  // fade-in on the following content — first showed up).
  const PIN_HIDE_AT = 0.92;
  function setPinTailFade(section, progress) {
    const hidden = progress >= PIN_HIDE_AT;
    section.style.opacity = hidden ? "0" : "1";
    section.style.pointerEvents = hidden ? "none" : "";
  }

  function renderAtProgress(p) {
    let target;
    if (p < P_INTRO_END) {
      target = Math.round((p / P_INTRO_END) * CROSSFADE_END_FRAME);
    } else if (p < P_HOLD_END) {
      target = CROSSFADE_END_FRAME;
    } else {
      const t = (p - P_HOLD_END) / (1 - P_HOLD_END);
      target = Math.round(CROSSFADE_END_FRAME + t * (LAST_FRAME - CROSSFADE_END_FRAME));
    }
    const idx = nearestLoaded(target);
    if (idx === -1 || idx === seq.currentIndex) return;
    drawCover(seq.images[idx]);
    seq.currentIndex = idx;
  }

  function updateCopy(p) {
    const [fc, fd] = HEADLINE_FADEOUT;
    words.forEach((word, i) => {
      const a = i * WORD_STAGGER, b = a + WORD_FADEIN_DUR;
      word.style.opacity = String(triWindow(p, a, b, fc, fd));
    });
    const [sa, sb, sc, sd] = SUBHEAD_WINDOW;
    const subOpacity = triWindow(p, sa, sb, sc, sd);
    if (lines[0]) lines[0].style.opacity = String(subOpacity);
    if (lines[1]) {
      lines[1].style.opacity = String(subOpacity);
      lines[1].classList.toggle("ready", subOpacity > 0.6);
    }
  }

  function updateLoadingLabel() {
    if (seq.loadedCount >= FRAME_COUNT) {
      loadingEl.style.opacity = "0";
      setTimeout(() => loadingEl.remove(), 400);
      return;
    }
    loadingEl.textContent = `Loading ${seq.loadedCount}/${FRAME_COUNT}`;
  }

  function loadSequence() {
    let nextIndex = 0;
    const worker = () => {
      const i = nextIndex++;
      if (i >= FRAME_COUNT) return;
      const img = new Image();
      img.decoding = "async";
      const done = () => {
        seq.loadedCount++;
        updateLoadingLabel();
        renderAtProgress(currentScrollProgress());
        worker();
      };
      img.onload = done;
      img.onerror = done;
      img.src = frameSrc(i);
      seq.images[i] = img;
    };
    for (let w = 0; w < LOAD_CONCURRENCY; w++) worker();
    updateLoadingLabel();
  }

  let scrollTriggerInstance = null;
  function currentScrollProgress() {
    return scrollTriggerInstance ? scrollTriggerInstance.progress : 0;
  }

  function initStaticFallback() {
    setStageHeight();
    sizeCanvas();
    const img = new Image();
    img.decoding = "async";
    img.onload = () => { sizeCanvas(); drawCover(img); loadingEl.remove(); };
    img.onerror = () => loadingEl.remove();
    img.src = frameSrc(0);
    words.forEach((w) => { w.style.opacity = "1"; });
    lines.forEach((l) => {
      l.style.opacity = "1";
      l.style.position = "static";
      l.classList.add("ready");
    });
  }

  function initAnimated() {
    setStageHeight();
    sizeCanvas();
    loadSequence();

    gsap.registerPlugin(ScrollTrigger);

    const st = ScrollTrigger.create({
      trigger: pinSection,
      start: "top top",
      end: () => `+=${stage.clientHeight * TOTAL_VH}`,
      scrub: true,
      pin: true,
      anticipatePin: 1,
      invalidateOnRefresh: true,
      onUpdate: (self) => {
        renderAtProgress(self.progress);
        updateCopy(self.progress);
        pinSection.classList.toggle("pin-active", self.isActive);
        setPinTailFade(pinSection, self.progress);
      },
      onRefresh: (self) => { scrollTriggerInstance = self; },
    });
    scrollTriggerInstance = st;

    window.addEventListener("load", () => ScrollTrigger.refresh());
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(() => ScrollTrigger.refresh());
    }

    let lastWidth = window.innerWidth;
    let resizeRaf = null;
    window.addEventListener("resize", () => {
      if (window.innerWidth === lastWidth) return;
      lastWidth = window.innerWidth;
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        setStageHeight();
        sizeCanvas();
        renderAtProgress(currentScrollProgress());
        ScrollTrigger.refresh();
      });
    });
  }

  if (reducedMotion) {
    initStaticFallback();
  } else {
    initAnimated();
  }
})();
