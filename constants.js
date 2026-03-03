export const GRID_SIZE =15;
export const CELL_SIZE =90; // Must match --cell-size in CSS
export const TILE_WIDTH = CELL_SIZE;
export const TILE_HEIGHT = CELL_SIZE / 2; // Classic 2:1 isometric ratio
export const ORIGIN_X = (GRID_SIZE * TILE_WIDTH) / 2;
export const ORIGIN_Y = (GRID_SIZE * CELL_SIZE) / 4; // Center vertically

// Villager render tuning values.
// Keep these aligned with the CSS frame dimensions/anchor.
export const VILLAGER_HALF_WIDTH = 12;
export const VILLAGER_FOOT_OFFSET_Y = 20;

export const BUILDING_STATS = {
    TOWN_HALL: { cost: { gold: 0, elixir: 0 }, hp: 1000 },
    GOLD_MINE: { cost: { gold: 100, elixir: 0 }, hp: 300, production: 5, productionTime: 20000 }, // 10 seconds in ms
    CAMPFIRE: { cost: { gold: 50, elixir: 0 }, hp: 150 },
    DEFENSE_TOWER: { cost: { gold: 150, elixir: 50 }, hp: 400, damage: 10, range: 3, attackSpeed: 1500 }, // ms
    BARRACKS: { cost: { gold: 250, elixir: 0 }, hp: 600 },
    FOOD_MARKET: { cost: { gold: 150, elixir: 0 }, hp: 500, production: 5, productionTime: 180000 },
    VILLAGER_HOUSE: { cost: { gold: 120, elixir: 0 }, hp: 350 },
};

export const TROOP_STATS = {
    BARBARIAN: { name: 'Barbarian', cost: { gold: 25, elixir: 0 }, trainingTime: 20000, hp: 200, damage: 12, speed: 60, image: 'image/archer.png', description: 'Strong melee fighter' },
    ARCHER: { name: 'Archer', cost: { gold: 40, elixir: 0 }, trainingTime: 25000, hp: 100, damage: 8, speed: 50, image: 'image/archer.png', description: 'Ranged attacker' },
    WARRIOR: { name: 'Warrior', cost: { gold: 50, elixir: 0 }, trainingTime: 30000, hp: 150, damage: 15, speed: 60, image: 'image/archer.png', description: 'Balanced fighter' },
    GIANT: { name: 'Giant', cost: { gold: 100, elixir: 0 }, trainingTime: 45000, hp: 400, damage: 25, speed: 40, image: 'image/archer.png', description: 'Tank unit' },
    HOG_RIDER: { name: 'Hog Rider', cost: { gold: 30, elixir: 30 }, trainingTime: 35000, hp: 180, damage: 18, speed: 80, image: 'image/archer.png', description: 'Fast and deadly' }
};

export const BUILDING_METADATA = {
    GOLD_MINE: { name: 'Gold Mine', image: 'image/mine.png' },
    CAMPFIRE: { name: 'Campfire', image: 'image/campfire.png' },
    BARRACKS: { name: 'Barracks', image: 'image/buildingtraining.png' },
    DEFENSE_TOWER: { name: 'Defense Tower', image: 'image/archer.png'},
    FOOD_MARKET: { name: 'Food Market', image: 'image/foodmarket.png' },
    VILLAGER_HOUSE: { name: 'Villager House', image: 'image/vila.png' },
    // Add other buildable items here
};

export const ENEMY_STATS = {
    hp: 100,
    damage: 10,
    speed: 0.5, // cells per second
};
