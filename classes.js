import {
    BUILDING_STATS,
    ENEMY_STATS,
    TROOP_STATS,
    TILE_WIDTH,
    CELL_SIZE,
    GRID_SIZE,
    VILLAGER_HALF_WIDTH,
    VILLAGER_FOOT_OFFSET_Y
} from './constants.js';
import { gameState } from './state.js';
import { supabase } from './supabaseClient.js';
import { distance, createProjectile, isoToScreen } from './utils.js';

const villagerUpdateSchema = {
    x: true,
    y: true,
    target_x: true,
    target_y: true,
    state: true,
    role: true,
    final_dest_x: true,
    final_dest_y: true
};
let villagerUpdateMinimalMode = false;
let villagerUpdateDisabled = false;
let villagerUpdateFilterHasUserId = true;

function safeInt(value) {
    return Number.isFinite(value) ? Math.round(value) : null;
}

function extractMissingColumn(error) {
    const message = error?.message || '';
    const match = message.match(/'([^']+)' column/);
    return match ? match[1] : null;
}

function applyVillagerSchemaFallback(error) {
    if (!error || error.code !== 'PGRST204') return false;
    const missingColumn = extractMissingColumn(error);
    if (!missingColumn) return false;

    if (Object.prototype.hasOwnProperty.call(villagerUpdateSchema, missingColumn) && villagerUpdateSchema[missingColumn]) {
        villagerUpdateSchema[missingColumn] = false;
        return true;
    }

    return false;
}

function shouldDisableUserIdFilter(error) {
    if (!error) return false;
    const text = `${error.code || ''} ${error.message || ''} ${error.details || ''}`.toLowerCase();
    return text.includes('user_id') && text.includes('column');
}

async function patchVillagerRow(villagerId, userId, payload) {
    let query = supabase
        .from('villagers')
        .update(payload)
        .eq('id', villagerId);

    if (villagerUpdateFilterHasUserId) {
        query = query.eq('user_id', userId);
    }

    const result = await query;
    let error = result.error || null;

    if (error && villagerUpdateFilterHasUserId && shouldDisableUserIdFilter(error)) {
        villagerUpdateFilterHasUserId = false;
        const retryResult = await supabase
            .from('villagers')
            .update(payload)
            .eq('id', villagerId);
        error = retryResult.error || null;
    }

    return { error };
}

function applyVillagerValidationFallback(error) {
    if (!error) return false;
    const text = `${error.code || ''} ${error.message || ''} ${error.details || ''}`.toLowerCase();
    let changed = false;

    const maybeDisable = (key) => {
        if (villagerUpdateSchema[key]) {
            villagerUpdateSchema[key] = false;
            changed = true;
        }
    };

    if (text.includes('target_x')) maybeDisable('target_x');
    if (text.includes('target_y')) maybeDisable('target_y');
    if (text.includes('final_dest_x')) maybeDisable('final_dest_x');
    if (text.includes('final_dest_y')) maybeDisable('final_dest_y');
    if (text.includes('role')) maybeDisable('role');
    if (text.includes('state')) maybeDisable('state');

    if (!changed && !villagerUpdateMinimalMode) {
        villagerUpdateMinimalMode = true;
        changed = true;
    }
    return changed;
}

function buildVillagerUpdatePayload(villager) {
    if (villagerUpdateDisabled) return {};
    const payload = {};

    if (villagerUpdateSchema.x) {
        const x = safeInt(villager.x);
        if (x !== null) payload.x = x;
    }
    if (villagerUpdateSchema.y) {
        const y = safeInt(villager.y);
        if (y !== null) payload.y = y;
    }
    if (villagerUpdateMinimalMode) {
        return payload;
    }
    if (villagerUpdateSchema.target_x) {
        const targetX = safeInt(villager.targetX);
        if (targetX !== null) payload.target_x = targetX;
    }
    if (villagerUpdateSchema.target_y) {
        const targetY = safeInt(villager.targetY);
        if (targetY !== null) payload.target_y = targetY;
    }
    if (villagerUpdateSchema.state && typeof villager.state === 'string' && villager.state.length > 0) {
        payload.state = villager.state;
    }
    if (villagerUpdateSchema.role && typeof villager.role === 'string' && villager.role.length > 0) {
        payload.role = villager.role;
    }
    if (villagerUpdateSchema.final_dest_x) {
        const finalDestX = safeInt(villager.finalDestX);
        if (finalDestX !== null) payload.final_dest_x = finalDestX;
    }
    if (villagerUpdateSchema.final_dest_y) {
        const finalDestY = safeInt(villager.finalDestY);
        if (finalDestY !== null) payload.final_dest_y = finalDestY;
    }
    return payload;
}

export class GameObject {
    constructor(x, y, hp, maxHp) {
        this.id = crypto.randomUUID();
        this.x = x; // grid x
        this.y = y; // grid y
        this.hp = hp;
        this.maxHp = maxHp;
        this.element = null;
    }

    takeDamage(amount) {
        this.hp -= amount;
        if (this.hp < 0) this.hp = 0;
        this.updateHealthBar();
        
        if (this.element) {
            this.element.classList.add('damaged');
            setTimeout(() => this.element.classList.remove('damaged'), 200);
        }
    }

    createHealthBar() {
        const healthBarTemplate = document.getElementById('health-bar-template');
        if (!healthBarTemplate) return;
        const healthBarNode = healthBarTemplate.content.cloneNode(true);
        this.element.appendChild(healthBarNode);
        this.updateHealthBar();
    }

    updateHealthBar() {
        const healthBarInner = this.element.querySelector('.health-bar-inner');
        if (healthBarInner) {
            const percentage = (this.hp / this.maxHp) * 100;
            healthBarInner.style.width = `${percentage}%`;
            healthBarInner.style.backgroundColor = percentage > 30 ? 'var(--health-high)' : 'var(--health-low)';
        }
    }
}

export class Building extends GameObject {
    constructor(x, y, type) {
        const stats = BUILDING_STATS[type];
        super(x, y, stats.hp, stats.hp);
        this.type = type;
    }
}

export class TownHall extends Building {
    constructor(x, y) {
        super(x, y, 'TOWN_HALL');
    }
}

export class Campfire extends Building {
    constructor(x, y) {
        super(x, y, 'CAMPFIRE');
    }
}

export class Barracks extends Building {
    constructor(x, y) {
        super(x, y, 'BARRACKS');
        this.trainingQueue = [];
        this.trainingTimer = 0;
        this.totalTrainingTime = 0;
        this.finishedTroop = null;
    }

