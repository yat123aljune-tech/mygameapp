import { GRID_SIZE, CELL_SIZE, TILE_WIDTH } from './constants.js';
import { isoToScreen } from './utils.js';
import { gameState } from './state.js';

export function initLevel(gameGridEl) {
    // Create grid cells
    for (let y = 0; y < GRID_SIZE; y++) {
        for (let x = 0; x < GRID_SIZE; x++) {
            const cell = document.createElement('div');
            cell.classList.add('grid-cell');
            cell.dataset.x = x;
            cell.dataset.y = y;

            if (x <= 1 || x >= GRID_SIZE - 2 || y <= 1 || y >= GRID_SIZE - 2) {
                cell.classList.add('grid-cell-edge');
            }

            const screenPos = isoToScreen(x, y);
            cell.style.left = `${screenPos.x - TILE_WIDTH / 2}px`;
            cell.style.top = `${screenPos.y - CELL_SIZE / 4}px`;
            cell.style.zIndex = x + y;

            gameGridEl.appendChild(cell);
            gameState.cellElements[y][x] = cell;
        }
    }

    // Helper to place a rock
    const placeRock = (x, y, image, scale = 1, zIndexOffset = 10, isObstacle = false, customStyle = {}) => {
        const rockEl = document.createElement('div');
        rockEl.classList.add('rock');
        const screenPos = isoToScreen(x, y);
        
        // Default positioning logic
        let left = screenPos.x - CELL_SIZE;
        let top = screenPos.y - CELL_SIZE * 0.67;

        // Apply custom offsets if provided
        if (customStyle.leftOffset) left = screenPos.x - (CELL_SIZE * customStyle.leftOffset);
        if (customStyle.topOffset) top = screenPos.y - (CELL_SIZE * customStyle.topOffset);

        rockEl.style.left = `${left}px`;
        rockEl.style.top = `${top}px`;
        rockEl.style.zIndex = x + y + zIndexOffset;
        rockEl.style.backgroundImage = `url('${image}')`;
        if (scale !== 1) rockEl.style.transform = `scale(${scale})`;
        
        if (customStyle.backgroundSize) rockEl.style.backgroundSize = customStyle.backgroundSize;
        if (customStyle.objectFit) rockEl.style.objectFit = customStyle.objectFit;
        if (customStyle.objectPosition) rockEl.style.objectPosition = customStyle.objectPosition;

        gameGridEl.appendChild(rockEl);

        if (isObstacle && x >= 0 && x < GRID_SIZE && y >= 0 && y < GRID_SIZE) {
            gameState.grid[y][x] = { type: 'OBSTACLE', id: `obs_${x}_${y}` };
        }
    };

    // --- Rock Placement Logic (Optimized) ---
    
    const rockImages = ['image/rock.png', 'image/rock1.png', 'image/rock2.png', 'image/rock3.png', 'image/rock4.png'];
    for (let i = 0; i < 5; i++) {
        const x = 0;
        const y = GRID_SIZE - 1 - i;
        placeRock(x, y, rockImages[i], 1, 10, false); // Base rock
        placeRock(x, y, rockImages[i], 1, 10, true); // Top rock (sets obstacle)
    }

    // Specific Rocks Configuration
    const rocks = [
        { x: -1, y: GRID_SIZE - 3, img: 'image/rock1.png', scale: 3, z: 9, style: { leftOffset: 2, topOffset: 0.5 } },
        { x: -2, y: GRID_SIZE - 3, img: 'image/first-bg-rock.png', scale: 4, z: 8, style: { leftOffset: 0.5, topOffset: 1.5 } },
        { x: -1, y: 5, img: 'image/grass.png', scale: 4, z: -1, style: { leftOffset: 2.5, topOffset: 1.1 } },
        { x: -1, y: 0, img: 'image/bush.png', scale: 4, z: -6, style: { leftOffset: 1.2, topOffset: 1.2 } },
        { x: 2, y: 0, img: 'image/bush1.png', scale: 2, z: 50, style: { leftOffset: 3.3, topOffset: 1.2 } },
        { x: 3, y: 0, img: 'image/bush1.png', scale: 1, z: 100, style: { leftOffset: 4.3, topOffset: 0.6 } },
        { x: 4, y: 4, img: 'image/bush1.png', scale: 1, z: 100, style: { leftOffset: 3.4, topOffset: 1.6 } },
        { x: 4, y: 0, img: 'image/cave.png', scale: 1, z: 1500, style: { leftOffset: 1.4, topOffset: 1.4 } },
        { x: 0, y: 0, img: 'image/thornrock.png', scale: 4, z: -6, style: { leftOffset: 0.5, topOffset: 0.3, backgroundSize: 'contain' } },
        { x: 0, y: 0, img: 'image/rock.png', scale: 1.5, z: 5, style: { leftOffset: 0.2, topOffset: 0.8 } },
        { x: -1, y: 1, img: 'image/bush.png', scale: 4, z: -6, style: { leftOffset: 1.2, topOffset: 1.2 } },
        { x: -1, y: 5, img: 'image/thornrock.png', scale: 5, z: -2, style: { leftOffset: 1.2, topOffset: 0.3, backgroundSize: 'contain' } },
        { x: -1, y: 3, img: 'image/bush1.png', scale: 1.7, z: 100, style: { leftOffset: 0.8, topOffset: 0.7 } },
        { x: -1, y: 0, img: 'image/bush1.png', scale: 1.6, z: 40, style: { leftOffset: 1.0, topOffset: 0.6 } },
        { x: -1, y: 6, img: 'image/birdstatute.png', scale: 1.5, z: 20, style: { leftOffset: 1.5, topOffset: 0.3, backgroundSize: 'contain', objectFit: 'contain', objectPosition: 'center top' } },
        { x: -1, y: 7, img: 'image/statute.png', scale: 1, z: 20, style: { leftOffset: 1.5, topOffset: 0.7, backgroundSize: 'contain', objectFit: 'contain', objectPosition: 'center top' } },
        { x: 6, y: 0, img: 'image/rock.png', scale: 1.5, z: 1600, style: { leftOffset: 1.7, topOffset: 1.8 } },
        { x: 4, y: 4, img: 'image/bush1.png', scale: 1, z: 100, style: { leftOffset: 3.4, topOffset: 1.5 } },
        { x: 6, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 1.0, topOffset: 1.3 } },
        { x: 7, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 1.0, topOffset: 1.3 } },
        { x: 8, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 1.0, topOffset: 1.3 } },
        { x: 9, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 1.0, topOffset: 1.3 } },
        { x: 10, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 1.0, topOffset: 1.3 } },
        { x: 11, y: 0, img: 'image/rock.png', scale: 1.5, z: 1700, style: { leftOffset: 1.0, topOffset: 1.4 } },
        { x: 12, y: 0, img: 'image/rock1.png', scale: 1.5, z: 1700, style: { leftOffset: 1.0, topOffset: 1.4 } },
        { x: 13, y: 0, img: 'image/rock.png', scale: 1.5, z: 1700, style: { leftOffset: 1.0, topOffset: 1.4 } },
         { x: 14, y: 0, img: 'image/rock.png', scale: 1.5, z: 1700, style: { leftOffset: 1.0, topOffset: 1.29 } },
        { x: 6, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 0.5, topOffset: 1.3 } },
        { x: 7, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 0.5, topOffset: 1.3 } },
        { x: 8, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 0.5, topOffset: 1.3 } },
        { x: 9, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 0.5, topOffset: 1.3 } },
        { x: 10, y: 0, img: 'image/tree.png', scale: 1.2, z: 1700, style: { leftOffset: 0.5, topOffset: 1.3 } },
        { x: 11, y: 0, img: 'image/rock.png', scale: 1.5, z: 1700, style: { leftOffset: 0.5, topOffset: 1.4 } },
        { x: 12, y: 0, img: 'image/rock1.png', scale: 1.5, z: 1700, style: { leftOffset: 0.5, topOffset: 1.4 } },
        { x: 13, y: 0, img: 'image/rock.png', scale: 1.5, z: 1700, style: { leftOffset: 0.5, topOffset: 1.4 } },
         { x: 14, y: 0, img: 'image/rock.png', scale: 1.5, z: 1700, style: { leftOffset: 0.5, topOffset: 1.29 } },
        { x: 14, y: 0, img: 'image/rock.png', scale: 2.5, z: 1700, style: { leftOffset: 0.1, topOffset: 1.0 } },
        { x: 15, y: 0, img: 'image/first-bg-rock.png', scale: 3.5, z: 1700, style: { leftOffset: 1.0, topOffset: 0.1 } },
        { x: 15, y: 0, img: 'image/first-bg-rock.png', scale: 3.5, z: 1700, style: { leftOffset: 0.5, topOffset: 0.1 } },
         { x: 14, y: 0, img: 'image/rock3.png', scale: 3.5, z: 1700, style: { leftOffset: 0.1, topOffset: 0.1 } }
    ];

    rocks.forEach(r => {
        placeRock(r.x, r.y, r.img, r.scale, r.z, false, r.style);
    });
}
