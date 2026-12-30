// Plays a linked video in a dialog. Without JavaScript the link still opens YouTube.
(() => {
    const trigger = document.querySelector('[data-video-modal]');
    const dialog = document.getElementById('video-modal');
    if (!trigger || !dialog || typeof dialog.showModal !== 'function') return;
    const frame = dialog.querySelector('.video-modal-frame');

    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.querySelector('[data-new-tab-note]')?.remove();

    trigger.addEventListener('click', event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const player = document.createElement('iframe');
        player.src = 'https://www.youtube-nocookie.com/embed/' + trigger.dataset.videoModal + '?autoplay=1&rel=0';
        player.title = 'EVOGOVCON video walkthrough';
        player.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
        player.allowFullscreen = true;
        player.referrerPolicy = 'strict-origin-when-cross-origin';
        frame.replaceChildren(player);
        document.body.style.overflow = 'hidden';
        dialog.showModal();
    });

    // Close button, or a click on the backdrop outside the panel.
    dialog.addEventListener('click', event => {
        if (event.target === dialog || event.target.closest('[data-video-close]')) dialog.close();
    });
    // Removing the player stops the sound. Runs for Escape as well.
    dialog.addEventListener('close', () => {
        frame.replaceChildren();
        document.body.style.overflow = '';
        trigger.focus();
    });
})();
