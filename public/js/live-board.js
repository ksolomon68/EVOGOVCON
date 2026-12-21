(() => {
    const board = document.querySelector('.live-board');
    if (!board) return;
    board.querySelectorAll('.board-filters input').forEach(input => {
        input.addEventListener('change', () => input.form.requestSubmit());
    });
    const links = [...board.querySelectorAll('.board-row > a')];
    if (!links.length) return;

    // Move the original detail node so unsent form fields survive switching rows.
    const pane = board.querySelector('.board-pane');
    const wide = matchMedia('(min-width: 981px)');
    let active;
    function display(link, focus) {
        if (active) {
            active.setAttribute('aria-current', 'false');
            const old = document.getElementById(active.getAttribute('aria-controls'));
            old.hidden = true;
            active.closest('.board-entry').append(old);
        }
        active = link;
        link.setAttribute('aria-current', 'true');
        const detail = document.getElementById(link.getAttribute('aria-controls'));
        if (wide.matches) pane.append(detail);
        detail.hidden = false;
        if (focus) {
            detail.focus({preventScroll:true});
            if (!wide.matches) detail.scrollIntoView({block:'start'});
            else detail.scrollTop = 0;
        }
    }
    links.forEach(link => link.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        history.replaceState(null, '', link.href.split('#')[0]);
        display(link, true);
    }));
    const initial = links.find(link => link.getAttribute('aria-current') === 'true');
    display(initial, false);
    board.classList.add('enhanced');
    if (new URLSearchParams(location.search).has('view')) initial.scrollIntoView({block:'nearest'});
    wide.addEventListener('change', () => display(active, false));
})();
