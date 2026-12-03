/** Expand the visible portfolio cards in one accessible, native dialog. */
export function initPortfolio() {
  const section = document.getElementById('clients');
  const dialog = section?.querySelector('#portfolio-dialog');
  const body = dialog?.querySelector('[data-portfolio-dialog-body]');
  const close = dialog?.querySelector('[data-portfolio-close]');
  const triggers = section?.querySelectorAll('[data-portfolio-preview]') || [];

  // The project summaries remain available when native dialogs are unsupported.
  triggers.forEach(trigger => { trigger.hidden = true; });
  if (!dialog || !body || !close || typeof dialog.showModal !== 'function') return;

  let returnFocus = null;
  let startedOnBackdrop = false;

  triggers.forEach(trigger => {
    const card = trigger.closest('[data-portfolio-card]');
    const art = card?.querySelector('.portfolio-art');
    const details = card?.querySelector('template[data-portfolio-details]');
    if (!art || !details?.content.querySelector('h2')) return;

    trigger.hidden = false;
    trigger.addEventListener('click', () => {
      if (dialog.open) return;
      const visual = art.cloneNode(true);
      visual.classList.add('portfolio-preview-art');
      visual.querySelectorAll('img').forEach(img => { img.loading = 'eager'; });
      const copy = details.content.cloneNode(true);
      copy.querySelector('h2').id = 'portfolio-preview-title';
      body.replaceChildren(visual, copy);
      returnFocus = trigger;
      startedOnBackdrop = false;
      dialog.showModal();
      dialog.scrollTop = 0;
      close.focus({ preventScroll: true });
    });
  });

  close.addEventListener('click', () => dialog.close());

  const isBackdrop = event => {
    if (event.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom;
  };

  dialog.addEventListener('pointerdown', event => {
    startedOnBackdrop = event.isPrimary && event.button === 0 && isBackdrop(event);
  });
  dialog.addEventListener('pointercancel', () => { startedOnBackdrop = false; });
  dialog.addEventListener('click', event => {
    // A drag that begins inside the preview must not dismiss it on release.
    if (startedOnBackdrop && isBackdrop(event)) dialog.close();
    startedOnBackdrop = false;
  });
  dialog.addEventListener('close', () => {
    startedOnBackdrop = false;
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  });
}
