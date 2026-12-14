/* EVOGOVCON — Partners Hero Interactive Ecosystem Orbit */
(function () {
  'use strict';

  const hero = document.querySelector('[data-partners-hero]');
  const orbitRoot = document.querySelector('[data-orbit-root]');
  if (!hero || !orbitRoot) return;

  const stage = orbitRoot.querySelector('[data-orbit-stage]');
  const coreBtn = orbitRoot.querySelector('[data-orbit-core]');
  const inspector = orbitRoot.querySelector('[data-orbit-inspector]');
  const metaEl = orbitRoot.querySelector('[data-inspector-meta]');
  const titleEl = orbitRoot.querySelector('[data-inspector-title]');
  const descEl = orbitRoot.querySelector('[data-inspector-desc]');
  const applyEl = orbitRoot.querySelector('[data-inspector-apply]');
  const jumpEl = orbitRoot.querySelector('[data-inspector-jump]');
  const prevBtn = orbitRoot.querySelector('[data-orbit-prev]');
  const nextBtn = orbitRoot.querySelector('[data-orbit-next]');

  const nodeEls = Array.from(orbitRoot.querySelectorAll('[data-orbit-node]'));
  const spokeEls = Array.from(orbitRoot.querySelectorAll('[data-spoke]'));
  const packetEls = Array.from(orbitRoot.querySelectorAll('[data-packet]'));
  const catCards = Array.from(document.querySelectorAll('[data-cat-card]'));

  if (!nodeEls.length) return;

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isFinePointer = window.matchMedia('(pointer: fine)').matches;
  const total = nodeEls.length;
  const pad2 = (n) => String(n).padStart(2, '0');

  let activeIndex = 0;
  let allActive = false;
  let hoverPaused = false;
  let userLocked = false;
  let switchTimer = null;

  const updateInspectorContent = (fn) => {
    if (!inspector || prefersReducedMotion) {
      fn();
      return;
    }
    inspector.classList.add('is-switching');
    clearTimeout(switchTimer);
    switchTimer = setTimeout(() => {
      fn();
      inspector.classList.remove('is-switching');
    }, 110);
  };

  const highlightCategoryCard = (catId) => {
    catCards.forEach((card) => {
      card.classList.toggle('is-highlighted', Boolean(catId) && card.getAttribute('data-cat-card') === String(catId));
    });
  };

  const selectNode = (index, options = {}) => {
    const idx = ((index % total) + total) % total;
    activeIndex = idx;
    allActive = false;
    if (options.lock) userLocked = true;

    orbitRoot.classList.remove('is-all-active');
    if (coreBtn) coreBtn.setAttribute('aria-pressed', 'false');

    nodeEls.forEach((el, i) => {
      const active = i === idx;
      el.classList.toggle('is-active', active);
      el.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    spokeEls.forEach((el, i) => el.classList.toggle('is-active', i === idx));
    packetEls.forEach((el, i) => el.classList.toggle('is-active', i === idx));

    const node = nodeEls[idx];
    const catId = node.getAttribute('data-cat-id') || '';
    const catName = node.getAttribute('data-cat-name') || '';
    const catBlurb = node.getAttribute('data-cat-blurb') || '';

    highlightCategoryCard(catId);

    updateInspectorContent(() => {
      if (metaEl) metaEl.textContent = `${pad2(idx + 1)} / ${pad2(total)} · PARTNER PATHWAY`;
      if (titleEl) titleEl.textContent = catName;
      if (descEl) descEl.textContent = catBlurb;
      if (applyEl) {
        applyEl.href = catId ? `/partners/apply?category=${encodeURIComponent(catId)}` : '/partners/apply';
        applyEl.textContent = 'Apply in this category →';
      }
      if (jumpEl) {
        jumpEl.href = catId ? `#cat-${catId}` : '#categories';
        jumpEl.textContent = 'View category ↓';
      }
    });
  };

  const activateAllOverview = () => {
    allActive = true;
    userLocked = true;
    orbitRoot.classList.add('is-all-active');
    if (coreBtn) coreBtn.setAttribute('aria-pressed', 'true');

    nodeEls.forEach((el) => el.setAttribute('aria-pressed', 'false'));
    highlightCategoryCard(null);

    if (!prefersReducedMotion && typeof window.gsap !== 'undefined' && coreBtn) {
      window.gsap.fromTo(
        '.spx-core-pulse',
        { scale: 0.85, opacity: 0.85 },
        { scale: 1.95, opacity: 0, duration: 0.85, ease: 'power2.out', clearProps: 'transform,opacity' }
      );
    }

    updateInspectorContent(() => {
      if (metaEl) metaEl.textContent = `ALL ${pad2(total)} PATHWAYS · ECOSYSTEM OVERVIEW`;
      if (titleEl) titleEl.textContent = 'EVOGOVCON Strategic Partner Network';
      if (descEl) {
        descEl.textContent =
          'Connecting training institutions, chambers, prime contractors, workforce boards, technology innovators and community organizations.';
      }
      if (applyEl) {
        applyEl.href = '/partners/apply';
        applyEl.textContent = 'Become a Strategic Partner →';
      }
      if (jumpEl) {
        jumpEl.href = '#categories';
        jumpEl.textContent = 'Explore all categories ↓';
      }
    });
  };

  // Node interactions: hover, focus, click, and arrow-key navigation
  nodeEls.forEach((node, i) => {
    node.addEventListener('mouseenter', () => selectNode(i));
    node.addEventListener('focus', () => selectNode(i));
    node.addEventListener('click', () => selectNode(i, { lock: true }));
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectNode(i, { lock: true });
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
        e.preventDefault();
        const next = (i + 1) % total;
        nodeEls[next].focus();
        selectNode(next, { lock: true });
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = (i - 1 + total) % total;
        nodeEls[prev].focus();
        selectNode(prev, { lock: true });
      }
    });
  });

  // Central official EVOGOVCON icon toggle
  if (coreBtn) {
    coreBtn.addEventListener('click', () => {
      if (allActive) {
        selectNode(activeIndex, { lock: true });
      } else {
        activateAllOverview();
      }
    });
  }

  // Inspector prev / next buttons
  if (prevBtn) {
    prevBtn.addEventListener('click', () => selectNode(activeIndex - 1, { lock: true }));
  }
  if (nextBtn) {
    nextBtn.addEventListener('click', () => selectNode(activeIndex + 1, { lock: true }));
  }

  // Smooth jump to category card below
  if (jumpEl) {
    jumpEl.addEventListener('click', (e) => {
      const href = jumpEl.getAttribute('href') || '';
      if (!href.startsWith('#')) return;
      const target = document.querySelector(href);
      if (!target) return;
      e.preventDefault();
      target.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'center' });
      if (target.hasAttribute('data-cat-card')) {
        highlightCategoryCard(target.getAttribute('data-cat-card'));
      }
    });
  }

  // Sync hovering category cards below back to the orbit
  catCards.forEach((card) => {
    card.addEventListener('mouseenter', () => {
      const id = card.getAttribute('data-cat-card');
      const matchIdx = nodeEls.findIndex((n) => n.getAttribute('data-cat-id') === id);
      if (matchIdx !== -1) selectNode(matchIdx);
    });
  });

  // Pause auto-tour while pointer or keyboard focus is inside the orbital widget
  orbitRoot.addEventListener('mouseenter', () => {
    hoverPaused = true;
  });
  orbitRoot.addEventListener('mouseleave', () => {
    hoverPaused = false;
  });
  orbitRoot.addEventListener('focusin', () => {
    hoverPaused = true;
  });
  orbitRoot.addEventListener('focusout', () => {
    hoverPaused = false;
  });

  // Gentle auto-tour until user locks a selection
  if (!prefersReducedMotion && total > 1) {
    setInterval(() => {
      if (hoverPaused || userLocked || document.hidden) return;
      selectNode(activeIndex + 1);
    }, 4000);
  }

  // Cursor-reactive hero spotlight & subtle 3D holographic tilt on the orbital stage
  if (!prefersReducedMotion && isFinePointer) {
    let rafHero = 0;
    hero.addEventListener(
      'mousemove',
      (e) => {
        if (rafHero) return;
        rafHero = requestAnimationFrame(() => {
          const rect = hero.getBoundingClientRect();
          const mx = (((e.clientX - rect.left) / rect.width) * 100).toFixed(1);
          const my = (((e.clientY - rect.top) / rect.height) * 100).toFixed(1);
          hero.style.setProperty('--hero-mx', `${mx}%`);
          hero.style.setProperty('--hero-my', `${my}%`);
          rafHero = 0;
        });
      },
      { passive: true }
    );

    if (stage) {
      let rafStage = 0;
      stage.addEventListener(
        'mousemove',
        (e) => {
          if (rafStage) return;
          rafStage = requestAnimationFrame(() => {
            const rect = stage.getBoundingClientRect();
            const nx = (e.clientX - rect.left) / rect.width - 0.5;
            const ny = (e.clientY - rect.top) / rect.height - 0.5;
            stage.style.setProperty('--orbit-rx', `${(-ny * 10).toFixed(2)}deg`);
            stage.style.setProperty('--orbit-ry', `${(nx * 10).toFixed(2)}deg`);
            rafStage = 0;
          });
        },
        { passive: true }
      );
      stage.addEventListener('mouseleave', () => {
        stage.style.setProperty('--orbit-rx', '0deg');
        stage.style.setProperty('--orbit-ry', '0deg');
      });
    }
  }

  // Staggered GSAP entrance choreography
  const runEntrance = () => {
    if (prefersReducedMotion || typeof window.gsap === 'undefined') return;
    const gsap = window.gsap;
    const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });

    const copyReveals = hero.querySelectorAll('.spx-hero-copy [data-spx-reveal]');
    if (copyReveals.length) {
      tl.fromTo(
        copyReveals,
        { y: 20, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.62, stagger: 0.08, clearProps: 'transform,opacity' }
      );
    }

    if (coreBtn) {
      tl.fromTo(
        coreBtn,
        { xPercent: -50.4, yPercent: -52, scale: 0.65, opacity: 0 },
        {
          xPercent: -50.4,
          yPercent: -52,
          scale: 1,
          opacity: 1,
          duration: 0.7,
          ease: 'back.out(1.5)',
          clearProps: 'transform,opacity',
        },
        0.1
      );
    }

    if (spokeEls.length) {
      spokeEls.forEach((line) => {
        const x1 = parseFloat(line.getAttribute('x1')) || 200;
        const y1 = parseFloat(line.getAttribute('y1')) || 200;
        const x2 = parseFloat(line.getAttribute('x2')) || 200;
        const y2 = parseFloat(line.getAttribute('y2')) || 200;
        const len = Math.hypot(x2 - x1, y2 - y1);
        line.style.strokeDasharray = `${len}`;
        line.style.strokeDashoffset = `${len}`;
      });
      tl.to(
        spokeEls,
        {
          strokeDashoffset: 0,
          duration: 0.65,
          stagger: 0.045,
          onComplete: () => {
            spokeEls.forEach((line) => {
              line.style.strokeDasharray = '';
              line.style.strokeDashoffset = '';
            });
          },
        },
        0.22
      );
    }

    if (nodeEls.length) {
      tl.fromTo(
        nodeEls,
        { opacity: 0, scale: 0.6, transformOrigin: 'center center' },
        { opacity: 1, scale: 1, duration: 0.45, stagger: 0.05, clearProps: 'transform,opacity' },
        0.34
      );
    }

    if (inspector) {
      tl.fromTo(
        inspector,
        { y: 16, opacity: 0 },
        { y: 0, opacity: 1, duration: 0.55, clearProps: 'transform,opacity' },
        0.42
      );
    }
  };

  if (document.readyState === 'complete') {
    runEntrance();
  } else {
    window.addEventListener('load', runEntrance, { once: true });
  }
})();