    update(deltaTime) {
        if (this.trainingQueue.length > 0) {
            this.trainingTimer -= deltaTime;
            if (this.trainingTimer <= 0) {
                this.finishedTroop = this.trainingQueue.shift();
                if (this.trainingQueue.length > 0) {
                    const nextTroop = this.trainingQueue[0];
                    this.totalTrainingTime = TROOP_STATS[nextTroop].trainingTime;
                    this.trainingTimer = this.totalTrainingTime;
                } else {
                    this.totalTrainingTime = 0;
                    this.trainingTimer = 0;
                }
            }
        }
    }

    queueTroop(type) {
        const stats = TROOP_STATS[type];
        if (!stats) return;
        
        this.trainingQueue.push(type);
        if (this.trainingQueue.length === 1) {
            this.totalTrainingTime = stats.trainingTime;
            this.trainingTimer = this.totalTrainingTime;
        }
    }

    getTrainingProgress() {
        if (this.trainingQueue.length === 0 || this.totalTrainingTime === 0) return 0;
        return 1 - (this.trainingTimer / this.totalTrainingTime);
    }
}

export class GoldMine extends Building {
    constructor(x, y) {
        super(x, y, 'GOLD_MINE');
        this.productionTime = BUILDING_STATS.GOLD_MINE.productionTime;
        this.productionTimer = this.productionTime;
        this.hasCoin = false;
        this.isTargeted = false;
        this.coinValue = 0;
        this.coinElement = null;
        this.pendingProductionSync = false;
    }

    async updateProductionInDB() {
        const userId = gameState.currentUserId;
        if (!userId) return;

        // Sync production state to DB
        const { error } = await supabase
            .from('buildings')
            .update({
                production_ready: this.hasCoin,
                storage_value: this.coinValue
            })
            .eq('id', this.id)
            .eq('user_id', userId);
    }

    update(deltaTime) {
        if (this.hasCoin) return;

        this.productionTimer -= deltaTime;
        if (this.productionTimer <= 0) {
            this.hasCoin = true;
            this.pendingProductionSync = true;
            // Produces a random amount, minimum of 5. (e.g., 5 to 10)
            this.coinValue = BUILDING_STATS.GOLD_MINE.production + Math.floor(Math.random() * 6);
            this.createCoinElement();
            this.updateProductionInDB();
        }
    }

    createCoinElement() {
        if (!this.element || this.coinElement) return;
        this.coinElement = document.createElement('div');
        this.coinElement.className = 'coin-indicator';
        this.element.appendChild(this.coinElement);
    }

    collect() {
        const value = this.coinValue;
        this.hasCoin = false;
        this.isTargeted = false;
        this.pendingProductionSync = false;
        this.coinValue = 0;
        this.productionTimer = this.productionTime;
        if (this.coinElement) {
            this.coinElement.remove();
            this.coinElement = null;
        }
        this.updateProductionInDB();
        return value;
    }
}

export class FoodMarket extends Building {
    constructor(x, y) {
        super(x, y, 'FOOD_MARKET');
        this.productionTime = BUILDING_STATS.FOOD_MARKET.productionTime;
        this.productionTimer = this.productionTime;
        this.hasElixir = false;
        this.isTargeted = false;
        this.elixirValue = 0;
        this.elixirElement = null;
        this.pendingProductionSync = false;
    }

    async updateProductionInDB() {
        const userId = gameState.currentUserId;
        if (!userId) return;

        const { error } = await supabase
            .from('buildings')
            .update({
                production_ready: this.hasElixir,
                storage_value: this.elixirValue
            })
            .eq('id', this.id)
            .eq('user_id', userId);
    }

    update(deltaTime) {
        if (this.hasElixir) return;

        this.productionTimer -= deltaTime;
        if (this.productionTimer <= 0) {
            this.hasElixir = true;
            this.pendingProductionSync = true;
            // Produces a random amount, minimum of 5.
            this.elixirValue = BUILDING_STATS.FOOD_MARKET.production + Math.floor(Math.random() * 6);
            this.createElixirElement();
            this.updateProductionInDB();
        }
    }

    createElixirElement() {
        if (!this.element || this.elixirElement) return;
        this.elixirElement = document.createElement('div');
        this.elixirElement.className = 'elixir-indicator';
        this.element.appendChild(this.elixirElement);
    }

    collect() {
        const value = this.elixirValue;
        this.hasElixir = false;
        this.isTargeted = false;
        this.pendingProductionSync = false;
        this.elixirValue = 0;
        this.productionTimer = this.productionTime;
        if (this.elixirElement) {
            this.elixirElement.remove();
            this.elixirElement = null;
        }
        this.updateProductionInDB();
        return value;
    }
}

export class VillagerHouse extends Building {
    constructor(x, y) {
        super(x, y, 'VILLAGER_HOUSE');
    }
}

export class DefenseTower extends Building {
    constructor(x, y) {
        super(x, y, 'DEFENSE_TOWER');
        this.range = BUILDING_STATS.DEFENSE_TOWER.range;
        this.damage = BUILDING_STATS.DEFENSE_TOWER.damage;
        this.attackSpeed = BUILDING_STATS.DEFENSE_TOWER.attackSpeed;
        this.cooldown = 0;
    }

    update(deltaTime) {
        this.cooldown -= deltaTime;
        if (this.cooldown <= 0) {
            const target = this.findTarget();
            if (target) {
                this.attack(target);
                this.cooldown = this.attackSpeed;
            }
        }
    }

    findTarget() {
        let closestEnemy = null;
        let minDistance = this.range * (TILE_WIDTH / 2);

        for (const enemy of gameState.enemies) {
            const d = distance(this.element.offsetLeft, this.element.offsetTop, enemy.pixelX, enemy.pixelY);
            if (d < minDistance) {
                minDistance = d;
                closestEnemy = enemy;
            }
        }
        return closestEnemy;
    }

    attack(target) {
        createProjectile(this, target);
        target.takeDamage(this.damage);
    }
}

export class Enemy extends GameObject {
    constructor(x, y) {
        super(0, 0, ENEMY_STATS.hp, ENEMY_STATS.hp);
        this.pixelX = x;
        this.pixelY = y;
        this.damage = ENEMY_STATS.damage;
        this.speed = ENEMY_STATS.speed * CELL_SIZE;
        this.targetBuilding = null;
    }

