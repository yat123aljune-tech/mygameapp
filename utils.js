import { ORIGIN_X, ORIGIN_Y, TILE_WIDTH, TILE_HEIGHT, CELL_SIZE } from './constants.js';

export function isoToScreen(x, y) {
    const screenX = ORIGIN_X + (x - y) * (TILE_WIDTH / 2);
    const screenY = ORIGIN_Y + (x + y) * (TILE_HEIGHT / 2);
    return { x: screenX, y: screenY };
}

export function screenToIso(x, y) {
    const screenX = x - ORIGIN_X;
    const screenY = y - ORIGIN_Y;

    const gridX = Math.round((screenX / (TILE_WIDTH / 2) + screenY / (TILE_HEIGHT / 2)) / 2);
    const gridY = Math.round((screenY / (TILE_HEIGHT / 2) - screenX / (TILE_WIDTH / 2)) / 2);
    
    return { x: gridX, y: gridY };
}

export function distance(x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    return Math.sqrt(dx * dx + dy * dy);
}

export function createProjectile(source, target) {
    const gameGridEl = document.getElementById('game-grid');
    if (!gameGridEl) return;

    const projectile = document.createElement('div');
    projectile.classList.add('projectile');
    
    const startX = source.element.offsetLeft + CELL_SIZE / 2;
    const startY = source.element.offsetTop + CELL_SIZE / 4; // Start from visual center
    
    projectile.style.left = `${startX}px`;
    projectile.style.top = `${startY}px`;
    
    gameGridEl.appendChild(projectile);

    requestAnimationFrame(() => {
        const endX = target.pixelX + (CELL_SIZE / 4);
        const endY = target.pixelY + (CELL_SIZE / 4);
        projectile.style.left = `${endX}px`;
        projectile.style.top = `${endY}px`;
    });

    setTimeout(() => {
        projectile.remove();
    }, 200); // Must match transition time in CSS
}
