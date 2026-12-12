<div class="backdrop" aria-hidden="true">
  <svg class="blob blob-top-left" viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M200 22 C232 22 246 52 276 62 C306 72 336 58 356 82 C376 106 356 134 364 166 C372 198 394 218 384 248 C374 278 342 282 324 308 C306 334 306 368 276 378 C246 388 224 362 192 362 C160 362 138 388 108 374 C78 360 82 326 62 300 C42 274 14 268 12 236 C10 204 38 186 42 154 C46 122 24 96 46 72 C68 48 100 66 130 56 C160 46 168 22 200 22 Z"
    />
  </svg>

  <svg class="blob blob-bottom-right" viewBox="0 0 420 420" xmlns="http://www.w3.org/2000/svg">
    <path
      d="M210 28 C295 18 378 82 392 168 C406 254 358 352 272 384 C186 416 78 384 42 300 C6 216 32 106 106 58 C142 34 172 32 210 28 Z"
    />
  </svg>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    overflow: hidden;
    pointer-events: none;
    z-index: 0;
  }

  .blob {
    position: absolute;
    transition: fill 300ms var(--md-sys-motion-easing-standard);
  }

  .blob-top-left {
    width: clamp(260px, 48vw, 480px);
    height: clamp(260px, 48vw, 480px);
    top: clamp(-140px, -12vw, -70px);
    left: clamp(-130px, -14vw, -60px);
    fill: var(--md-sys-color-primary-container);
    opacity: 0.35;
    animation: drift-a 28s ease-in-out infinite alternate;
  }

  .blob-bottom-right {
    width: clamp(280px, 50vw, 520px);
    height: clamp(280px, 50vw, 520px);
    bottom: clamp(-160px, -14vw, -80px);
    right: clamp(-140px, -14vw, -60px);
    fill: var(--md-sys-color-tertiary-container);
    opacity: 0.32;
    animation: drift-b 32s ease-in-out infinite alternate;
  }

  @keyframes drift-a {
    from { transform: translate(0, 0) rotate(0deg) scale(1); }
    to { transform: translate(16px, 12px) rotate(10deg) scale(1.04); }
  }

  @keyframes drift-b {
    from { transform: translate(0, 0) rotate(0deg) scale(1); }
    to { transform: translate(-18px, -10px) rotate(-8deg) scale(1.05); }
  }

  @media (prefers-reduced-motion: reduce) {
    .blob { animation: none; }
  }
</style>