    update(deltaTime) {
        if (!gameState.townHall) return;

        if (!this.targetBuilding || this.targetBuilding.hp <= 0) {
            this.findTargetBuilding();
        }
        
        if (this.targetBuilding) {
            const targetScreenPos = isoToScreen(this.targetBuilding.x, this.targetBuilding.y);
            const targetCenterX = targetScreenPos.x;
            const targetCenterY = targetScreenPos.y - CELL_SIZE / 2;

            const dist = distance(this.pixelX, this.pixelY, targetCenterX, targetCenterY);

            if (dist < CELL_SIZE * 0.6) {
                this.targetBuilding.takeDamage(this.damage * (deltaTime / 1000));
            } else {
                this.move(targetCenterX, targetCenterY, deltaTime);
            }
        } else {
            const thScreenPos = isoToScreen(gameState.townHall.x, gameState.townHall.y);
            const targetCenterX = thScreenPos.x;
            const targetCenterY = thScreenPos.y - CELL_SIZE / 2;
            this.move(targetCenterX, targetCenterY, deltaTime);
        }
        
        this.element.style.transform = `translate(${this.pixelX}px, ${this.pixelY}px)`;
    }
    
    findTargetBuilding() {
        let closest = null;
        let minDistance = Infinity;
        for (const building of gameState.buildings) {
            const bScreenPos = isoToScreen(building.x, building.y);
            const bCenterX = bScreenPos.x;
            const bCenterY = bScreenPos.y - CELL_SIZE / 2;
            const d = distance(this.pixelX, this.pixelY, bCenterX, bCenterY);
            if (d < minDistance) {
                minDistance = d;
                closest = building;
            }
        }
        this.targetBuilding = closest;
    }

    move(targetX, targetY, deltaTime) {
        const dx = targetX - this.pixelX;
        const dy = targetY - this.pixelY;
        const angle = Math.atan2(dy, dx);
        const distanceToMove = this.speed * (deltaTime / 1000);

        this.pixelX += Math.cos(angle) * distanceToMove;
        this.pixelY += Math.sin(angle) * distanceToMove;
    }
}

export class Villager {
    constructor(x, y, id = null, role = 'GOLD_COLLECTOR') {
        this.x = x;
        this.y = y;
        this.id = id || crypto.randomUUID(); // Use provided ID or generate a new one
        this.role = role;
        this.pixelX = 0;
        this.pixelY = 0;
        this.lastX = -1;
        this.lastY = -1;
        this.targetX = x;
        this.targetY = y;
        this.finalDestX = null;
        this.finalDestY = null;
        this.state = 'IN_HOUSE'; // States: IN_HOUSE, IDLE, MOVING, MOVING_TO_WORK, WORKING, RETURNING_HOME, FACING_HOME, VISITOR_MOVING_TO_TARGET, VISITOR_AT_TARGET, VISITOR_RETURNING_TOWNHALL
        this.timer = 0; // Time to wait in IDLE state (in ms). Set to 0 to start walking immediately.
        this.speed = 50; // pixels per second
        this.element = null;
        this.targetObject = null; // To store an object of interest, like a gold mine
        this.path = [];
        this.homeRetryCount = 0;
        this.hasCollectedGold = false;
        this.dbSyncAccumulator = 0;
        this.dbSyncInFlight = false;
        this.dbSyncQueued = false;
        this.lastVisitedBuildingId = null;

        const screenPos = isoToScreen(x, y);
        this.pixelX = screenPos.x;
        this.pixelY = screenPos.y;
    }


    update(deltaTime) {
        if (this.state === 'IN_HOUSE') {
            if (this.element) {
                this.element.style.display = 'none';
                this.element.classList.remove('walking');
            }

            if (this.role === 'GOLD_COLLECTOR') {
                if (this.hasUntargetedCoinMine()) {
                    if (this.leaveVillagerHouse()) {
                        this.path = [];
                        this.moveToNearestGoldMine();
                    }
                }
            } else {
                this.leaveVillagerHouse();
            }
            return;
        }

        if (this.state === 'FACING_HOME') {
            this.timer -= deltaTime;
            if (this.timer <= 0) {
                this.enterVillagerHouse();
            }
            return;
        }

        if (this.role === 'GOLD_COLLECTOR') {
            if (this.hasUntargetedCoinMine() && !this.isAssignedToGoldMine()) {
                this.path = [];
                this.moveToNearestGoldMine();
            }
        }

        // State: IDLE (wait for a bit, then decide to move or watch)
        if (this.state === 'IDLE') {
            this.timer -= deltaTime;
            if (this.timer <= 0) {
                if (this.role === 'WANDERER') {
                    // Wanderer algorithm:
                    // 1) Try to visit a random building.
                    // 2) Stand and face it for 3s.
                    // 3) Walk away to another tile.
                    if (!this.moveToRandomBuilding()) {
                        this.moveToRandomSpot();
                    }
                } else {
                    if (this.hasCollectedGold || !this.moveToNearestGoldMine()) {
                        this.returnToVillagerHouse();
                    }
                }
            }
        }

        if (this.state === 'VISITOR_AT_TARGET') {
            this.timer -= deltaTime;
            if (this.timer <= 0) {
                if (!this.moveToTownHallForBreak()) {
                    this.state = 'IDLE';
                    this.timer = 300;
                    if (this.element) this.element.classList.remove('walking');
                    this.updateInDB();
                }
            }
        }

        if (this.state === 'VISITOR_IN_TOWNHALL') {
            this.timer -= deltaTime;
            if (this.timer <= 0) {
                this.exitTownHallToIdle();
            }
            return;
        }

        // State: WORKING
        if (this.state === 'WORKING') {
            this.timer -= deltaTime;
            if (this.timer <= 0) {
                if (this.targetObject && this.targetObject.collect) {
                    const gold = this.targetObject.collect();
                    if (gameState.resources) gameState.resources.gold += gold;
                    this.hasCollectedGold = true;
                }
                this.targetObject = null;
                this.returnToVillagerHouse();
            }
        }

        // State: MOVING (move towards target tile)
        if (
            this.state === 'MOVING' ||
            this.state === 'MOVING_TO_WORK' ||
            this.state === 'RETURNING_HOME' ||
            this.state === 'VISITOR_MOVING_TO_TARGET' ||
            this.state === 'VISITOR_RETURNING_TOWNHALL'
        ) {
            this.move(deltaTime);
        } else {
            this.dbSyncAccumulator = 0;
        }

        if (this.element) {
            this.element.style.left = `${this.pixelX - VILLAGER_HALF_WIDTH}px`;
            this.element.style.top = `${this.pixelY - VILLAGER_FOOT_OFFSET_Y}px`;
            this.element.style.zIndex = Math.floor(this.y + this.x + 100);
            
            // Facing logic
            let faceX = this.targetX;
            let faceY = this.targetY;

            // If watching an object, face it instead of the movement target
            if ((this.state === 'WORKING' || this.state === 'VISITOR_AT_TARGET') && this.targetObject) {
                faceX = this.targetObject.x;
                faceY = this.targetObject.y;
            }
            const dx = faceX - this.x;
            const dy = faceY - this.y;

            // Determine front or back sprite based on general screen direction
            if (dx > 0 || dy > 0) { // Moving "down-screen"
                this.element.classList.add('front');
            } else if (dx < 0 || dy < 0) { // Moving "up-screen"
                this.element.classList.remove('front');
            }

            // Determine horizontal flip based on specific isometric direction
            if (dx < 0 || dy > 0) { // Moving up-left or down-left
                this.element.style.transform = 'scaleX(-1)';
            } else if (dx > 0 || dy < 0) { // Moving up-right or down-right
                this.element.style.transform = 'scaleX(1)';
            }
        }
    }

