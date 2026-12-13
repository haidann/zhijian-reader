const reduced = matchMedia('(prefers-reduced-motion: reduce)');
let running;

export function turnEffect(preference) {
    if (reduced.matches || !Element.prototype.animate) return 'none';
    return preference || 'none';
}

export function stopTurn() {
    if (!running) return;
    const { sheet, outgoing, incoming } = running;
    running = null;
    outgoing.cancel();
    incoming?.cancel();
    sheet.remove();
}

reduced.addEventListener('change', stopTurn);
document.addEventListener('visibilitychange', stopTurn);

// Freeze the outgoing page only after the destination is ready. The live reader owns
// navigation and progress throughout the transition, including on interruption.
export function captureTurn(surface, effect, direction) {
    if (!direction || effect === 'none' || !surface.firstElementChild) return null;
    const sheet = document.createElement('div');
    sheet.className = 'turn-sheet';
    sheet.dataset.effect = effect;
    sheet.setAttribute('aria-hidden', 'true');
    sheet.inert = true;
    if (surface.classList.contains('comic-surface')) {
        const images = [...surface.querySelectorAll('.comic-page img')];
        if (!images.length) return null;
        const origin = surface.getBoundingClientRect();
        const rects = images.map(image => image.getBoundingClientRect());
        sheet.classList.add('comic-surface');
        images.forEach((image, index) => {
            const rect = rects[index];
            Object.assign(image.style, {
                left:rect.left - origin.left + 'px', top:rect.top - origin.top + 'px',
                width:rect.width + 'px', height:rect.height + 'px',
            });
            sheet.append(image);
        });
    } else {
        const article = surface.firstElementChild;
        // Avoid duplicating very large single-chapter books on a phone.
        if (article.childElementCount > 1200 || article.textContent.length > 80000
                || article.getElementsByTagName('*').length > 2000) return null;
        const copy = document.createElement('div');
        copy.className = 'turn-scroll ' + surface.className;
        copy.style.setProperty('--page-width', surface.clientWidth + 'px');
        copy.append(article.cloneNode(true));
        sheet.append(copy);
        for (const id of ['edge-cover', 'edge-cover-right']) {
            const mask = document.getElementById(id);
            if (!mask.offsetWidth) continue;
            const edge = mask.cloneNode(false);
            edge.removeAttribute('id');
            if (id === 'edge-cover-right') Object.assign(edge.style, { left:'auto', right:'0' });
            sheet.append(edge);
        }
    }
    return { sheet, effect, direction, offset:surface.scrollLeft };
}

export function playTurn(surface, capture) {
    if (!capture || reduced.matches) return;
    stopTurn();
    const { sheet, effect, direction, offset } = capture;
    surface.parentElement.querySelector('.comic-dimmer').before(sheet);
    const copy = sheet.querySelector('.turn-scroll');
    if (copy) copy.scrollLeft = offset;
    const options = { duration:effect === 'fade' ? 165 : 235, easing:'cubic-bezier(.22,.68,.32,1)', fill:'both' };
    let frames;
    let incoming;
    if (effect === 'fade') {
        frames = { opacity:[1, 0] };
    } else if (effect === 'depth') {
        frames = { transform:['none', 'translateX(' + -direction * 9 + '%) scale(.88)'], opacity:[1, 0] };
    } else {
        const shift = direction * surface.clientWidth;
        frames = { transform:['none', 'translateX(' + -shift + 'px)'] };
        if (effect === 'slide') {
            incoming = surface.animate({ transform:['translateX(' + shift + 'px)', 'none'] }, options);
        }
    }
    const outgoing = sheet.animate(frames, options);
    running = { sheet, outgoing, incoming };
    outgoing.onfinish = outgoing.oncancel = () => {
        if (running?.sheet === sheet) stopTurn();
    };
}
