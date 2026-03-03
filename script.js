import { GRID_SIZE, CELL_SIZE, TILE_WIDTH, BUILDING_STATS, BUILDING_METADATA, TROOP_STATS } from './constants.js';
import { gameState } from './state.js';
import { supabase } from './supabaseClient.js';
import { isoToScreen, screenToIso } from './utils.js';
import { initLevel } from './level.js';
import { TownHall, DefenseTower, GoldMine, Villager, Campfire, Barracks, FoodMarket, VillagerHouse, Warrior } from './classes.js';
  
document.addEventListener('DOMContentLoaded', () => {

    const gameGridEl = document.getElementById('game-grid');
    const buildingModal = document.getElementById('building-modal');
    const authOverlay = document.getElementById('auth-overlay');
    const loginForm = document.getElementById('login-form');
    const loginEmailInput = document.getElementById('login-email');
    const loginPasswordInput = document.getElementById('login-password');
    const loginSubmitBtn = document.getElementById('login-submit');
    const signupSubmitBtn = document.getElementById('signup-submit');
    const loginStatusEl = document.getElementById('login-status');
    const shopBtn = document.getElementById('shop-btn');

    let barracksModal = null;
    let selectedBarracks = null;
    let suppressNextGridClick = false;
    let gameStarted = false;
    let currentUserId = null;
    let currentUserLabel = 'Player';
    let globalChatChannel = null;
    let globalChatPollTimer = null;
    let villagerPresenceChannel = null;
    let villagerMotionChannel = null;
    const villagerPresenceClientId = crypto.randomUUID();
    let villagerSyncLeaderId = null;
    let villagerBootstrapInProgress = false;
    let villagerMotionBroadcastAccumulator = 0;
    let villagerMotionFullSyncAccumulator = 0;
    let villagerLastMotionReceivedAt = 0;
    const villagerLastMotionSignature = new Map();
    const villagerLastMotionPayload = new Map();
    const VILLAGER_MOTION_BROADCAST_MS = 100;
    const VILLAGER_MOTION_FULL_SYNC_MS = 1200;
    const VILLAGER_MOTION_STALE_MS = 2600;
    const VILLAGER_RENDER_BUFFER_MS = 3500;
    const seenGlobalChatMessageIds = new Set();
    const GLOBAL_CHAT_CONNECTED_NOTICE_KEY = 'global_chat_connected_notice_shown';
    const GLOBAL_CHAT_POLL_INTERVAL_MS = 1200;

    let lastFrameTime = 0;
    gameState.isVillagerSyncLeader = false;

    async function init() {
        if (gameStarted) return;
        gameStarted = true;

        initLevel(gameGridEl);
        createPlayerProfileUI();
        createChatUI();
        setupGlobalChatRealtime();
        // set up resource capacities (could later be upgraded)
        gameState.capacities = { gold: 2000, elixir: 2000 };
        updateResourcesUI(); // show starting values
        populateBuildingModal();
        createBarracksModal();
        gameState.warriors = []; // Initialize warriors array
        
        gameGridEl.addEventListener('click', handleGridClick);
        gameGridEl.addEventListener('dblclick', handleGridDoubleClick);
        gameGridEl.addEventListener('mousemove', handleGridMouseMove);
        gameGridEl.addEventListener('mouseleave', handleGridMouseLeave);
        shopBtn?.addEventListener('click', handleShopClick);

        await setupVillagerSyncLeadership();
        await fetchBuildingsFromDB();
        await fetchVillagersFromDB();
        setupRealtime();
        setupVillagerMotionRealtime();

        // Scroll the game into view after initial setup
        if (gameGridEl) {
            gameGridEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
            // Add a small margin after scrolling to position it nicely
            gameGridEl.style.marginTop = '20px';
        }

        requestAnimationFrame(gameLoop);
    }

    function setLoginStatus(message, isError = false) {
        if (!loginStatusEl) return;
        loginStatusEl.textContent = message;
        loginStatusEl.style.color = isError ? '#ff8a80' : '#ffd54f';
    }

    function lockGame(statusMessage = '') {
        document.body.classList.add('auth-locked');
        if (authOverlay) authOverlay.style.display = 'flex';
        if (statusMessage) setLoginStatus(statusMessage);
    }

    function unlockGame() {
        document.body.classList.remove('auth-locked');
        if (authOverlay) authOverlay.style.display = 'none';
    }

    function setCurrentUserIdFromSession(session) {
        currentUserId = session?.user?.id ?? null;
        gameState.currentUserId = currentUserId;
        const email = session?.user?.email ?? '';
        currentUserLabel = email ? email.split('@')[0] : 'Player';
    }

    function requireCurrentUserId() {
        if (!currentUserId) {
            throw new Error('Missing authenticated user id.');
        }
        return currentUserId;
    }

    function setVillagerSyncLeader(nextLeaderId) {
        const wasLeader = gameState.isVillagerSyncLeader === true;
        villagerSyncLeaderId = nextLeaderId;
        const isLeader = villagerSyncLeaderId === villagerPresenceClientId;
        gameState.isVillagerSyncLeader = isLeader;
        if (!isLeader) {
            villagerLastMotionReceivedAt = performance.now();
        } else {
            villagerLastMotionSignature.clear();
            villagerLastMotionPayload.clear();
            villagerMotionBroadcastAccumulator = 0;
            villagerMotionFullSyncAccumulator = 0;
        }
        if (isLeader && !wasLeader) {
            ensureVillagersBootstrappedForLeader();
        }
    }

    function promoteFollowerWhenMotionStale(now) {
        if (gameState.isVillagerSyncLeader) return;
        if ((gameState.villagers || []).length === 0) return;
        if (villagerLastMotionReceivedAt <= 0) return;
        if (now - villagerLastMotionReceivedAt < VILLAGER_MOTION_STALE_MS) return;
        setVillagerSyncLeader(villagerPresenceClientId);
    }

    function syncVillagerLeaderFromPresence() {
        if (!villagerPresenceChannel) return;
        const presenceState = villagerPresenceChannel.presenceState() || {};
        const presenceKeys = Object.keys(presenceState).sort();
        if (presenceKeys.length === 0) {
            setVillagerSyncLeader(villagerPresenceClientId);
            return;
        }
        setVillagerSyncLeader(presenceKeys[0]);
    }

    async function setupVillagerSyncLeadership() {
        if (villagerPresenceChannel) return;
        const userId = requireCurrentUserId();
        villagerPresenceChannel = supabase.channel(`villager-presence-${userId}`, {
            config: { presence: { key: villagerPresenceClientId } }
        });

        villagerPresenceChannel
            .on('presence', { event: 'sync' }, () => syncVillagerLeaderFromPresence())
            .on('presence', { event: 'join' }, () => syncVillagerLeaderFromPresence())
            .on('presence', { event: 'leave' }, () => syncVillagerLeaderFromPresence())
            .subscribe(async (status) => {
                if (status === 'SUBSCRIBED') {
                    await villagerPresenceChannel.track({
                        user_id: userId,
                        client_id: villagerPresenceClientId,
                        online_at: new Date().toISOString()
                    });
                    syncVillagerLeaderFromPresence();
                }
            });
    }

    async function ensureVillagersBootstrappedForLeader() {
        if (!gameStarted) return;
        if (villagerBootstrapInProgress) return;
        if (!gameState.isVillagerSyncLeader) return;
        if ((gameState.villagers || []).length > 0) return;
        villagerBootstrapInProgress = true;
        try {
            await fetchVillagersFromDB();
        } finally {
            villagerBootstrapInProgress = false;
        }
    }

    function pushVillagerRenderSample(villager, sampleTime, px, py, gx, gy) {
        if (!villager) return;
        if (!Array.isArray(villager.renderSamples)) {
            villager.renderSamples = [];
        }
        villager.renderSamples.push({
            t: sampleTime,
            px,
            py,
            gx,
            gy
        });
        const cutoff = sampleTime - VILLAGER_RENDER_BUFFER_MS;
        while (villager.renderSamples.length > 2 && villager.renderSamples[0].t < cutoff) {
            villager.renderSamples.shift();
        }
    }

    function getDelayedRenderSample(villager, targetTime) {
        const samples = villager?.renderSamples;
        if (!Array.isArray(samples) || samples.length === 0) return null;
        let chosen = samples[0];
        for (let i = 1; i < samples.length; i++) {
            const s = samples[i];
            if (s.t <= targetTime) {
                chosen = s;
                continue;
            }
            break;
        }
        return chosen;
    }

    function buildVillagerMotionSnapshot(forceFull = false) {
        const payload = [];
        for (const v of (gameState.villagers || [])) {
            const sig = `${v.x}|${v.y}|${Math.round(v.pixelX * 10) / 10}|${Math.round(v.pixelY * 10) / 10}|${v.targetX}|${v.targetY}|${v.state}|${v.role}|${Number.isFinite(v.finalDestX) ? v.finalDestX : 'n'}|${Number.isFinite(v.finalDestY) ? v.finalDestY : 'n'}`;
            if (!forceFull && villagerLastMotionSignature.get(v.id) === sig) {
                continue;
            }
            villagerLastMotionSignature.set(v.id, sig);
            const full = {
                id: v.id,
                x: v.x,
                y: v.y,
                px: Math.round(v.pixelX * 100) / 100,
                py: Math.round(v.pixelY * 100) / 100,
                target_x: v.targetX,
                target_y: v.targetY,
                state: v.state,
                role: v.role,
                final_dest_x: Number.isFinite(v.finalDestX) ? v.finalDestX : null,
                final_dest_y: Number.isFinite(v.finalDestY) ? v.finalDestY : null
            };

            if (forceFull) {
                villagerLastMotionPayload.set(v.id, full);
                payload.push(full);
                continue;
            }

            const prev = villagerLastMotionPayload.get(v.id) || null;
            const delta = { id: v.id };
            for (const [key, value] of Object.entries(full)) {
                if (key === 'id') continue;
                if (!prev || prev[key] !== value) {
                    delta[key] = value;
                }
            }

            if (Object.keys(delta).length > 1) {
                villagerLastMotionPayload.set(v.id, full);
                payload.push(delta);
            }
        }
        return payload;
    }

    async function applyVillagerMotionSnapshot(snapshots) {
        if (!Array.isArray(snapshots)) return;
        const now = performance.now();
        for (const snap of snapshots) {
            if (!snap?.id) continue;
            let localVillager = gameState.villagers.find(v => v.id === snap.id);
            if (!localVillager) {
                await spawnVillager(snap);
                localVillager = gameState.villagers.find(v => v.id === snap.id);
                if (!localVillager) continue;
            }

            const hasGrid = Number.isFinite(snap.x) && Number.isFinite(snap.y);
            const hasPixel = Number.isFinite(snap.px) && Number.isFinite(snap.py);

            if (hasGrid) {
                localVillager.x = snap.x;
                localVillager.y = snap.y;
                localVillager.remoteGridX = snap.x;
                localVillager.remoteGridY = snap.y;
            }

            if (hasPixel || hasGrid) {
                const screen = hasPixel
                    ? { x: snap.px, y: snap.py }
                    : isoToScreen(snap.x, snap.y);
                if (
                    Number.isFinite(localVillager.remotePixelX) &&
                    Number.isFinite(localVillager.remotePixelY) &&
                    Number.isFinite(localVillager.remoteSampleAt)
                ) {
                    const dt = Math.max(1, now - localVillager.remoteSampleAt);
                    localVillager.remoteVelocityX = (screen.x - localVillager.remotePixelX) / dt;
                    localVillager.remoteVelocityY = (screen.y - localVillager.remotePixelY) / dt;
                } else {
                    localVillager.remoteVelocityX = 0;
                    localVillager.remoteVelocityY = 0;
                }
                localVillager.remotePixelX = screen.x;
                localVillager.remotePixelY = screen.y;
                localVillager.remoteSampleAt = now;
                pushVillagerRenderSample(
                    localVillager,
                    now,
                    screen.x,
                    screen.y,
                    hasGrid ? snap.x : localVillager.remoteGridX,
                    hasGrid ? snap.y : localVillager.remoteGridY
                );
                const dx = screen.x - localVillager.pixelX;
                const dy = screen.y - localVillager.pixelY;
                if (Math.hypot(dx, dy) > CELL_SIZE * 2.1) {
                    localVillager.pixelX = screen.x;
                    localVillager.pixelY = screen.y;
                }
                if (!Number.isFinite(localVillager.pixelX) || !Number.isFinite(localVillager.pixelY)) {
                    localVillager.pixelX = screen.x;
                    localVillager.pixelY = screen.y;
                }
            }
            if (Number.isFinite(snap.target_x)) localVillager.targetX = snap.target_x;
            if (Number.isFinite(snap.target_y)) localVillager.targetY = snap.target_y;
            if (typeof snap.state === 'string' && snap.state.length > 0) localVillager.state = snap.state;
            if (typeof snap.role === 'string' && snap.role.length > 0) localVillager.role = snap.role;
            if ('final_dest_x' in snap) localVillager.finalDestX = Number.isFinite(snap.final_dest_x) ? snap.final_dest_x : null;
            if ('final_dest_y' in snap) localVillager.finalDestY = Number.isFinite(snap.final_dest_y) ? snap.final_dest_y : null;

            if (localVillager.state === 'IN_HOUSE') {
                localVillager.enterVillagerHouse(false);
            } else if (localVillager.element) {
                localVillager.element.style.display = '';
                if (['MOVING', 'MOVING_TO_WORK', 'RETURNING_HOME'].includes(localVillager.state)) {
                    localVillager.element.classList.add('walking');
                } else {
                    localVillager.element.classList.remove('walking');
                }
            }
        }
    }

    function renderVillagersShared(deltaTime, allowPrediction = true, renderDelayMs = 0) {
        const alpha = Math.min(0.68, Math.max(0.22, deltaTime / 110));
        const now = performance.now();
        const delayedTime = now - Math.max(0, renderDelayMs);
        for (const villager of (gameState.villagers || [])) {
            if (!villager?.element) continue;

            if (villager.state === 'IN_HOUSE') {
                villager.element.style.display = 'none';
                villager.element.classList.remove('walking');
                continue;
            }

            villager.element.style.display = '';
            const delayedSample = getDelayedRenderSample(villager, delayedTime);
            if (delayedSample && Number.isFinite(delayedSample.px) && Number.isFinite(delayedSample.py)) {
                let predictedX = delayedSample.px;
                let predictedY = delayedSample.py;
                if (
                    allowPrediction &&
                    Number.isFinite(villager.remoteVelocityX) &&
                    Number.isFinite(villager.remoteVelocityY) &&
                    Number.isFinite(villager.remoteSampleAt)
                ) {
                    const lagMs = Math.min(240, Math.max(0, now - villager.remoteSampleAt));
                    predictedX += villager.remoteVelocityX * lagMs;
                    predictedY += villager.remoteVelocityY * lagMs;
                }

                const followAlpha = allowPrediction ? alpha : 1;
                villager.pixelX += (predictedX - villager.pixelX) * followAlpha;
                villager.pixelY += (predictedY - villager.pixelY) * followAlpha;
                if (Math.abs(predictedX - villager.pixelX) < 0.5) villager.pixelX = predictedX;
                if (Math.abs(predictedY - villager.pixelY) < 0.5) villager.pixelY = predictedY;
            }
            if (delayedSample && Number.isFinite(delayedSample.gx) && Number.isFinite(delayedSample.gy)) {
                villager.x = delayedSample.gx;
                villager.y = delayedSample.gy;
            } else if (Number.isFinite(villager.remoteGridX) && Number.isFinite(villager.remoteGridY)) {
                villager.x = villager.remoteGridX;
                villager.y = villager.remoteGridY;
            }

            villager.element.style.left = `${villager.pixelX - 12}px`;
            villager.element.style.top = `${villager.pixelY - 20}px`;
            villager.element.style.zIndex = Math.floor(villager.y + villager.x + 100);
        }
    }

    function setupVillagerMotionRealtime() {
        if (villagerMotionChannel) return;
        const userId = requireCurrentUserId();
        villagerMotionChannel = supabase.channel(`villager-motion-${userId}`);
        villagerMotionChannel
            .on('broadcast', { event: 'villager-motion' }, async ({ payload }) => {
                if (!payload || payload.sender === villagerPresenceClientId) return;
                villagerLastMotionReceivedAt = performance.now();
                if (gameState.isVillagerSyncLeader) return;
                await applyVillagerMotionSnapshot(payload.villagers);
            })
            .subscribe((status) => {
                if (status === 'SUBSCRIBED') {
                    console.log('Villager motion realtime channel is live.');
                }
            });
    }

    async function bootWithAuth() {
        if (!loginForm) {
            await init();
            return;
        }

        signupSubmitBtn?.addEventListener('click', async (event) => {
            event.preventDefault();
            const email = loginEmailInput?.value.trim() ?? '';
            const password = loginPasswordInput?.value ?? '';
            if (!email || !password) {
                setLoginStatus('Enter email and password, then sign up.', true);
                return;
            }

            loginSubmitBtn.disabled = true;
            signupSubmitBtn.disabled = true;
            setLoginStatus('Creating account...');
            const { error } = await supabase.auth.signUp({ email, password });
            loginSubmitBtn.disabled = false;
            signupSubmitBtn.disabled = false;

            if (error) {
                setLoginStatus(error.message || 'Sign up failed.', true);
                return;
            }

            setLoginStatus('Sign up successful. Now log in with the same account.');
        });

        const handleLogin = async () => {
            const email = loginEmailInput?.value.trim() ?? '';
            const password = loginPasswordInput?.value ?? '';
            if (!email || !password) {
                setLoginStatus('Sign up first, then log in.', true);
                return;
            }

            loginSubmitBtn.disabled = true;
            signupSubmitBtn.disabled = true;
            setLoginStatus('Signing in...');
            const { data, error } = await supabase.auth.signInWithPassword({ email, password });
            loginSubmitBtn.disabled = false;
            signupSubmitBtn.disabled = false;

            if (error) {
                setLoginStatus(error.message || 'Login failed. Sign up first if you do not have an account.', true);
                return;
            }

            setCurrentUserIdFromSession(data?.session);
            if (!currentUserId) {
                setLoginStatus('Login succeeded, but no user profile was found.', true);
                return;
            }

            setLoginStatus('');
            unlockGame();
            await init();
        };

        loginSubmitBtn?.addEventListener('click', (event) => {
            event.preventDefault();
            handleLogin();
        });

        loginForm.addEventListener('submit', (event) => {
            event.preventDefault();
            handleLogin();
        });

        const { data, error } = await supabase.auth.getSession();
        if (error) {
            console.error('Session check failed:', error);
            lockGame('Unable to validate session. Please log in.');
            return;
        }

        if (data?.session) {
            setCurrentUserIdFromSession(data.session);
            if (!currentUserId) {
                lockGame('Please log in to start the game.');
                return;
            }
            unlockGame();
            await init();
            return;
        }

        lockGame('Please log in to start the game.');
    }

    function createPlayerProfileUI() {
        const profileContainer = document.createElement('div');
        profileContainer.id = 'player-profile';
        
        const levelIcon = document.createElement('div');
        levelIcon.id = 'level-icon';
        levelIcon.textContent = '1'; // Default Level
        
        const playerInfo = document.createElement('div');
        playerInfo.id = 'player-info';
        
        const playerName = document.createElement('div');
        playerName.id = 'player-name';
        playerName.textContent = 'Village Chief';
        
        const xpBarContainer = document.createElement('div');
        xpBarContainer.id = 'xp-bar-container';
        
        const xpBarFill = document.createElement('div');
        xpBarFill.id = 'xp-bar-fill';
        
        xpBarContainer.appendChild(xpBarFill);
        playerInfo.appendChild(playerName);
        playerInfo.appendChild(xpBarContainer);

        const signOutBtn = document.createElement('button');
        signOutBtn.id = 'signout-btn';
        signOutBtn.type = 'button';
        signOutBtn.textContent = 'Sign Out';
        signOutBtn.addEventListener('click', async () => {
            signOutBtn.disabled = true;
            if (villagerMotionChannel) {
                await supabase.removeChannel(villagerMotionChannel);
                villagerMotionChannel = null;
            }
            if (villagerPresenceChannel) {
                try {
                    await villagerPresenceChannel.untrack();
                } catch (error) {
                    console.warn('Failed to untrack villager presence:', error);
                }
                await supabase.removeChannel(villagerPresenceChannel);
                villagerPresenceChannel = null;
            }
            if (globalChatChannel) {
                await supabase.removeChannel(globalChatChannel);
                globalChatChannel = null;
            }
            if (globalChatPollTimer) {
                clearInterval(globalChatPollTimer);
                globalChatPollTimer = null;
            }
            seenGlobalChatMessageIds.clear();
            const { error } = await supabase.auth.signOut();
            if (error) {
                console.error('Sign out failed:', error);
                signOutBtn.disabled = false;
                return;
            }
            document.location.reload();
        });

        profileContainer.appendChild(levelIcon);
        profileContainer.appendChild(playerInfo);
        profileContainer.appendChild(signOutBtn);

        // (chat toggle and box are added globally after profile initialization)
        
        document.body.appendChild(profileContainer);
    }

    // create chat UI separate from profile

    function createChatUI() {
        const chatContainer = document.createElement('div');
        chatContainer.id = 'chat-container';
        chatContainer.innerHTML = `
            <div id="chat-header">
                <span>Global Chat</span>
                <button id="chat-close">✕</button>
            </div>
            <div id="chat-messages"></div>
            <div id="chat-input-wrapper">
                <input id="chat-input" type="text" placeholder="Type a message...">
                <button id="chat-send" title="Send">Send</button>
            </div>
        `;
        document.body.appendChild(chatContainer);

        const chatIconButton = document.createElement('button');
        chatIconButton.id = 'chat-icon-button';
        chatIconButton.style.display = 'none'; // Start hidden
        chatIconButton.innerHTML = `
            <i class="chat-icon-symbol">💬</i>
            <span class="chat-badge"></span>
        `;
        document.body.appendChild(chatIconButton);

        chatIconButton.addEventListener('click', () => {
            chatContainer.style.display = 'flex';
            chatIconButton.style.display = 'none';
        });

        document.getElementById('chat-close').addEventListener('click', () => {
            chatContainer.style.display = 'none';
            chatIconButton.style.display = 'flex';
        });

        document.getElementById('chat-send').addEventListener('click', () => {
            const input = document.getElementById('chat-input');
            const msg = input.value.trim();
            if (msg) {
                sendGlobalChatMessage(msg);
                input.value = '';
            }
        });

        document.addEventListener('keydown', e => {
            if (e.target.id === 'chat-input' && e.key === 'Enter') {
                const input = e.target;
                const msg = input.value.trim();
                if (msg) {
                    sendGlobalChatMessage(msg);
                    input.value = '';
                }
            }
        });
    }

    function appendChatMessage(user, text, createdAt = new Date().toISOString()) {
        const messages = document.getElementById('chat-messages');
        if (!messages) return;
        const line = document.createElement('div');
        line.className = user === currentUserLabel ? 'chat-line-self' : 'chat-line-other';
        const messageTime = new Date(createdAt);
        const time = messageTime.toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'});
        line.textContent = `[${time}] ${user}: ${text}`;
        messages.appendChild(line);
        messages.scrollTop = messages.scrollHeight;
    }

    function appendChatRecord(record, { skipCurrentUser = false } = {}) {
        if (!record) return;
        const messageId = record.id || null;
        if (messageId && seenGlobalChatMessageIds.has(messageId)) {
            return;
        }
        if (messageId) {
            seenGlobalChatMessageIds.add(messageId);
        }
        if (skipCurrentUser && record.user_id === currentUserId) {
            return;
        }
        appendChatMessage(
            record.sender_label || 'Player',
            record.text || '',
            record.created_at || new Date().toISOString()
        );
    }

    function showGlobalChatConnectedNoticeOnce() {
        const alreadyShown = localStorage.getItem(GLOBAL_CHAT_CONNECTED_NOTICE_KEY) === '1';
        if (alreadyShown) return;
        appendChatMessage('System', 'Global chat connected (WebSocket).', new Date().toISOString());
        localStorage.setItem(GLOBAL_CHAT_CONNECTED_NOTICE_KEY, '1');
    }

    async function sendGlobalChatMessage(text) {
        if (!currentUserId) {
            appendChatMessage('System', 'Chat is not connected yet.', new Date().toISOString());
            return;
        }

        const messageId = crypto.randomUUID();
        const createdAt = new Date().toISOString();
        seenGlobalChatMessageIds.add(messageId);
        appendChatMessage(currentUserLabel, text, createdAt);

        const { error } = await supabase.from('chat_messages').insert({
            id: messageId,
            user_id: currentUserId,
            sender_label: currentUserLabel,
            text,
            created_at: createdAt
        });
        if (error) {
            console.error('Failed to send chat message:', error);
            const reason = error.message || error.details || 'Unknown error';
            appendChatMessage('System', `Failed to send chat message: ${reason}`, new Date().toISOString());
        }
    }

    async function loadGlobalChatHistory() {
        const messagesEl = document.getElementById('chat-messages');
        if (messagesEl) {
            messagesEl.innerHTML = '';
        }
        seenGlobalChatMessageIds.clear();

        const { data, error } = await supabase
            .from('chat_messages')
            .select('id, user_id, sender_label, text, created_at')
            .order('created_at', { ascending: false })
            .limit(40);

        if (error) {
            console.error('Failed to load chat history:', error);
            appendChatMessage('System', 'Failed to load chat history.', new Date().toISOString());
            return;
        }

        const messages = [...(data || [])].reverse();
        for (const msg of messages) {
            appendChatRecord(msg);
        }
    }

    async function pollGlobalChatMessages() {
        const { data, error } = await supabase
            .from('chat_messages')
            .select('id, user_id, sender_label, text, created_at')
            .order('created_at', { ascending: false })
            .limit(40);

        if (error) {
            console.error('Global chat polling failed:', error);
            return;
        }

        const recentMessages = [...(data || [])].reverse();
        for (const msg of recentMessages) {
            appendChatRecord(msg);
        }
    }

    function startGlobalChatPolling() {
        if (globalChatPollTimer) return;
        globalChatPollTimer = setInterval(() => {
            pollGlobalChatMessages();
        }, GLOBAL_CHAT_POLL_INTERVAL_MS);
    }

    async function setupGlobalChatRealtime() {
        if (globalChatChannel) return;

        await loadGlobalChatHistory();
        startGlobalChatPolling();
        pollGlobalChatMessages();

        globalChatChannel = supabase.channel('global-chat-websocket');
        globalChatChannel
            .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, (payload) => {
                if (!payload?.new) return;
                appendChatRecord(payload.new);
            })
            .subscribe((status) => {
                if (status === 'SUBSCRIBED') {
                    showGlobalChatConnectedNoticeOnce();
                } else if (status === 'CHANNEL_ERROR') {
                    appendChatMessage('System', 'Global chat connection error.', new Date().toISOString());
                } else if (status === 'TIMED_OUT') {
                    appendChatMessage('System', 'Global chat connection timed out.', new Date().toISOString());
                }
            });
    }

    function createBarracksModal() {
        barracksModal = document.createElement('div');
        barracksModal.id = 'barracks-modal';
        barracksModal.style.display = 'none';
        
        const header = document.createElement('div');
        header.className = 'barracks-header';
        
        const title = document.createElement('h2');
        title.className = 'barracks-title';
        title.textContent = '⚔️ Barracks';
        
        const closeBtn = document.createElement('button');
        closeBtn.className = 'barracks-close-btn';
        closeBtn.innerHTML = '✕';
        closeBtn.addEventListener('click', () => { barracksModal.style.display = 'none'; selectedBarracks = null; });
        
        header.appendChild(title);
        header.appendChild(closeBtn);
        barracksModal.appendChild(header);

        // Main Content Container (Landscape Layout)
        const contentContainer = document.createElement('div');
        contentContainer.className = 'barracks-content-container';

        // LEFT: Troop Cards
        const cardsContainer = document.createElement('div');
        cardsContainer.className = 'barracks-troops-container';

        for (const [key, stats] of Object.entries(TROOP_STATS)) {
            const card = document.createElement('div');
            card.className = 'troop-card';
            card.dataset.troopType = key;
            
            card.innerHTML = `
                <div class="troop-card-left">
                    <div class="troop-icon-wrapper">
                        <img src="${stats.image}" alt="${stats.name}" class="troop-icon">
                    </div>
                </div>
                <div class="troop-card-middle">
                    <h3 class="troop-name">${stats.name}</h3>
                    <div class="troop-stats-display">
                        <span class="stat-item">❤️ ${stats.hp} HP</span>
                        <span class="stat-item">⚡ ${stats.damage} DMG</span>
                    </div>
                    <div class="troop-cost-display">
                        <span class="cost-gold">🪙 ${stats.cost.gold}</span>
                        ${stats.cost.elixir > 0 ? `<span class="cost-elixir">✨ ${stats.cost.elixir}</span>` : ''}
                    </div>
                </div>
                <div class="troop-card-right">
                    <div class="training-time-display">⏱️ ${(stats.trainingTime / 1000).toFixed(0)}s</div>
                    <button class="train-btn">TRAIN</button>
                </div>
            `;
            
            const trainBtn = card.querySelector('.train-btn');
            trainBtn.addEventListener('click', () => trainTroop(key));
            
            card.addEventListener('mouseenter', () => card.classList.add('card-hover'));
            card.addEventListener('mouseleave', () => card.classList.remove('card-hover'));
            
            cardsContainer.appendChild(card);
        }

        contentContainer.appendChild(cardsContainer);

        // RIGHT: Queue and Progress
        const infoContainer = document.createElement('div');
        infoContainer.className = 'barracks-info-container';
        
        // Current Training
        const currentSection = document.createElement('div');
        currentSection.className = 'current-training-section';
        
        const currentLabel = document.createElement('div');
        currentLabel.className = 'info-label';
        currentLabel.textContent = 'Currently Training';
        currentSection.appendChild(currentLabel);
        
        const currentTraining = document.createElement('div');
        currentTraining.className = 'current-training-info';
        currentTraining.innerHTML = `
            <span class="current-troop-icon">-</span>
            <div class="training-details">
                <div class="training-progress-container">
                    <div class="training-progress-bar"></div>
                </div>
                <div class="training-timer">Ready</div>
            </div>
        `;
        currentSection.appendChild(currentTraining);
        infoContainer.appendChild(currentSection);

        // Queue
        const queueSection = document.createElement('div');
        queueSection.className = 'queue-section';
        
        const queueLabel = document.createElement('div');
        queueLabel.className = 'info-label';
        queueLabel.textContent = 'Queue';
        queueSection.appendChild(queueLabel);

        const queueContainer = document.createElement('div');
        queueContainer.className = 'training-queue-display';
        queueSection.appendChild(queueContainer);
        
        infoContainer.appendChild(queueSection);
        contentContainer.appendChild(infoContainer);
        
        barracksModal.appendChild(contentContainer);
        document.body.appendChild(barracksModal);
    }

    function gameLoop(timestamp) {
        const deltaTime = timestamp - lastFrameTime;
        lastFrameTime = timestamp;

        if (!deltaTime) {
            requestAnimationFrame(gameLoop);
            return;
        }

        // Tower Logic
        gameState.buildings.forEach(b => {
            if (b instanceof DefenseTower) {
                b.update(deltaTime);
            }
            if (b instanceof GoldMine) {
                b.update(deltaTime);
            }
            if (b instanceof FoodMarket) {
                b.update(deltaTime);
            }
            if (b instanceof Barracks) {
                b.update(deltaTime);
                if (b.finishedTroop) {
                    spawnWarrior(b, b.finishedTroop);
                    b.finishedTroop = null;
                }
            }
        });

        updateResourcesUI();
        updateBarracksUI();

        // Enemy Logic
        gameState.enemies.forEach(e => e.update(deltaTime));

        // Villager Logic
        if (gameState.villagers) {
            promoteFollowerWhenMotionStale(timestamp);
            if (gameState.isVillagerSyncLeader) {
                gameState.villagers.forEach(v => v.update(deltaTime));
                const sampleNow = performance.now();
                for (const v of gameState.villagers) {
                    v.remotePixelX = v.pixelX;
                    v.remotePixelY = v.pixelY;
                    v.remoteGridX = v.x;
                    v.remoteGridY = v.y;
                    v.remoteSampleAt = sampleNow;
                    v.remoteVelocityX = 0;
                    v.remoteVelocityY = 0;
                    pushVillagerRenderSample(v, sampleNow, v.pixelX, v.pixelY, v.x, v.y);
                }
                villagerMotionBroadcastAccumulator += deltaTime;
                villagerMotionFullSyncAccumulator += deltaTime;
                if (villagerMotionChannel && villagerMotionBroadcastAccumulator >= VILLAGER_MOTION_BROADCAST_MS) {
                    villagerMotionBroadcastAccumulator = 0;
                    const villagers = buildVillagerMotionSnapshot(false);
                    if (villagers.length > 0) {
                        villagerMotionChannel.send({
                            type: 'broadcast',
                            event: 'villager-motion',
                            payload: {
                                sender: villagerPresenceClientId,
                                villagers
                            }
                        });
                    }
                }
                if (villagerMotionChannel && villagerMotionFullSyncAccumulator >= VILLAGER_MOTION_FULL_SYNC_MS) {
                    villagerMotionFullSyncAccumulator = 0;
                    const villagers = buildVillagerMotionSnapshot(true);
                    villagerMotionChannel.send({
                        type: 'broadcast',
                        event: 'villager-motion',
                        payload: {
                            sender: villagerPresenceClientId,
                            villagers
                        }
                    });
                }
                renderVillagersShared(deltaTime, false, 0);
            } else {
                villagerMotionBroadcastAccumulator = 0;
                villagerMotionFullSyncAccumulator = 0;
                renderVillagersShared(deltaTime, true, 0);
            }
        }

        if (gameState.warriors) {
            gameState.warriors.forEach(w => w.update(deltaTime));
        }

        // TownHall resources update
        if (gameState.townHall) {
          //TODO
        }


        // Cleanup
        const destroyedBuildings = gameState.buildings.filter(b => b.hp <= 0);
        destroyedBuildings.forEach(b => {
            if (b === gameState.townHall) {
                alert("Game Over! Your Town Hall was destroyed.");
                document.location.reload();
            }
            gameState.grid[b.y][b.x] = null;
            b.element.remove();
        });
        gameState.buildings = gameState.buildings.filter(b => b.hp > 0);
        
        const defeatedEnemies = gameState.enemies.filter(e => e.hp <= 0);
        defeatedEnemies.forEach(e => e.element.remove());
        gameState.enemies = gameState.enemies.filter(e => e.hp > 0);

        requestAnimationFrame(gameLoop);
    }

    function updateResourcesUI() {
        const goldEl = document.getElementById('gold-amount');
        const elixirEl = document.getElementById('elixir-amount');
        const goldBar = document.getElementById('gold-bar');
        const elixirBar = document.getElementById('elixir-bar');

        const gold = gameState.resources.gold;
        const elixir = gameState.resources.elixir;
        const maxGold = gameState.capacities?.gold || gold;
        const maxElixir = gameState.capacities?.elixir || elixir;

        if (goldEl) goldEl.textContent = gold;
        if (elixirEl) elixirEl.textContent = elixir;
        if (goldBar) goldBar.style.width = `${Math.min(gold / maxGold, 1) * 100}%`;
        if (elixirBar) elixirBar.style.width = `${Math.min(elixir / maxElixir, 1) * 100}%`;
    }

    function updateBarracksUI() {
        if (barracksModal.style.display === 'block' && selectedBarracks) {
            const progressBar = barracksModal.querySelector('.training-progress-bar');
            const queueContainer = barracksModal.querySelector('.training-queue-display');
            const currentTrainingInfo = barracksModal.querySelector('.current-training-info');
            const timerDisplay = barracksModal.querySelector('.training-timer');
            const currentTroopIcon = barracksModal.querySelector('.current-troop-icon');
            
            const progress = selectedBarracks.getTrainingProgress();
            const currentTime = selectedBarracks.trainingTimer / 1000; // Convert to seconds
            
            progressBar.style.width = `${progress * 100}%`;
            
            // Update current training
            if (selectedBarracks.trainingQueue.length > 0) {
                const currentTroop = selectedBarracks.trainingQueue[0];
                const troopStats = TROOP_STATS[currentTroop];
                currentTroopIcon.innerHTML = `<img src="${troopStats.image}" alt="${troopStats.name}" style="width:40px; height:40px;">`;
                timerDisplay.textContent = currentTime.toFixed(1) + 's';
                timerDisplay.style.color = currentTime < 5 ? '#ff6b6b' : '#4caf50';
            } else {
                currentTroopIcon.innerHTML = '✓';
                timerDisplay.textContent = 'Ready';
                timerDisplay.style.color = '#4caf50';
                progressBar.style.width = '100%';
            }
            
            // Update queue display
            queueContainer.innerHTML = '';
            if (selectedBarracks.trainingQueue.length === 0) {
                queueContainer.innerHTML = '<div class="empty-queue">No troops queued</div>';
            } else {
                selectedBarracks.trainingQueue.forEach((troopType, index) => {
                    const troopStats = TROOP_STATS[troopType];
                    const queueItem = document.createElement('div');
                    queueItem.className = 'queue-item';
                    if (index === 0) queueItem.classList.add('queue-item-current');
                    
                    queueItem.innerHTML = `
                        <div class="queue-position">#${index + 1}</div>
                        <img src="${troopStats.image}" alt="${troopStats.name}" class="queue-icon">
                        <span class="queue-troop-name">${troopStats.name}</span>
                        <span class="queue-time">${(troopStats.trainingTime / 1000).toFixed(1)}s</span>
                    `;
                    queueContainer.appendChild(queueItem);
                });
            }
        }
    }

    function trainTroop(type) {
        if (!selectedBarracks) return alert('No barracks selected.');
        const cost = TROOP_STATS[type].cost;
        
        if (gameState.resources.gold >= cost.gold && gameState.resources.elixir >= cost.elixir) {
            gameState.resources.gold -= cost.gold;
            gameState.resources.elixir -= cost.elixir;
            selectedBarracks.queueTroop(type);
            updateResourcesUI();
            const card = barracksModal.querySelector(`[data-troop-type="${type}"]`);
            if (card) {
                card.classList.add('training-started');
                setTimeout(() => card.classList.remove('training-started'), 500);
            }
        } else {
            let message = "❌ Not enough resources!\n";
            if (gameState.resources.gold < cost.gold) message += `Need ${cost.gold - gameState.resources.gold} more Gold\n`;
            if (gameState.resources.elixir < cost.elixir) message += `Need ${cost.elixir - gameState.resources.elixir} more Elixir`;
            alert(message);
        }
    }

    function showTroopStats(troopType) {
        const stats = TROOP_STATS[troopType];
        if (!stats) return;
        
        const card = barracksModal.querySelector(`[data-troop-type="${troopType}"]`);
        // The hover effect is handled in CSS, no need to manually modify
    }

    function handleGridClick(e) {
        if (suppressNextGridClick) {
            suppressNextGridClick = false;
            return;
        }

        const rect = gameGridEl.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const gridPos = screenToIso(mouseX, mouseY);
        const { x, y } = gridPos;

        if (x < 0 || x >= GRID_SIZE || y < 0 || y >= GRID_SIZE) {
            gameState.lastSelectedCellEl = null;
            buildingModal.style.display = 'none';
            return;
        }

        if (gameState.lastSelectedCellEl) {
            gameState.lastSelectedCellEl.classList.remove('selected');
        }

        const currentCellEl = gameState.cellElements[y][x];
        currentCellEl.classList.add('selected');
        gameState.lastSelectedCellEl = currentCellEl;
        
        if (!gameState.grid[y][x]) {
            gameState.selectedGridPos = { x, y };
            buildingModal.style.display = 'none';
        } else {
            gameState.selectedGridPos = null;
            buildingModal.style.display = 'none';
        }
    }

    function handleShopClick() {
        if (!gameState.selectedGridPos) {
            alert('Select an empty tile first, then open Shop.');
            buildingModal.style.display = 'none';
            return;
        }

        const { x, y } = gameState.selectedGridPos;
        if (gameState.grid[y]?.[x]) {
            alert('Selected tile is occupied. Pick an empty tile first.');
            buildingModal.style.display = 'none';
            return;
        }

        buildingModal.style.display = 'block';
    }

    function populateBuildingModal() {
        if (!buildingModal) return;

        // Clear previous content
        buildingModal.innerHTML = '';

        for (const type in BUILDING_METADATA) {
            const meta = BUILDING_METADATA[type];

            const optionEl = document.createElement('div');
            optionEl.className = 'building-option';
            optionEl.id = `btn-${type.toLowerCase().replace('_', '-')}`;

            const img = document.createElement('img');
            img.src = meta.image;
            img.alt = meta.name;
            optionEl.appendChild(img);

            optionEl.appendChild(document.createTextNode(meta.name));

            optionEl.addEventListener('click', () => placeSelectedBuilding(type));
            buildingModal.appendChild(optionEl);
        }
    }

    function handleGridMouseMove(e) {
        if (gameState.isDragging) return;

        const rect = gameGridEl.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const { x, y } = screenToIso(mouseX, mouseY);

        const isInside = x >= 0 && x < GRID_SIZE && y >= 0 && y < GRID_SIZE;
        const targetCell = isInside ? gameState.cellElements[y][x] : null;

        if (gameState.hoveredCellEl !== targetCell) {
            if (gameState.hoveredCellEl) {
                gameState.hoveredCellEl.classList.remove('highlight');
            }
            gameState.hoveredCellEl = targetCell;
            if (gameState.hoveredCellEl) {
                gameState.hoveredCellEl.classList.add('highlight');
            }
        }
    }

    function handleGridMouseLeave() {
        if (gameState.hoveredCellEl) {
            gameState.hoveredCellEl.classList.remove('highlight');
            gameState.hoveredCellEl = null;
        }
    }

    function placeSelectedBuilding(type) {
        if (!gameState.selectedGridPos) return;

        const stats = BUILDING_STATS[type];
        if (!stats) {
            console.error(`No stats found for building type: ${type}`);
            buildingModal.style.display = 'none';
            return;
        }

        const cost = stats.cost;
        if (gameState.resources.gold < cost.gold || gameState.resources.elixir < cost.elixir) {
            alert("Not enough resources!");
            buildingModal.style.display = 'none';
            return;
        }

        const { x, y } = gameState.selectedGridPos;

        if (type === 'CAMPFIRE') {
            const isInvalid = x >= GRID_SIZE - 1 || y >= GRID_SIZE - 1 ||
                              gameState.grid[y][x] ||
                              gameState.grid[y + 1][x] ||
                              gameState.grid[y][x + 1] ||
                              gameState.grid[y + 1][x + 1];
            if (isInvalid) {
                alert("Not enough space to build here (2x2 required).");
                buildingModal.style.display = 'none';
                return;
            }
        }

        let newBuilding;
        if (type === 'GOLD_MINE') {
            newBuilding = new GoldMine(x, y);
        } else if (type === 'CAMPFIRE') {
            newBuilding = new Campfire(x, y);
        } else if (type === 'BARRACKS') {
            newBuilding = new Barracks(x, y);
        } else if (type === 'FOOD_MARKET') {
            newBuilding = new FoodMarket(x, y);
        } else if (type === 'VILLAGER_HOUSE') {
            newBuilding = new VillagerHouse(x, y);
        } else if (type === 'DEFENSE_TOWER') {
            newBuilding = new DefenseTower(x, y);
        } else {
            buildingModal.style.display = 'none';
            return;
        }

        // Deduct resources
        gameState.resources.gold -= cost.gold;
        gameState.resources.elixir -= cost.elixir;
        updateResourcesUI();
        // TODO: Update resource display in UI

        gameState.buildings.push(newBuilding);
        placeBuildingOnGrid(newBuilding);
        saveBuildingToDB(newBuilding);

        buildingModal.style.display = 'none';

        if (gameState.lastSelectedCellEl) {
            gameState.lastSelectedCellEl.classList.remove('selected');
            gameState.lastSelectedCellEl = null;
        }
        gameState.selectedGridPos = null;
    }
    
    function placeBuildingOnGrid(building) {
        if (building.type === 'TOWN_HALL' || building.type === 'CAMPFIRE') {
            gameState.grid[building.y][building.x] = building;
            gameState.grid[building.y + 1][building.x] = building;
            gameState.grid[building.y][building.x + 1] = building;
            gameState.grid[building.y + 1][building.x + 1] = building;
        } else {
            gameState.grid[building.y][building.x] = building;
        }

        const element = document.createElement('div');
        element.classList.add('building', building.type.toLowerCase().replace('_', '-'));
        
        let screenPos;
        if (building.type === 'TOWN_HALL' || building.type === 'CAMPFIRE') {
            screenPos = isoToScreen(building.x + 0.5, building.y + 0.5);
        } else {
            screenPos = isoToScreen(building.x, building.y);
        }
        element.style.left = `${screenPos.x - CELL_SIZE / 2}px`;
        element.style.top = `${screenPos.y - CELL_SIZE * 0.67}px`;
        element.style.zIndex = 100 + building.x + building.y + (building.type === 'TOWN_HALL' || building.type === 'CAMPFIRE' ? 2 : 0);

        if (building.type === 'TOWN_HALL' || building.type === 'GOLD_MINE' || building.type === 'CAMPFIRE' || building.type === 'BARRACKS' || building.type === 'DEFENSE_TOWER' || building.type === 'VILLAGER_HOUSE') {
            // The main element is a container, let clicks pass through its transparent parts
            element.style.pointerEvents = 'none';

            // Create a smaller, draggable handle inside the main element
            const dragHandle = document.createElement('div');
            dragHandle.className = 'drag-handle';
            // The handle should be smaller than the image to avoid catching clicks on transparent areas.
            // This makes the draggable area smaller and less likely to interfere with grid clicks.
            dragHandle.style.width = '50%';
            dragHandle.style.height = '50%';
            dragHandle.style.position = 'absolute';
            dragHandle.style.top = '25%';
            dragHandle.style.left = '25%'; // (100% - 50%) / 2
            dragHandle.style.cursor = 'grab';
            dragHandle.style.pointerEvents = 'auto'; // This element will capture mouse events
            element.appendChild(dragHandle);

            const startDragHandler = (e) => {
                if (e.type === 'mousedown' && e.button !== 0) return;
                e.stopPropagation();
                gameState.isDragging = true;
                gameState.draggedBuilding = building;
                dragHandle.style.cursor = 'grabbing';
                element.style.zIndex = 2000;
            };
            dragHandle.addEventListener('mousedown', startDragHandler);
            dragHandle.addEventListener('touchstart', startDragHandler);
        }

        building.element = element;
        gameGridEl.appendChild(element);
    }

    async function spawnVillager(dbVillager = null) {
        let villager;
        let role;

        const validVillagerStates = new Set([
            'IN_HOUSE',
            'IDLE',
            'MOVING',
            'MOVING_TO_WORK',
            'WORKING',
            'RETURNING_HOME',
            'FACING_HOME',
            'VISITOR_IN_TOWNHALL',
            'VISITOR_MOVING_TO_TARGET',
            'VISITOR_AT_TARGET',
            'VISITOR_RETURNING_TOWNHALL'
        ]);

        if (dbVillager) {
            // Create a villager from database data if it doesn't already exist locally
            if (gameState.villagers.some(v => v.id === dbVillager.id)) return;
            
            // Robust role assignment: if DB missing role, infer it to maintain 3 collectors
            if (dbVillager.role) {
                role = dbVillager.role;
            } else {
                const goldCollectors = gameState.villagers.filter(v => v.role === 'GOLD_COLLECTOR').length;
                role = (goldCollectors < 3) ? 'GOLD_COLLECTOR' : 'WANDERER';
            }
            
            villager = new Villager(dbVillager.x, dbVillager.y, dbVillager.id, role);
            villager.targetX = Number.isFinite(dbVillager.target_x) ? dbVillager.target_x : dbVillager.x;
            villager.targetY = Number.isFinite(dbVillager.target_y) ? dbVillager.target_y : dbVillager.y;
            villager.state = validVillagerStates.has(dbVillager.state) ? dbVillager.state : 'IDLE';
            villager.finalDestX = dbVillager.final_dest_x;
            villager.finalDestY = dbVillager.final_dest_y;
            
            // If moving with a persisted destination, reconstruct path after refresh.
            if (['MOVING', 'MOVING_TO_WORK', 'RETURNING_HOME'].includes(villager.state) && villager.finalDestX !== null) {
                const path = villager.findPath(villager.finalDestX, villager.finalDestY);
                if (path) {
                    villager.path = path;
                } else {
                    // Cannot find path, reset to idle.
                    villager.state = 'IDLE';
                    villager.timer = 500;
                }
            } else if (['MOVING', 'MOVING_TO_WORK', 'RETURNING_HOME'].includes(villager.state)) {
                // Moving but no destination? Something is wrong. Reset to idle.
                villager.state = 'IDLE';
                villager.timer = 0;
            }
            
            // Set timers for non-moving states
            if (villager.state === 'WORKING') {
                // Ensure worker resumes quickly after refresh even if old timer wasn't persisted.
                villager.timer = 1000;
            } else if (villager.state === 'FACING_HOME') {
                villager.timer = 450;
            }
        } else {
            // Create a new villager and save it to the database
            const goldCollectors = gameState.villagers.filter(v => v.role === 'GOLD_COLLECTOR').length;
            role = (goldCollectors < 3) ? 'GOLD_COLLECTOR' : 'WANDERER';

            let x, y;
            do {
                // Spawn within the walkable area, avoiding the 2-tile visual edge
                x = Math.floor(Math.random() * (GRID_SIZE - 4)) + 2;
                y = Math.floor(Math.random() * (GRID_SIZE - 4)) + 2;
            } while (gameState.grid[y][x]);

            villager = new Villager(x, y, null, role);
            
            const payload = {
                id: villager.id,
                user_id: requireCurrentUserId(),
                x: villager.x,
                y: villager.y,
                target_x: villager.targetX,
                target_y: villager.targetY,
                state: villager.state,
                role: villager.role
            };
            
            let { error } = await supabase.from('villagers').insert(payload);

            // Fallback: If insert failed (likely due to missing 'role' column), try without 'role'
            if (error) {
                const { role, ...legacyPayload } = payload;
                const retry = await supabase.from('villagers').insert(legacyPayload);
                if (!retry.error) error = null; // Recovered
            }

            if (error) {
                console.error("Failed to save new villager to DB. The villager will exist locally but won't be persisted.", error);
            }
        }

        const element = document.createElement('div');
        element.classList.add('villager');
        gameGridEl.appendChild(element);
        
        villager.element = element;
        gameState.villagers.push(villager);

        if (villager.state === 'MOVING' || villager.state === 'MOVING_TO_WORK' || villager.state === 'RETURNING_HOME') {
            element.classList.add('walking');
        }

        // Self-heal persisted states on refresh.
        if (dbVillager) {
            if (villager.state === 'IN_HOUSE') {
                villager.enterVillagerHouse(false);
            } else if (
                !Number.isFinite(villager.targetX) ||
                !Number.isFinite(villager.targetY)
            ) {
                villager.state = 'IDLE';
                villager.timer = 0;
                villager.targetX = villager.x;
                villager.targetY = villager.y;
            }
        }

        villager.update(0); // Set initial position immediately
    }

    function spawnWarrior(barracks, type) {
        const warrior = new Warrior(barracks.x, barracks.y);
        
        const element = document.createElement('div');
        element.classList.add('warrior');
        gameGridEl.appendChild(element);
        warrior.element = element;
        
        gameState.warriors.push(warrior);

        // Find campfire to move to; choose a random cell inside its 2x2 footprint
        const campfire = gameState.buildings.find(b => b instanceof Campfire);
        if (campfire) {
            const campTiles = [
                {x: campfire.x, y: campfire.y},
                {x: campfire.x + 1, y: campfire.y},
                {x: campfire.x, y: campfire.y + 1},
                {x: campfire.x + 1, y: campfire.y + 1}
            ];
            const chosen = campTiles[Math.floor(Math.random() * campTiles.length)];
            warrior.setTarget(chosen.x, chosen.y);
        }
    }

    async function fetchBuildingsFromDB() {
        const userId = requireCurrentUserId();
        let { data: buildings, error } = await supabase
            .from('buildings')
            .select('*')
            .eq('user_id', userId);

        if (error) {
            console.error("Error fetching buildings:", error);
        }

        if (buildings && buildings.length > 0) {
            for (const b of buildings) {
                addBuilding(b.type, b.x, b.y, b.id, b.hp, b.production_ready, b.storage_value, b.updated_at);
            }
        } else {
            console.log("No buildings found in DB, spawning initial set.");
            await createInitialBuildings();
        }
    }

    // create initial set of buildings for a new world; positions randomized for uniqueness
    async function createInitialBuildings() {
        const userId = requireCurrentUserId();
        const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
        const usedCoords = new Set();

        function pickCoord(baseX, baseY, size = 1) {
            let x, y, valid;
            do {
                valid = true;
                x = baseX + rand(-2, 2);
                y = baseY + rand(-2, 2);

                if (x < 0 || y < 0 || (x + size - 1) >= GRID_SIZE || (y + size - 1) >= GRID_SIZE) {
                    valid = false;
                    continue;
                }

                for (let i = 0; i < size; i++) {
                    for (let j = 0; j < size; j++) {
                        if (usedCoords.has(`${x + i},${y + j}`)) {
                            valid = false;
                            break;
                        }
                    }
                    if (!valid) break;
                }
            } while (!valid);

            for (let i = 0; i < size; i++) {
                for (let j = 0; j < size; j++) {
                    usedCoords.add(`${x + i},${y + j}`);
                }
            }
            return { x, y };
        }

        const center = Math.floor(GRID_SIZE / 2);
        const buildingsToCreate = [
            { type: 'TOWN_HALL', ...pickCoord(center, center, 2) },
            { type: 'BARRACKS', ...pickCoord(5, 8) },
            { type: 'GOLD_MINE', ...pickCoord(9, 8) },
            { type: 'GOLD_MINE', ...pickCoord(8, 5) },
            { type: 'DEFENSE_TOWER', ...pickCoord(8, 9) },
            { type: 'FOOD_MARKET', ...pickCoord(6, 10) },
            { type: 'VILLAGER_HOUSE', ...pickCoord(4, 7) },
            { type: 'VILLAGER_HOUSE', ...pickCoord(10, 6) },
            { type: 'CAMPFIRE', ...pickCoord(center - 1, center + 1, 2) }
        ];

        const buildingsForDB = [];

        for (const b of buildingsToCreate) {
            const newBuilding = addBuilding(b.type, b.x, b.y);
            if (newBuilding) {
                buildingsForDB.push({
                    id: newBuilding.id,
                    user_id: userId,
                    type: newBuilding.type,
                    x: newBuilding.x,
                    y: newBuilding.y,
                    hp: newBuilding.hp
                });
            }
        }

        if (buildingsForDB.length > 0) {
            const { error } = await supabase.from('buildings').insert(buildingsForDB);
            if (error) {
                console.error("Failed to save initial buildings to DB.", error);
            }
        }
    }

    async function saveBuildingToDB(building) {
        const payload = {
            id: building.id,
            user_id: requireCurrentUserId(),
            type: building.type,
            x: building.x,
            y: building.y,
            hp: building.hp,
        };
        const { error } = await supabase.from('buildings').insert(payload);
        if (error) {
            console.error(`Failed to save building ${building.type} to DB.`, error);
        }
    }

    function handleGridDoubleClick(e) {
        const rect = gameGridEl.getBoundingClientRect();
        const mouseX = e.clientX - rect.left;
        const mouseY = e.clientY - rect.top;
        const gridPos = screenToIso(mouseX, mouseY);
        const { x, y } = gridPos;

        if (x < 0 || x >= GRID_SIZE || y < 0 || y >= GRID_SIZE) return;

        const clickedObject = gameState.grid[y][x];
        if (clickedObject instanceof Barracks) {
            selectedBarracks = clickedObject;
            barracksModal.style.display = 'block';
            buildingModal.style.display = 'none';
        }
    }

    function setBuildingGridOccupation(building, occupied) {
        const value = occupied ? building : null;
        if (building.type === 'TOWN_HALL' || building.type === 'CAMPFIRE') {
            gameState.grid[building.y][building.x] = value;
            gameState.grid[building.y + 1][building.x] = value;
            gameState.grid[building.y][building.x + 1] = value;
            gameState.grid[building.y + 1][building.x + 1] = value;
            return;
        }
        gameState.grid[building.y][building.x] = value;
    }

    function updateBuildingElementPosition(building) {
        const is2x2 = building.type === 'TOWN_HALL' || building.type === 'CAMPFIRE';
        const screenPos = is2x2
            ? isoToScreen(building.x + 0.5, building.y + 0.5)
            : isoToScreen(building.x, building.y);
        building.element.style.left = `${screenPos.x - CELL_SIZE / 2}px`;
        building.element.style.top = `${screenPos.y - CELL_SIZE * 0.67}px`;
        building.element.style.zIndex = 100 + building.x + building.y + (is2x2 ? 2 : 0);
    }

    function moveBuildingLocally(building, x, y) {
        setBuildingGridOccupation(building, false);
        building.x = x;
        building.y = y;
        setBuildingGridOccupation(building, true);
        updateBuildingElementPosition(building);
    }

    async function updateBuildingPositionInDB(building) {
        const userId = requireCurrentUserId();
        const { error } = await supabase
            .from('buildings')
            .update({
                x: building.x,
                y: building.y,
                hp: building.hp
            })
            .eq('id', building.id)
            .eq('user_id', userId);

        if (error) {
            console.error(`Failed to update position for building ${building.id}.`, error);
        }
    }


    async function fetchVillagersFromDB() {
        const userId = requireCurrentUserId();
        const { data: villagers, error } = await supabase.from('villagers')
            .select('*')
            .eq('user_id', userId);

        if (error) {
            console.error("Error fetching villagers:", error);
            return;
        }

        if (villagers && villagers.length > 0) {
            for (const v of villagers) {
                await spawnVillager(v);
            }
        } else {
            if (!gameState.isVillagerSyncLeader) {
                console.log('Follower client: waiting for leader to create villagers.');
                return;
            }
            // If DB is empty, spawn initial villagers
            console.log("No villagers found in DB, spawning new ones.");
            for (let i = 0; i < 6; i++) {
                await spawnVillager(); // This will create new ones and insert them
            }
        }
    }

    function addBuilding(type, x, y, id = null, hp = null, productionReady = false, storageValue = 0, updatedAt = null) {
        if (id && gameState.buildings.some(b => b.id === id)) return;

        let newBuilding;
        switch (type) {
            case 'TOWN_HALL': newBuilding = new TownHall(x, y); break;
            case 'DEFENSE_TOWER': newBuilding = new DefenseTower(x, y); break;
            case 'GOLD_MINE': newBuilding = new GoldMine(x, y); break;
            case 'CAMPFIRE': newBuilding = new Campfire(x, y); break;
            case 'BARRACKS': newBuilding = new Barracks(x, y); break;
            case 'FOOD_MARKET': newBuilding = new FoodMarket(x, y); break;
            case 'VILLAGER_HOUSE': newBuilding = new VillagerHouse(x, y); break;
            default: return null;
        }

        if (id) newBuilding.id = id;
        if (hp) newBuilding.hp = hp;

        // Place on grid and add to state immediately so DOM elements exist for indicators
        gameState.buildings.push(newBuilding);
        placeBuildingOnGrid(newBuilding);

        // Initialize production state from DB
        if (type === 'GOLD_MINE') {
            if (productionReady) {
                newBuilding.hasCoin = true;
                newBuilding.coinValue = storageValue || 5;
                newBuilding.createCoinElement();
                newBuilding.productionTimer = 0;
            } else if (updatedAt) {
                const elapsed = Date.now() - new Date(updatedAt).getTime();
                const remaining = newBuilding.productionTime - elapsed;
                newBuilding.productionTimer = remaining > 0 ? remaining : 0;
            } else {
                newBuilding.productionTimer = newBuilding.productionTime;
            }
        }

        if (type === 'FOOD_MARKET') {
            if (productionReady) {
                newBuilding.hasElixir = true;
                newBuilding.elixirValue = storageValue || 5;
                newBuilding.createElixirElement();
                newBuilding.productionTimer = 0;
            } else if (updatedAt) {
                const elapsed = Date.now() - new Date(updatedAt).getTime();
                const remaining = newBuilding.productionTime - elapsed;
                newBuilding.productionTimer = remaining > 0 ? remaining : 0;
            } else {
                newBuilding.productionTimer = newBuilding.productionTime;
            }
        }

        if (type === 'TOWN_HALL') {
            gameState.townHall = newBuilding;
        }

        return newBuilding;
    }

    function setupRealtime() {
        const userId = requireCurrentUserId();
        const villagerChannel = supabase.channel(`villagers-channel-${userId}`);

        villagerChannel.on('postgres_changes', { event: '*', schema: 'public', table: 'villagers', filter: `user_id=eq.${userId}` }, payload => {
            const updatedData = payload.new;
            if (!updatedData) return; // Can happen on DELETE events
            if (updatedData.user_id !== userId) return;
            if (payload.eventType !== 'INSERT') return;
            // Followers use motion broadcast for smooth sync; avoid DB realtime snapping jitter.


            const localVillager = gameState.villagers.find(v => v.id === updatedData.id);

            if (localVillager) {
                const hasRemotePos = Number.isFinite(updatedData.x) && Number.isFinite(updatedData.y);
                if (hasRemotePos && (localVillager.x !== updatedData.x || localVillager.y !== updatedData.y)) {
                    localVillager.x = updatedData.x;
                    localVillager.y = updatedData.y;
                    const syncedPos = isoToScreen(updatedData.x, updatedData.y);
                    localVillager.pixelX = syncedPos.x;
                    localVillager.pixelY = syncedPos.y;
                }

                const remoteDestX = updatedData.final_dest_x;
                const remoteDestY = updatedData.final_dest_y;
                const hasRemoteFinalDest = Number.isFinite(remoteDestX) && Number.isFinite(remoteDestY);

                // If remote has a new destination that we don't have, we need to adopt it.
                if (hasRemoteFinalDest && (localVillager.finalDestX !== remoteDestX || localVillager.finalDestY !== remoteDestY)) {
                    localVillager.finalDestX = remoteDestX;
                    localVillager.finalDestY = remoteDestY;

                    const path = localVillager.findPath(remoteDestX, remoteDestY);
                    if (path) {
                        localVillager.path = path;
                        if (path.length > 0) {
                            const next = path.shift();
                            localVillager.setTarget(next.x, next.y); // This also sets state to MOVING
                        }
                    }
                }

                // Always sync the immediate state and target for visual smoothness
                if (Number.isFinite(updatedData.target_x)) {
                    localVillager.targetX = updatedData.target_x;
                }
                if (Number.isFinite(updatedData.target_y)) {
                    localVillager.targetY = updatedData.target_y;
                }
                if (typeof updatedData.state === 'string' && updatedData.state.length > 0) {
                    localVillager.state = updatedData.state;
                }
                if (updatedData.role) localVillager.role = updatedData.role;

                // Sync visual state based on the now-updated local state
                if (localVillager.state === 'IN_HOUSE') {
                    localVillager.enterVillagerHouse(false);
                } else if (localVillager.element) {
                    localVillager.element.style.display = '';
                    localVillager.element.style.left = `${localVillager.pixelX - 12}px`;
                    localVillager.element.style.top = `${localVillager.pixelY - 20}px`;
                    localVillager.element.style.zIndex = Math.floor(localVillager.y + localVillager.x + 100);
                    if (['MOVING', 'MOVING_TO_WORK', 'RETURNING_HOME'].includes(localVillager.state)) {
                        localVillager.element.classList.add('walking');
                    } else {
                        localVillager.element.classList.remove('walking');
                    }
                }
            } else if (payload.eventType === 'INSERT') {
                // A new villager was added from another client, let's spawn it here.
                spawnVillager(updatedData);
            }
        }).subscribe((status) => {
            if (status === 'SUBSCRIBED') console.log('Realtime channel for villagers is live.');
        });

        const buildingChannel = supabase.channel(`buildings-channel-${userId}`);
        buildingChannel.on('postgres_changes',
            { event: '*', schema: 'public', table: 'buildings', filter: `user_id=eq.${userId}` },
            payload => {
                if (payload.eventType === 'DELETE') return;
                const newBuildingData = payload.new;
                if (!newBuildingData) return;
                if (newBuildingData.user_id !== userId) return;

                const localBuilding = gameState.buildings.find(b => b.id === newBuildingData.id);
                if (!localBuilding) {
                    addBuilding(newBuildingData.type, newBuildingData.x, newBuildingData.y, newBuildingData.id, newBuildingData.hp, newBuildingData.production_ready, newBuildingData.storage_value, newBuildingData.updated_at);
                    return;
                }

                if (localBuilding.x !== newBuildingData.x || localBuilding.y !== newBuildingData.y) {
                    moveBuildingLocally(localBuilding, newBuildingData.x, newBuildingData.y);
                }
                if (typeof newBuildingData.hp === 'number') {
                    localBuilding.hp = newBuildingData.hp;
                }

                // Sync Gold Mine Production
                if (localBuilding instanceof GoldMine) {
                    if (newBuildingData.production_ready !== undefined) {
                        const serverSaysReady = newBuildingData.production_ready;
                        
                        if (serverSaysReady) {
                            localBuilding.pendingProductionSync = false;
                            if (!localBuilding.hasCoin) {
                                localBuilding.hasCoin = true;
                                localBuilding.coinValue = newBuildingData.storage_value || 5;
                                localBuilding.createCoinElement();
                                localBuilding.productionTimer = 0;
                            }
                        } else if (localBuilding.hasCoin && !localBuilding.pendingProductionSync) {
                            // Only remove if we are not waiting for sync
                            if (localBuilding.coinElement) localBuilding.coinElement.remove();
                            localBuilding.coinElement = null;
                            localBuilding.productionTimer = localBuilding.productionTime;
                            localBuilding.hasCoin = false;
                        }
                    }
                }

                // Sync Food Market Production
                if (localBuilding instanceof FoodMarket) {
                    if (newBuildingData.production_ready !== undefined) {
                        const serverSaysReady = newBuildingData.production_ready;
                        
                        if (serverSaysReady) {
                            localBuilding.pendingProductionSync = false;
                            if (!localBuilding.hasElixir) {
                                localBuilding.hasElixir = true;
                                localBuilding.elixirValue = newBuildingData.storage_value || 5;
                                localBuilding.createElixirElement();
                                localBuilding.productionTimer = 0;
                            }
                        } else if (localBuilding.hasElixir && !localBuilding.pendingProductionSync) {
                            if (localBuilding.elixirElement) localBuilding.elixirElement.remove();
                            localBuilding.elixirElement = null;
                            localBuilding.productionTimer = localBuilding.productionTime;
                            localBuilding.hasElixir = false;
                        }
                    }
                }
            }
        ).subscribe((status) => {
            if (status === 'SUBSCRIBED') console.log('Realtime channel for buildings is live.');
        });
    }

    function handleDragMove(clientX, clientY) {
        const rect = gameGridEl.getBoundingClientRect();
        const mouseX = clientX - rect.left;
        const mouseY = clientY - rect.top;

        gameState.draggedBuilding.element.style.left = `${mouseX - CELL_SIZE / 2}px`;
        gameState.draggedBuilding.element.style.top = `${mouseY - CELL_SIZE / 2}px`;
    }

    function handleDragEnd(clientX, clientY) {
        const draggedBuilding = gameState.draggedBuilding;
        const rect = gameGridEl.getBoundingClientRect();
        const mouseX = clientX - rect.left;
        const mouseY = clientY - rect.top;
        const gridPos = screenToIso(mouseX, mouseY);
        const { x, y } = gridPos;
        const is2x2 = draggedBuilding.type === 'TOWN_HALL' || draggedBuilding.type === 'CAMPFIRE';

        let valid = false;
        if (is2x2) {
            if (x >= 0 && x < GRID_SIZE - 1 && y >= 0 && y < GRID_SIZE - 1) {
                valid = true;
                const offsets = [[0,0], [1,0], [0,1], [1,1]];
                for (const [dx, dy] of offsets) {
                    const cell = gameState.grid[y + dy][x + dx];
                    if (cell && cell !== draggedBuilding) valid = false;
                }
            }
        } else {
            if (x >= 0 && x < GRID_SIZE && y >= 0 && y < GRID_SIZE) {
                if (!gameState.grid[y][x] || gameState.grid[y][x] === draggedBuilding) {
                    valid = true;
                }
            }
        }
        if (valid) {
            const oldX = draggedBuilding.x;
            const oldY = draggedBuilding.y;
            moveBuildingLocally(draggedBuilding, x, y);
            if (oldX !== x || oldY !== y) {
                updateBuildingPositionInDB(draggedBuilding);
            }
        } else {
            updateBuildingElementPosition(draggedBuilding);
        }

        draggedBuilding.element.style.zIndex = 100 + draggedBuilding.x + draggedBuilding.y + (is2x2 ? 2 : 0);
        const dragHandle = draggedBuilding.element.querySelector('.drag-handle');
        if (dragHandle) {
            dragHandle.style.cursor = 'grab';
        }

        gameState.isDragging = false;
        gameState.draggedBuilding = null;
        suppressNextGridClick = true;
    }

    document.addEventListener('mousemove', (e) => {
        if (!gameState.isDragging || !gameState.draggedBuilding) return;
        e.preventDefault();
        handleDragMove(e.clientX, e.clientY);
    });

    document.addEventListener('touchmove', (e) => {
        if (!gameState.isDragging || !gameState.draggedBuilding) return;
        e.preventDefault();
        handleDragMove(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: false });

    document.addEventListener('mouseup', (e) => {
        if (!gameState.isDragging || !gameState.draggedBuilding) return;
        handleDragEnd(e.clientX, e.clientY);
    });

    document.addEventListener('touchend', (e) => {
        if (!gameState.isDragging || !gameState.draggedBuilding) return;
        handleDragEnd(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
    });

    bootWithAuth();
});

/* Add this to your script.js to initialize resources */
gameState.resources = {
    gold: 1000, elixir: 500
};

// --- 6. Disable zoom ---
document.addEventListener('keydown', function(event) {
    if (event.ctrlKey && (event.key === '+' || event.key === '-' || event.key === '=')) {
        event.preventDefault();
    }
});

document.addEventListener('wheel', function(event) {
    if (event.ctrlKey) {
        event.preventDefault();

    }
}, { passive: false });