    setTarget(x, y) {
        this.targetX = x;
        this.targetY = y;
        this.state = 'MOVING';
        if (this.element) this.element.classList.add('walking');
    }

    async updateInDB() {
        // To avoid spamming the database, you might want to debounce or throttle this.
        // For now, we'll update directly each time a decision is made.
        if (gameState.isVillagerSyncLeader === false) return;
        const userId = gameState.currentUserId;
        if (!userId) return;
        if (this.dbSyncInFlight) {
            this.dbSyncQueued = true;
            return;
        }
        this.dbSyncInFlight = true;

        try {
            let error = null;
            for (let attempt = 0; attempt < 5; attempt++) {
                const payload = buildVillagerUpdatePayload(this);
                if (Object.keys(payload).length === 0) {
                    break;
                }
                const result = await patchVillagerRow(this.id, userId, payload);
                error = result.error;
                if (!error) break;
                if (applyVillagerSchemaFallback(error)) continue;
                if (applyVillagerValidationFallback(error)) continue;
                if (!villagerUpdateMinimalMode) {
                    villagerUpdateMinimalMode = true;
                    continue;
                }
                if (villagerUpdateSchema.x || villagerUpdateSchema.y) {
                    villagerUpdateSchema.target_x = false;
                    villagerUpdateSchema.target_y = false;
                    villagerUpdateSchema.final_dest_x = false;
                    villagerUpdateSchema.final_dest_y = false;
                    villagerUpdateSchema.state = false;
                    villagerUpdateSchema.role = false;
                    continue;
                }
                villagerUpdateDisabled = true;
                break;
            }

            if (error) {
                console.error('Error updating villager in DB:', {
                    code: error.code,
                    message: error.message,
                    details: error.details,
                    hint: error.hint
                });
            }
        } finally {
            this.dbSyncInFlight = false;
            if (this.dbSyncQueued) {
                this.dbSyncQueued = false;
                this.updateInDB();
            }
        }
    }

    hasUntargetedCoinMine() {
        for (const building of gameState.buildings) {
            if (building instanceof GoldMine && building.hasCoin && !building.isTargeted) {
                return true;
            }
        }
        return false;
    }

    isAssignedToGoldMine() {
        return this.targetObject instanceof GoldMine &&
            (this.state === 'MOVING_TO_WORK' || this.state === 'WORKING');
    }

    getVillagerHouses() {
        return gameState.buildings
            .filter(b => b.type === 'VILLAGER_HOUSE')
            .sort((a, b) => {
                if (a.x !== b.x) return a.x - b.x;
                return a.y - b.y;
            });
    }

    getVillagerHouse() {
        const houses = this.getVillagerHouses();
        if (houses.length === 0) return null;
        if (houses.length === 1) return houses[0];

        // Split halls by role:
        // - Gold collectors use the first hall.
        // - Wanderers use the other hall.
        if (this.role === 'WANDERER') {
            return houses[1];
        }
        return houses[0];
    }
    getVillagerHouseEntranceSpots(house) {
        // The "front" of a 1x1 building is at its `y+1` coordinate in the grid,
        // which appears as the bottom-center corner in the isometric view.
        // We force a single entrance spot so villagers queue up here.
        return [
            { x: house.x, y: house.y + 1 }
        ];
    }

    enterVillagerHouse(persist = true) {
        const house = this.getVillagerHouse();
        if (house) {
            this.x = house.x;
            this.y = house.y;
            this.targetX = house.x;
            this.targetY = house.y;
            const screenPos = isoToScreen(house.x, house.y);
            this.pixelX = screenPos.x;
            this.pixelY = screenPos.y;
        }
        this.state = 'IN_HOUSE';
        this.path = [];
        this.targetObject = null;
        this.finalDestX = null;
        this.finalDestY = null;
        this.timer = 0;
        this.hasCollectedGold = false;
        if (this.element) {
            this.element.style.display = 'none';
            this.element.classList.remove('walking');
        }
        if (persist) this.updateInDB();
    }

    leaveVillagerHouse() {
        const house = this.getVillagerHouse();
        if (!house) return false;

        // Allow leaving even when the entrance is blocked by a building.
        const spots = this.getVillagerHouseEntranceSpots(house).filter(spot => {
            if (spot.x < 1 || spot.x >= GRID_SIZE - 1 || spot.y < 1 || spot.y >= GRID_SIZE - 1) return false;
            return true;
        });
        if (spots.length === 0) return false;

        let spawnSpot = spots[0];
        // For collectors, prefer a nearby outside tile so they don't get stuck at blocked entrances.
        if (this.role === 'GOLD_COLLECTOR') {
            const candidates = [
                { x: spots[0].x, y: spots[0].y + 1 },
                { x: spots[0].x - 1, y: spots[0].y + 1 },
                { x: spots[0].x + 1, y: spots[0].y + 1 },
                { x: spots[0].x, y: spots[0].y + 2 },
                { x: spots[0].x - 1, y: spots[0].y },
                { x: spots[0].x + 1, y: spots[0].y }
            ];
            for (const c of candidates) {
                if (c.x < 1 || c.x >= GRID_SIZE - 1 || c.y < 1 || c.y >= GRID_SIZE - 1) continue;
                // Collectors can pass through buildings; only avoid hard obstacles.
                const cell = gameState.grid?.[c.y]?.[c.x] || null;
                if (cell?.type === 'OBSTACLE') continue;
                spawnSpot = c;
                break;
            }
        }

        this.x = spawnSpot.x;
        this.y = spawnSpot.y;
        this.targetX = spawnSpot.x;
        this.targetY = spawnSpot.y;
        this.path = [];
        const screenPos = isoToScreen(spawnSpot.x, spawnSpot.y);
        this.pixelX = screenPos.x;
        this.pixelY = screenPos.y;
        this.state = 'IDLE';
        // Wait a bit after leaving before deciding to go back in.
        this.timer = 1500;
        this.homeRetryCount = 0;
        if (this.element) {
            this.element.style.display = '';
            this.element.classList.remove('walking');
        }
        this.updateInDB();
        return true;
    }

