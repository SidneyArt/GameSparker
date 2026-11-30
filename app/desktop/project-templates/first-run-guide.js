function startTemplateGuide(steps) {
  const guide = document.createElement('div');
  guide.className = 'template-first-run';
  guide.innerHTML = `
    <style>
      .template-first-run {
        position: fixed;
        z-index: 1000;
        inset: 0;
        isolation: isolate;
        pointer-events: none;
        --left: 0px;
        --top: 0px;
        --right: 0px;
        --bottom: 0px;
        color: white;
        font: 600 14px/1.4 system-ui, sans-serif;
      }
      .template-first-run .guide-shade {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
      }
      .template-first-run .guide-hit {
        position: absolute;
        pointer-events: auto;
        touch-action: none;
      }
      .template-first-run .guide-top { inset: 0 0 auto; height: var(--top); }
      .template-first-run .guide-bottom { inset: var(--bottom) 0 0; }
      .template-first-run .guide-left { inset: var(--top) auto calc(100% - var(--bottom)) 0; width: var(--left); }
      .template-first-run .guide-right { inset: var(--top) 0 calc(100% - var(--bottom)) var(--right); }
      .template-first-run .guide-outline {
        position: absolute;
        inset: var(--top) calc(100% - var(--right)) calc(100% - var(--bottom)) var(--left);
        border: 1px solid #fff9;
        border-radius: 3px;
      }
      .template-first-run .guide-hand, .template-first-run .guide-text {
        position: absolute;
        left: var(--tip-x);
        margin: 0;
        translate: -50% 0;
      }
      .template-first-run .guide-hand {
        top: calc(var(--bottom) + 3px);
        width: 38px;
        height: 45px;
        filter: drop-shadow(1px 3px 2px #0009);
        animation: template-guide-point .95s ease-in-out infinite alternate;
      }
      .template-first-run .guide-text {
        left: clamp(min(110px, 50%), var(--tip-x), max(calc(100% - 110px), 50%));
        top: calc(var(--bottom) + 54px);
        width: max-content;
        max-width: min(210px, calc(100% - 20px));
        text-align: center;
        text-shadow: 0 1px 3px #000;
      }
      .template-first-run[data-above] .guide-hand {
        top: auto;
        bottom: calc(100% - var(--top) + 3px);
        rotate: 180deg;
        animation-direction: alternate-reverse;
      }
      .template-first-run[data-above] .guide-text { top: auto; bottom: calc(100% - var(--top) + 54px); }
      .template-first-run .guide-skip {
        position: absolute;
        top: max(12px, env(safe-area-inset-top));
        right: max(12px, env(safe-area-inset-right));
        min-height: 36px;
        padding: 5px 12px;
        border: 1px solid #ffffff59;
        border-radius: 5px;
        background: #1a1816;
        color: #fff;
        font: inherit;
        cursor: pointer;
        pointer-events: auto;
      }
      .template-first-run .guide-skip:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
      @keyframes template-guide-point { to { transform: translateY(5px); } }
      @media (prefers-reduced-motion: reduce) {
        .template-first-run .guide-hand { animation: none; }
      }
    </style>
    <svg class="guide-shade" aria-hidden="true">
      <path fill="#000" fill-opacity=".7" fill-rule="evenodd"></path>
    </svg>
    <div class="guide-hit guide-top" aria-hidden="true"></div>
    <div class="guide-hit guide-bottom" aria-hidden="true"></div>
    <div class="guide-hit guide-left" aria-hidden="true"></div>
    <div class="guide-hit guide-right" aria-hidden="true"></div>
    <div class="guide-outline" aria-hidden="true"></div>
    <canvas class="guide-hand" width="76" height="90" aria-hidden="true"></canvas>
    <p class="guide-text" role="status"></p>
    <button type="button" class="guide-skip">跳过引导</button>
  `;
  const glove = guide.querySelector('canvas').getContext('2d');
  glove.scale(2, 2);
  const outline = new Path2D('M 13 29 L 6 23 Q 3 20 5 17 Q 7 15 10 17 L 14 20 L 14 6 C 14 1 20 1 20 6 L 20 16 Q 23 13 25 17 Q 28 16 30 20 Q 33 19 34 23 L 34 27 Q 33 34 29 37 L 29 41 L 15 41 L 15 37 Q 14 33 13 29 Z');
  glove.fillStyle = '#fffefa';
  glove.strokeStyle = '#211c19';
  glove.lineWidth = 1.6;
  glove.lineJoin = 'round';
  glove.fill(outline);
  glove.stroke(outline);
  glove.strokeStyle = '#a7998e';
  glove.lineWidth = 1;
  glove.stroke(new Path2D('M 15 36 H 29 M 20 16 V 23 M 25 17 V 24 M 30 20 V 25'));

  const skip = guide.querySelector('button');
  const caption = guide.querySelector('p');
  const shade = guide.querySelector('.guide-shade path');
  const border = guide.querySelector('.guide-outline');
  const hand = guide.querySelector('.guide-hand');
  const previousFocus = document.activeElement;
  let index = 0, frame, surface, keyboardTarget, geometry;
  const focus = element => {
    if (window === window.top || navigator.userActivation?.hasBeenActive) {
      element?.focus({ preventScroll: true });
    }
  };

  function blockOutside(event) {
    if (skip.contains(event.target) || surface?.contains(event.target) ||
        (event.type === 'click' && event.detail === 0 && keyboardTarget?.contains(event.target))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onKey(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (event.key === 'Escape') {
      close();
    } else if (event.key === 'Tab') {
      focus(document.activeElement === skip ? keyboardTarget || skip : skip);
    } else if (!event.repeat && ['Enter', ' '].includes(event.key) && [skip, keyboardTarget].includes(event.target)) {
      event.target.click();
    }
  }

  function close() {
    cancelAnimationFrame(frame);
    document.removeEventListener('pointerdown', blockOutside, true);
    document.removeEventListener('click', blockOutside, true);
    document.removeEventListener('keydown', onKey, true);
    guide.remove();
    if (document.activeElement === document.body) focus(previousFocus);
  }

  function draw() {
    while (steps[index]?.done()) index++;
    const step = steps[index];
    if (!step) { close(); return; }
    const target = typeof step.target === 'function' ? step.target() : step.target;
    const bounds = target instanceof Element ? target.getBoundingClientRect() : target;
    surface = target instanceof Element ? target : step.surface;
    const control = step.control ?? surface;
    const width = innerWidth;
    const height = innerHeight;
    const viewport = `M-1 -1H${width + 1}V${height + 1}H-1Z`;
    if (!bounds || bounds.bottom <= 0 || bounds.top >= height || bounds.left >= width || bounds.right <= 0) {
      const key = [width, height].join('/');
      if (geometry !== key) {
        geometry = key;
        shade.setAttribute('d', viewport);
        guide.style.setProperty('--bottom', '0px');
        border.hidden = true;
        hand.hidden = true;
        caption.hidden = true;
      }
      frame = requestAnimationFrame(draw);
      return;
    }
    const padding = step.padding ?? 3;
    const left = Math.max(0, Math.floor(bounds.left) - padding);
    const top = Math.max(0, Math.floor(bounds.top) - padding);
    const right = Math.min(width, Math.ceil(bounds.right) + padding);
    const bottom = Math.min(height, Math.ceil(bounds.bottom) + padding);
    const key = [width, height, left, top, right, bottom].join('/');
    if (geometry !== key) {
      geometry = key;
      shade.setAttribute('d', viewport + `M${left} ${top}H${right}V${bottom}H${left}Z`);
      guide.style.setProperty('--left', left + 'px');
      guide.style.setProperty('--top', top + 'px');
      guide.style.setProperty('--right', right + 'px');
      guide.style.setProperty('--bottom', bottom + 'px');
      guide.style.setProperty('--tip-x', (left + right) / 2 + 'px');
      guide.toggleAttribute('data-above', bottom + 94 > height && top > 90);
      border.hidden = false;
      hand.hidden = false;
      caption.hidden = false;
    }
    const text = typeof step.text === 'function' ? step.text() : step.text;
    if (caption.textContent !== text) caption.textContent = text;
    if (control !== keyboardTarget) {
      keyboardTarget = control;
      if (document.activeElement !== skip) focus(keyboardTarget);
    }
    frame = requestAnimationFrame(draw);
  }

  skip.addEventListener('click', close);
  document.body.append(guide);
  document.addEventListener('pointerdown', blockOutside, true);
  document.addEventListener('click', blockOutside, true);
  document.addEventListener('keydown', onKey, true);
  draw();
  return close;
}
