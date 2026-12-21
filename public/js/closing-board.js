(() => {
    const board = document.querySelector('.closing-board');
    const list = board?.querySelector('.closing-list');
    const queue = list?.querySelector('template')?.content;
    if (!queue?.firstElementChild) return;
    list.querySelector('template').remove();
    const controls = board.querySelector('.closing-controls');
    const play = controls.querySelector('[data-play]');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let paused = reduced.matches;
    let timer;

    function advance() {
        const incoming = queue.firstElementChild;
        const before = [...list.querySelectorAll('.closing-row')].map(row => row.offsetTop);
        queue.append(list.firstElementChild);
        list.append(incoming);
        if (!reduced.matches) {
            list.querySelectorAll('.closing-row').forEach((row, i) => {
                const shift = row === incoming ? 12 : before[i+1] - row.offsetTop;
                row.animate?.([
                    {transform:'translateY(' + shift + 'px)', opacity:row === incoming ? 0 : 1},
                    {transform:'translateY(0)', opacity:1}
                ], {duration:420, easing:'ease-out'});
            });
        }
    }
    function schedule() {
        clearTimeout(timer);
        play.textContent = paused ? 'Play' : 'Pause';
        if (paused || document.hidden || list.matches(':hover, :focus-within')) return;
        timer = setTimeout(() => {
            advance();
            schedule();
        }, 4500);
    }
    controls.hidden = false;
    play.addEventListener('click', () => { paused = !paused; schedule(); });
    controls.querySelector('[data-next]').addEventListener('click', () => { advance(); schedule(); });
    list.addEventListener('mouseenter', schedule);
    list.addEventListener('mouseleave', schedule);
    list.addEventListener('focusin', schedule);
    list.addEventListener('focusout', () => queueMicrotask(schedule));
    document.addEventListener('visibilitychange', schedule);
    reduced.addEventListener('change', () => { paused = reduced.matches; schedule(); });
    schedule();
})();