    returnToVillagerHouse() {
        const house = this.getVillagerHouse();
        if (!house) {
            this.state = 'IDLE';
            this.timer = 1500;
            return false;
        }

        const spots = this.getVillagerHouseEntranceSpots(house)
            // Do not filter valid tiles, so villagers can path to an occupied entrance spot.
            // findPath will fail if the spot is truly unreachable (e.g., walled off).
            .sort((a, b) => {
                const da = Math.hypot(a.x - this.x, a.y - this.y);
                const db = Math.hypot(b.x - this.x, b.y - this.y);
                return da - db;
            });

        for (const spot of spots) {
            const path = this.findPath(spot.x, spot.y);
            if (!path) continue;

            this.path = path;
            this.targetObject = null;
            this.finalDestX = spot.x;
            this.finalDestY = spot.y;
            if (this.path.length > 0) {
                const next = this.path.shift();
                this.setTarget(next.x, next.y);
            } else {
                this.setTarget(this.x, this.y);
            }
            this.state = 'RETURNING_HOME';
            this.homeRetryCount = 0;
            this.updateInDB();
            if (this.element) this.element.classList.add('walking');
            return true;
        }

        // If left-side spots are temporarily blocked, retry a few times.
        // After several retries, force entry so villagers don't get stuck outside.
        this.homeRetryCount += 1;
        if (this.homeRetryCount >= 4) {
            this.enterVillagerHouse();
            this.homeRetryCount = 0;
            return true;
        }

        this.state = 'IDLE';
        this.timer = 700;
        if (this.element) this.element.classList.remove('walking');
        this.updateInDB();
        return false;
    }

    faceTowardVillagerHouse() {
        const house = this.getVillagerHouse();
        if (!house || !this.element) return;

        // Use back-facing sprite before entering the villager hall.
        this.element.classList.remove('front');
        // Keep horizontal orientation toward hall entrance side.
        this.element.style.transform = 'scaleX(1)';
    }

    getBuildingVisitSpots(building) {
        const spots = [];
        const is2x2 = building.type === 'TOWN_HALL' || building.type === 'CAMPFIRE';
        const footprint = is2x2
            ? [
                { x: building.x, y: building.y },
                { x: building.x + 1, y: building.y },
                { x: building.x, y: building.y + 1 },
                { x: building.x + 1, y: building.y + 1 }
            ]
            : [{ x: building.x, y: building.y }];

        const directions = [
            { dx: 0, dy: -1 }, { dx: 0, dy: 1 },
            { dx: -1, dy: 0 }, { dx: 1, dy: 0 }
        ];

        const seen = new Set();
        for (const tile of footprint) {
            for (const dir of directions) {
                const nx = tile.x + dir.dx;
                const ny = tile.y + dir.dy;
                const key = `${nx},${ny}`;
                if (seen.has(key)) continue;
                seen.add(key);
                spots.push({ x: nx, y: ny });
            }
        }
        return spots;
    }

    moveToRandomSpot() {
        // Try to find a valid random spot on the grid
        for (let i = 0; i < 5; i++) {
            const rx = Math.floor(Math.random() * (GRID_SIZE - 2)) + 1;
            // Exclude the last row (GRID_SIZE - 3 ensures we don't pick the last walkable row)
            const ry = Math.floor(Math.random() * (GRID_SIZE - 3)) + 1;

            if (this.isValidTile(rx, ry)) {
                const path = this.findPath(rx, ry);
                if (path) {
                    this.path = path;
                    this.targetObject = null;
                    this.finalDestX = rx;
                    this.finalDestY = ry;
                    if (this.path.length > 0) {
                        const next = this.path.shift();
                        this.setTarget(next.x, next.y);
                    } else {
                        this.setTarget(this.x, this.y);
                    }
                    this.state = 'MOVING';
                    this.updateInDB();
                    if (this.element) this.element.classList.add('walking');
                    return true;
                }
            }
        }
        this.timer = this.role === 'WANDERER' ? 200 : 1000; // Retry faster if wanderer
        return false;
    }

    moveToRandomBuilding() {
        if (!gameState.buildings || gameState.buildings.length === 0) return false;

        const buildings = gameState.buildings
            .filter(b => b.type !== 'VILLAGER_HOUSE')
            .sort(() => Math.random() - 0.5);
        if (buildings.length === 0) return false;

        // Avoid repeatedly visiting the same building if alternatives exist.
        const preferred = buildings.filter(b => b.id !== this.lastVisitedBuildingId);
        const orderedBuildings = preferred.length > 0 ? [...preferred, ...buildings.filter(b => b.id === this.lastVisitedBuildingId)] : buildings;
        for (const building of orderedBuildings) {
            const candidateSpots = this.getBuildingVisitSpots(building)
                .filter(spot => this.isValidTile(spot.x, spot.y))
                .sort((a, b) => {
                    const da = Math.hypot(a.x - this.x, a.y - this.y);
                    const db = Math.hypot(b.x - this.x, b.y - this.y);
                    return da - db;
                });

            for (const spot of candidateSpots) {
                const path = this.findPath(spot.x, spot.y);
                if (!path) continue;

                this.path = path;
                this.targetObject = building;
                this.lastVisitedBuildingId = building.id;
                this.finalDestX = spot.x;
                this.finalDestY = spot.y;
                if (this.path.length > 0) {
                    const next = this.path.shift();
                    this.setTarget(next.x, next.y);
                } else {
                    this.setTarget(this.x, this.y);
                }
                this.state = 'VISITOR_MOVING_TO_TARGET';
                this.updateInDB();
                if (this.element) this.element.classList.add('walking');
                return true;
            }
        }

        return false;
    }

    moveToTownHallForBreak() {
        const townHall = gameState.townHall;
        if (!townHall) return false;

        const spots = this.getBuildingVisitSpots(townHall)
            .filter(spot => this.isValidTile(spot.x, spot.y))
            .sort((a, b) => {
                const da = Math.hypot(a.x - this.x, a.y - this.y);
                const db = Math.hypot(b.x - this.x, b.y - this.y);
                return da - db;
            });

        for (const spot of spots) {
            const path = this.findPath(spot.x, spot.y);
            if (!path) continue;

            this.path = path;
            this.targetObject = townHall;
            this.finalDestX = spot.x;
            this.finalDestY = spot.y;
            if (this.path.length > 0) {
                const next = this.path.shift();
                this.setTarget(next.x, next.y);
            } else {
                this.setTarget(this.x, this.y);
            }
            this.state = 'VISITOR_RETURNING_TOWNHALL';
            this.updateInDB();
            if (this.element) this.element.classList.add('walking');
            return true;
        }

        return false;
    }

