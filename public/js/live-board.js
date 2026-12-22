(() => {
    const board = document.querySelector('.live-board');
    if (!board) return;

    // Auto-submit filter chips on toggle
    board.querySelectorAll('.board-filters input').forEach(input => {
        input.addEventListener('change', () => input.form.requestSubmit());
    });

    const cards = [...board.querySelectorAll('.opp-card')];
    if (!cards.length) return;

    // Progressive client-side pagination so feeds with dozens/hundreds of items
    // stay fast and scannable while preserving full SSR & ?view=<id> deep links.
    const PAGE_SIZE = 15;
    let visibleCount = PAGE_SIZE;
    const paginationBar = document.getElementById('opp-pagination');
    const pageStatus = document.getElementById('opp-page-status');
    const loadMoreBtn = document.getElementById('opp-load-more');

    function applyPagination(ensureIndex = -1) {
        if (ensureIndex >= visibleCount) {
            visibleCount = Math.ceil((ensureIndex + 1) / PAGE_SIZE) * PAGE_SIZE;
        }
        cards.forEach((card, idx) => {
            card.hidden = idx >= visibleCount;
        });
        if (paginationBar && pageStatus && loadMoreBtn) {
            if (cards.length <= PAGE_SIZE) {
                paginationBar.hidden = true;
            } else {
                const shown = Math.min(visibleCount, cards.length);
                paginationBar.hidden = false;
                pageStatus.textContent = `Showing ${shown} of ${cards.length} opportunities`;
                loadMoreBtn.hidden = shown >= cards.length;
            }
        }
    }

    if (loadMoreBtn) {
        loadMoreBtn.addEventListener('click', () => {
            visibleCount += PAGE_SIZE;
            applyPagination();
        });
    }

    // Slide-Out Detail Drawer
    const backdrop = document.getElementById('opp-drawer-backdrop');
    const drawerBody = document.getElementById('opp-drawer-body');
    const closeBtn = document.getElementById('opp-drawer-close');
    const prevBtn = document.getElementById('opp-drawer-prev');
    const nextBtn = document.getElementById('opp-drawer-next');
    if (!backdrop || !drawerBody) {
        applyPagination();
        return;
    }

    let activeIdx = -1;
    let lastTrigger = null;

    function returnActivePanel() {
        if (activeIdx < 0) return;
        const prevCard = cards[activeIdx];
        if (!prevCard) return;
        prevCard.classList.remove('is-selected');
        const link = prevCard.querySelector('.opp-card-link');
        if (link) link.setAttribute('aria-current', 'false');
        const panel = document.getElementById('listing-' + activeIdx);
        if (panel) {
            panel.hidden = true;
            prevCard.appendChild(panel);
        }
    }

    function closeDrawer(restoreFocus = true) {
        returnActivePanel();
        activeIdx = -1;
        backdrop.hidden = true;
        document.body.style.overflow = '';
        const url = new URL(location.href);
        if (url.searchParams.has('view')) {
            url.searchParams.delete('view');
            history.replaceState(null, '', url.pathname + (url.searchParams.size ? '?' + url.searchParams : ''));
        }
        if (restoreFocus && lastTrigger && typeof lastTrigger.focus === 'function') {
            lastTrigger.focus();
        }
    }

    function openDrawer(index, triggerEl = null) {
        if (index < 0 || index >= cards.length) return;
        if (triggerEl) lastTrigger = triggerEl;
        applyPagination(index);
        returnActivePanel();

        activeIdx = index;
        const card = cards[index];
        card.classList.add('is-selected');
        const link = card.querySelector('.opp-card-link');
        if (link) {
            link.setAttribute('aria-current', 'true');
            history.replaceState(null, '', link.href.split('#')[0]);
        }

        const panel = document.getElementById('listing-' + index);
        if (!panel) return;
        drawerBody.appendChild(panel);
        panel.hidden = false;
        backdrop.hidden = false;
        document.body.style.overflow = 'hidden';
        drawerBody.scrollTop = 0;

        if (prevBtn) prevBtn.disabled = index <= 0;
        if (nextBtn) nextBtn.disabled = index >= cards.length - 1;
        panel.focus({ preventScroll: true });
    }

    cards.forEach((card, idx) => {
        // Hide any SSR inline panel until drawer opens unless JS is disabled
        const panel = document.getElementById('listing-' + idx);
        if (panel && !card.classList.contains('is-selected')) panel.hidden = true;

        card.querySelectorAll('.opp-card-link, [data-drawer-trigger]').forEach(trigger => {
            trigger.addEventListener('click', event => {
                if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                openDrawer(idx, trigger);
            });
        });
    });

    if (closeBtn) closeBtn.addEventListener('click', () => closeDrawer(true));
    if (prevBtn) prevBtn.addEventListener('click', () => { if (activeIdx > 0) openDrawer(activeIdx - 1); });
    if (nextBtn) nextBtn.addEventListener('click', () => { if (activeIdx < cards.length - 1) openDrawer(activeIdx + 1); });

    backdrop.addEventListener('click', event => {
        if (event.target === backdrop) closeDrawer(true);
    });
    document.addEventListener('keydown', event => {
        if (backdrop.hidden) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closeDrawer(true);
        }
    });

    // Only auto-open the drawer when the visitor navigated directly to ?view=<id>
    const initialIdx = cards.findIndex(c => c.classList.contains('is-selected'));
    if (initialIdx >= 0 && new URLSearchParams(location.search).has('view')) {
        applyPagination(initialIdx);
        cards[initialIdx].scrollIntoView({ block: 'nearest' });
        openDrawer(initialIdx);
    } else {
        // Clear any default inline panel so the clean card feed shows first
        if (initialIdx >= 0) {
            const p = document.getElementById('listing-' + initialIdx);
            if (p) p.hidden = true;
            cards[initialIdx].classList.remove('is-selected');
        }
        applyPagination();
    }
    board.classList.add('enhanced');
})();