    enterTownHallForBreak() {
        const townHall = gameState.townHall;
        if (!townHall) return false;

        this.state = 'VISITOR_IN_TOWNHALL';
        this.timer = 3000;
        this.path = [];
        this.finalDestX = null;
        this.finalDestY = null;

        if (this.element) {
            this.element.style.display = 'none';
            this.element.classList.remove('walking');
        }
        this.updateInDB();
        return true;
    }

    exitTownHallToIdle() {
        const townHall = gameState.townHall;
        if (townHall) {
            const spots = this.getBuildingVisitSpots(townHall)
                .filter(spot => this.isValidTile(spot.x, spot.y))
                .sort((a, b) => {
                    const da = Math.hypot(a.x - this.x, a.y - this.y);
                    const db = Math.hypot(b.x - this.x, b.y - this.y);
                    return da - db;
                });

            if (spots.length > 0) {
                const spot = spots[0];
                this.x = spot.x;
                this.y = spot.y;
                this.targetX = spot.x;
                this.targetY = spot.y;
                const screenPos = isoToScreen(spot.x, spot.y);
                this.pixelX = screenPos.x;
                this.pixelY = screenPos.y;
            }
        }

        this.targetObject = null;
        this.state = 'IDLE';
        this.timer = 350 + Math.floor(Math.random() * 450);
        if (this.element) {
            this.element.style.display = '';
            this.element.classList.remove('walking');
        }
        this.updateInDB();
    }

    moveAwayFromVisitedBuilding() {
        const building = this.targetObject;
        if (!building) return this.moveToRandomSpot();

        const farCandidates = [];
        for (let i = 0; i < 20; i++) {
            const rx = Math.floor(Math.random() * (GRID_SIZE - 2)) + 1;
            const ry = Math.floor(Math.random() * (GRID_SIZE - 2)) + 1;
            if (!this.isValidTile(rx, ry)) continue;
            const distFromBuilding = Math.hypot(rx - building.x, ry - building.y);
            if (distFromBuilding < 3) continue;
            farCandidates.push({ x: rx, y: ry, score: distFromBuilding });
        }

        farCandidates.sort((a, b) => b.score - a.score);
        for (const c of farCandidates) {
            const path = this.findPath(c.x, c.y);
            if (!path) continue;
            this.path = path;
            this.finalDestX = c.x;
            this.finalDestY = c.y;
            if (this.path.length > 0) {
                const next = this.path.shift();
                this.setTarget(next.x, next.y);
            } else {
                this.setTarget(this.x, this.y);
            }
            this.state = 'VISITOR_RETURNING_TOWNHALL';
            this.updateInDB();
            if (this.element) this.element.classList.add('walking');
            return true;
        }

        return this.moveToRandomSpot();
    }

    moveToNearestGoldMine() {
        let nearestMine = null;
        let minDistance = Infinity;

        for (const building of gameState.buildings) {
            if (building instanceof GoldMine && building.hasCoin && !building.isTargeted) {
                const d = Math.sqrt(Math.pow(building.x - this.x, 2) + Math.pow(building.y - this.y, 2));
                if (d < minDistance) {
                    minDistance = d;
                    nearestMine = building;
                }
            }
        }


        if (nearestMine) {
            // Find a valid adjacent tile to stand on
            const neighbors = [
                { dx: 0, dy: -1 }, { dx: 0, dy: 1 },
                { dx: -1, dy: 0 }, { dx: 1, dy: 0 }
            ];
            let bestSpot = null;
            let minSpotDist = Infinity;

            for (const n of neighbors) {
                const nx = nearestMine.x + n.dx;
                const ny = nearestMine.y + n.dy;
                if (this.isValidTile(nx, ny)) {
                    const d = Math.sqrt(Math.pow(nx - this.x, 2) + Math.pow(ny - this.y, 2));
                    if (d < minSpotDist) {
                        minSpotDist = d;
                        bestSpot = { x: nx, y: ny };
                    }
                }
            }

            if (bestSpot) {
                const path = this.findPath(bestSpot.x, bestSpot.y);
                if (path) {
                    this.path = path;
                    this.targetObject = nearestMine;
                    this.finalDestX = bestSpot.x;
                    this.finalDestY = bestSpot.y;
                    if (this.path.length > 0) {
                        const next = this.path.shift();
                        this.setTarget(next.x, next.y);
                    } else {
                        this.setTarget(this.x, this.y);
                    }
                    this.state = 'MOVING_TO_WORK';
                    nearestMine.isTargeted = true;
                    this.updateInDB();
                    if (this.element) this.element.classList.add('walking');
                    return true;
                }
            }
        }
        return false;
    }

    findPath(destX, destY) {
        const startNode = { x: this.x, y: this.y, parent: null };
        const queue = [startNode];
        const visited = new Set();
        visited.add(`${this.x},${this.y}`);
        
        let iterations = 0;
        while (queue.length > 0 && iterations < 1000) {
            iterations++;
            const current = queue.shift();

            if (current.x === destX && current.y === destY) {
                const path = [];
                let temp = current;
                while (temp.parent) {
                    path.unshift({ x: temp.x, y: temp.y });
                    temp = temp.parent;
                }
                return path;
            }

            const neighbors = [
                { dx: 0, dy: -1 }, { dx: 0, dy: 1 },
                { dx: -1, dy: 0 }, { dx: 1, dy: 0 }
            ];

            for (const n of neighbors) {
                const nx = current.x + n.dx;
                const ny = current.y + n.dy;
                const key = `${nx},${ny}`;

                if (!visited.has(key)) {
                    const isDestination = (nx === destX && ny === destY);
                    // Allow pathfinding to the destination even if it's occupied by another villager.
                    if (this.isValidTile(nx, ny) || isDestination) {
                        visited.add(key);
                        queue.push({ x: nx, y: ny, parent: current });
                    }
                }
            }
        }
        return null;
    }

    pickRandomNeighbor() {
        const moves = [{dx: 0, dy: -1}, {dx: 0, dy: 1}, {dx: -1, dy: 0}, {dx: 1, dy: 0}];
        moves.sort(() => Math.random() - 0.5);

        let preferredMove = null;
        let fallbackMove = null;

        for (const move of moves) {
            const nx = this.x + move.dx;
            const ny = this.y + move.dy;
            if (this.isValidTile(nx, ny)) {
                // Prefer a move that doesn't go back to the last tile.
                if (nx !== this.lastX || ny !== this.lastY) {
                    preferredMove = { x: nx, y: ny };
                    break; // Found a good move, take it immediately.
                }
                // Otherwise, store the backward move as a fallback.
                fallbackMove = { x: nx, y: ny };
            }
        }

        const targetMove = preferredMove || fallbackMove;
        if (targetMove) {
            this.setTarget(targetMove.x, targetMove.y);
            this.updateInDB();
        } else {
            // If completely trapped, go IDLE and try again after a short wait.
            this.state = 'IDLE'; 
            this.timer = 500; // Wait a short time before retrying
            if (this.element) this.element.classList.remove('walking');
        }
    }

    isValidTile(x, y) {
        // Villagers can walk across the grid, but not on the outer border
        // (first/last row and first/last column), and not on occupied tiles.
        if (x < 1 || x >= GRID_SIZE - 1 || y < 1 || y >= GRID_SIZE - 1) {
            return false;
        }

        if (this.role === 'GOLD_COLLECTOR') {
            // Gold collectors can pass through any in-bounds tile, including buildings.
            return true;
        }

        const cellContent = gameState.grid[y][x];
        if (cellContent) return false;

        // Keep a small safety ring around campfire so villagers walk around
        // the campfire image area instead of clipping through it visually.
        for (const building of gameState.buildings) {
            if (building.type !== 'CAMPFIRE') continue;
            const minX = building.x - 1;
            const maxX = building.x + 2;
            const minY = building.y - 1;
            const maxY = building.y + 2;
            if (x >= minX && x <= maxX && y >= minY && y <= maxY) {
                return false;
            }
        }

        // Check if another villager is on this tile.
        for (const otherVillager of gameState.villagers) {
            if (otherVillager !== this && otherVillager.x === x && otherVillager.y === y) {
                return false;
            }
        }
        return true;
    }

    move(deltaTime) {
        const targetScreen = isoToScreen(this.targetX, this.targetY);
        const dx = targetScreen.x - this.pixelX;

        const dy = targetScreen.y - this.pixelY;
        const dist = Math.sqrt(dx*dx + dy*dy);
        const step = (this.speed * deltaTime) / 1000;

        if (dist <= step) {
            this.pixelX = targetScreen.x;
            this.pixelY = targetScreen.y;
            this.lastX = this.x;
           this.lastY = this.y;
            this.x = this.targetX;
            this.y = this.targetY;
            
            if (this.path && this.path.length > 0) {
                const next = this.path.shift();
                this.setTarget(next.x, next.y);
                if (this.state === 'VISITOR_MOVING_TO_TARGET' || this.state === 'VISITOR_RETURNING_TOWNHALL') {
                    // Keep visitor pathing states unchanged while traversing each step.
                } else if (this.targetObject) {
                    this.state = 'MOVING_TO_WORK';
                }
                this.updateInDB();
            } else if (this.state === 'VISITOR_MOVING_TO_TARGET') {
                this.finalDestX = null;
                this.finalDestY = null;
                this.state = 'VISITOR_AT_TARGET';
                this.timer = 3000;
                if (this.element) this.element.classList.remove('walking');
                this.updateInDB();
            } else if (this.state === 'VISITOR_RETURNING_TOWNHALL') {
                this.enterTownHallForBreak();
            } else if (this.state === 'MOVING_TO_WORK') {
                this.finalDestX = null;
                this.finalDestY = null;
                this.state = 'WORKING';
                this.timer = 3000;
                if (this.element) this.element.classList.remove('walking');
            } else if (this.state === 'RETURNING_HOME') {
                this.finalDestX = null;
                this.finalDestY = null;
                this.state = 'FACING_HOME';
                this.timer = 450;
                this.homeRetryCount = 0;
                this.faceTowardVillagerHouse();
                if (this.element) this.element.classList.remove('walking');
                this.updateInDB();
            } else {
                this.finalDestX = null;
                this.finalDestY = null;
                if (this.role === 'WANDERER') {
                    // After random walk, wanderer goes to town hall for a short break.
                    if (!this.moveToTownHallForBreak()) {
                        this.state = 'IDLE';
                        this.timer = 200;
                        if (this.element) this.element.classList.remove('walking');
                        this.updateInDB();
                    }
                } else {
                    this.state = 'IDLE';
                    this.timer = 1000;
                    if (this.element) this.element.classList.remove('walking');
                    this.updateInDB();
                }
            }
            
        } else {
            this.pixelX += (dx / dist) * step;
            this.pixelY += (dy / dist) * step;
        }
    }
}

Villager.prototype.moveToTownHall = function() {
    if (!gameState.townHall) return;

    this.targetX = gameState.townHall.x;
    this.targetY = gameState.townHall.y;
    this.state = 'MOVING_TO_TOWNHALL';
    this.updateInDB();
    if (this.element) this.element.classList.add('walking');
};

Villager.prototype.enterTownHall = function() {
    if (!gameState.townHall) return;
    // Town Hall is 2x2. The front is roughly at x+2, y+2 (bottom corner of the diamond)
    const townHallScreenPos = isoToScreen(gameState.townHall.x + 2, gameState.townHall.y + 2);

    console.log("Entering town hall!");
    // Position the villager at the front of the town hall.
    this.pixelX = townHallScreenPos.x;
    this.pixelY = townHallScreenPos.y;

    this.state = 'IDLE';
    this.updateInDB();
    this.timer = 3000; // Stay for 3 seconds
    if (this.element) this.element.classList.remove('walking');
};

export class Warrior extends GameObject {
    constructor(x, y) {
        const stats = TROOP_STATS.WARRIOR;
        super(x, y, stats.hp, stats.hp);
        this.speed = stats.speed;
        this.pixelX = 0;
        this.pixelY = 0;
        this.targetX = x;
        this.targetY = y;
        this.state = 'IDLE';
        this.wanderTimer = 0; // countdown before choosing next wander target
        
        // display smoothing targets (separate from logical pixel positions)
        // (no intra-tile idle offsets — movement is grid-to-grid only)
        // display smoothing targets (separate from logical pixel positions)
        this.displayX = 0;
        this.displayY = 0;
        this.displayTargetX = 0;
        this.displayTargetY = 0;
        this.prevDisplayX = 0;
        this.lastDX = 0;
        
        const screenPos = isoToScreen(x, y);
        this.pixelX = screenPos.x;
        this.pixelY = screenPos.y;
        this.displayX = screenPos.x;
        this.displayY = screenPos.y;
        this.displayTargetX = screenPos.x;
        this.displayTargetY = screenPos.y;
        this.prevDisplayX = screenPos.x;
        // curved display movement state (used to route visually around campfire)
        this.isCurvedMove = false;
        this.curveStart = null;
        this.curveControl = null;
        this.curveEnd = null;
        this.curveT = 0;
        this.moveTotalDist = 0;
    }

    isCampTileTakenByOtherWarrior(x, y) {
        for (const other of (gameState.warriors || [])) {
            if (!other || other === this) continue;
            if (other.x === x && other.y === y) return true;
            if (other.state === 'MOVING' && other.targetX === x && other.targetY === y) return true;
        }
        return false;
    }

    getCampTileCrowdScore(x, y) {
        let score = 0;
        for (const other of (gameState.warriors || [])) {
            if (!other || other === this) continue;
            if (other.x === x && other.y === y) score += 2;
            if (other.state === 'MOVING' && other.targetX === x && other.targetY === y) score += 1;
        }
        return score;
    }

    getStableTroopOffset() {
        const idText = String(this.id || '');
        let hash = 0;
        for (let i = 0; i < idText.length; i++) {
            hash = ((hash << 5) - hash) + idText.charCodeAt(i);
            hash |= 0;
        }
        const offsets = [
            { x: 0, y: 0 },
            { x: -8, y: 0 },
            { x: 8, y: 0 },
            { x: 0, y: -6 },
            { x: 0, y: 6 },
            { x: -8, y: -6 },
            { x: 8, y: 6 },
            { x: -8, y: 6 },
            { x: 8, y: -6 }
        ];
        return offsets[Math.abs(hash) % offsets.length];
    }

    getCampCoreTiles(camp) {
        return [
            [camp.x, camp.y],
            [camp.x + 1, camp.y],
            [camp.x, camp.y + 1],
            [camp.x + 1, camp.y + 1]
        ];
    }

    pickCampDestination(camp) {
        const coreTiles = this.getCampCoreTiles(camp);
        const candidates = coreTiles.filter(([tx, ty]) => {
            if (tx === this.x && ty === this.y) return false;
            // No diagonal walk: only move one grid side-to-side/up-down.
            return Math.abs(tx - this.x) + Math.abs(ty - this.y) === 1;
        });

        // Keep walking with 1-tile moves: prefer free adjacent tiles, but do not stop if all are occupied.
        const free = candidates.filter(([tx, ty]) => !this.isCampTileTakenByOtherWarrior(tx, ty));
        const pool = free.length > 0 ? free : candidates;

        // Prefer the least crowded adjacent tile so troops spread naturally.
        let bestScore = Infinity;
        let best = [];
        for (const [tx, ty] of pool) {
            const score = this.getCampTileCrowdScore(tx, ty);
            if (score < bestScore) {
                bestScore = score;
                best = [[tx, ty]];
            } else if (score === bestScore) {
                best.push([tx, ty]);
            }
        }
        const [x, y] = best[Math.floor(Math.random() * best.length)];
        return { x, y };
    }

    update(deltaTime) {
        // movement step updates logical pixel positions
        if (this.state === 'MOVING') {
            this.move(deltaTime);
            // when moving, target display position is the logical pixel position
            this.displayTargetX = this.pixelX;
            this.displayTargetY = this.pixelY;
        }

        // handle idle behavior (grid-to-grid only)
        if (this.state === 'IDLE') {
            const camp = gameState.buildings.find(b => b instanceof Campfire);
            const base = isoToScreen(this.x, this.y);
            if (camp) {
                const campTiles = this.getCampCoreTiles(camp);
                const onCampTile = campTiles.some(([tx, ty]) => tx === this.x && ty === this.y);
                if (onCampTile) {
                    // only grid-to-grid wandering
                    this.wanderTimer -= deltaTime;
                    if (this.wanderTimer <= 0) {
                        const next = this.pickCampDestination(camp);
                        if (next) this.setTarget(next.x, next.y);
                        this.wanderTimer = 2000 + Math.random() * 3000;
                    }
                }
            }
            // always target the tile center when idle
            this.displayTargetX = base.x;
            this.displayTargetY = base.y;
        }

        // smooth display position to avoid jitter
        const smoothFactor = 1 - Math.exp(-deltaTime * 0.02);
        this.displayX += (this.displayTargetX - this.displayX) * smoothFactor;
        this.displayY += (this.displayTargetY - this.displayY) * smoothFactor;

        // compute facing from recent display movement
        this.lastDX = this.displayX - this.prevDisplayX;
        this.prevDisplayX = this.displayX;

        if (this.element) {
             const crowd = this.getStableTroopOffset();
             this.element.style.left = `${this.displayX - 12 + crowd.x}px`;
             this.element.style.top = `${this.displayY - 20 + crowd.y}px`;
             this.element.style.zIndex = Math.floor(this.y + this.x + 100);
             
             if (this.lastDX > 0.5) {
                 this.element.style.transform = 'scaleX(1)';
             } else if (this.lastDX < -0.5) {
                 this.element.style.transform = 'scaleX(-1)';
             }
        }
    }
    
    setTarget(x, y) {
        this.targetX = x;
        this.targetY = y;
        this.state = 'MOVING';
        this.wanderTimer = 0;
        if (this.element) this.element.classList.add('walking');
    }
    
    move(deltaTime) {
        const targetScreen = isoToScreen(this.targetX, this.targetY);
        const dx = targetScreen.x - this.pixelX;
        const dy = targetScreen.y - this.pixelY;
        const dist = Math.sqrt(dx*dx + dy*dy);
        const step = (this.speed * deltaTime) / 1000;

        if (dist <= step) {
            // snap to final logical position
            this.pixelX = targetScreen.x;
            this.pixelY = targetScreen.y;
            this.x = this.targetX;
            this.y = this.targetY;
            this.state = 'IDLE';
            if (this.element) this.element.classList.remove('walking');
            // arrived at a tile, now decide next action
            const camp = gameState.buildings.find(b => b instanceof Campfire);
            if (camp) {
                // if we reached any camp tile, start the timer before moving again
                const campTiles = this.getCampCoreTiles(camp);
                const onCampTile = campTiles.some(([tx, ty]) => tx === this.x && ty === this.y);
                if (onCampTile) {
                    this.wanderTimer = 2000 + Math.random() * 3000;
                }
            }
            // clear curved state
            this.isCurvedMove = false;
            this.curveStart = null;
            this.curveControl = null;
            this.curveEnd = null;
            this.curveT = 0;
            this.moveTotalDist = 0;
        } else {
            // advance logical position toward target (used for game logic)
            this.pixelX += (dx / dist) * step;
            this.pixelY += (dy / dist) * step;

            this.displayTargetX = this.pixelX;
            this.displayTargetY = this.pixelY;
        }
    }
}
