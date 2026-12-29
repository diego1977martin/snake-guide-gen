// Core Game Logic and State Management for Snake Puzzle Deluxe

class SnakePuzzleGame {
    constructor() {
        this.currentLevelIndex = 0;
        this.currentLevel = null;
        this.snake = [];
        this.prevSnake = [];
        this.dir = { x: 1, y: 0 };
        this.queuedDir = null;
        this.fruits = [];
        this.keys = [];
        this.blocks = [];
        this.moves = 0;
        this.grassMoves = 0;
        this._marsVisited = new Set();
        this.maxMoves = 20;
        this.remainingMoves = 20;
        this._portalStraightDir = null; // tras salir de un portal: primer paso derecho obligatorio
        this.history = [];
        this.isGameOver = false;
        this.isLevelWon = false;
        this._winSoundPlayed = false;
        this.isAnimating = false;
        this.isBurrowing = false;
        this.isBalloonFlying = false;
        this.balloonFlight = null;
        this.balloonFlightProgress = 0;
        this.usedBalloons = new Set();
        this.isEnteringPortal = false;
        this.isDancing = false;
        this.danceStartTime = 0;
        this.animStartTime = 0;
        this.animDuration = 180; // ms per step (fluido y elástico)
        this.hintActive = false;
        this.hint = null;

        // Save progress in localStorage
        this.progress = this.loadProgress();
        this.difficulty = this.loadDifficulty();

        // Event callbacks for UI
        this.onStateChange = null;
        this.onLevelWin = null;
        this.onGameOver = null;
    }

    loadProgress() {
        const empty = { unlockedLevel: 1, levelStars: {}, bestMoves: {}, lastLevelIndex: 0 };
        try {
            const data = localStorage.getItem('snake_puzzle_progress_v2');
            if (data) {
                const parsed = JSON.parse(data);
                if (parsed && typeof parsed === 'object') {
                    // Los guardados antiguos pueden no tener todas las colecciones
                    return {
                        unlockedLevel: Math.max(1, parseInt(parsed.unlockedLevel, 10) || 1),
                        levelStars: (parsed.levelStars && typeof parsed.levelStars === 'object') ? parsed.levelStars : {},
                        bestMoves: (parsed.bestMoves && typeof parsed.bestMoves === 'object') ? parsed.bestMoves : {},
                        lastLevelIndex: Math.max(0, parseInt(parsed.lastLevelIndex, 10) || 0)
                    };
                }
            }
        } catch (e) {
            console.error('Error loading progress:', e);
        }
        return empty;
    }

    saveProgress() {
        try {
            localStorage.setItem('snake_puzzle_progress_v2', JSON.stringify(this.progress));
        } catch (e) {
            console.error('Error saving progress:', e);
        }
    }

    saveMidState() {
        try {
            const snap = this.history[this.history.length - 1];
            if (!snap) return;
            localStorage.setItem('snake_puzzle_midstate_v2', JSON.stringify({ levelIndex: this.currentLevelIndex, snapshot: snap }));
        } catch (e) { /* sin almacenamiento: la partida sigue en memoria */ }
    }

    clearMidState() {
        try { localStorage.removeItem('snake_puzzle_midstate_v2'); } catch (e) { }
    }

    restoreMidState(levelIndex) {
        let data = null;
        try { data = JSON.parse(localStorage.getItem('snake_puzzle_midstate_v2') || 'null'); } catch (e) { return; }
        if (!data || data.levelIndex !== levelIndex || !data.snapshot || !Array.isArray(data.snapshot.snake) || !data.snapshot.snake.length) return;
        const s2 = data.snapshot;
        if (s2.isLevelWon || s2.isGameOver) { this.clearMidState(); return; }
        this.snake = s2.snake.map(p => ({ x: p.x, y: p.y, z: p.z !== undefined ? p.z : 1 }));
        this.prevSnake = this.snake.map(p => ({ ...p }));
        this.dir = { ...(s2.dir || { x: 1, y: 0 }) };
        this.fruits = (s2.fruits || []).map(f => ({ ...f }));
        if (s2.mushrooms) this.mushrooms = s2.mushrooms.map(m => ({ ...m }));
        this.keys = (s2.keys || []).map(k => ({ ...k }));
        this.blocks = (s2.blocks || []).map(b => ({ ...b, prevPos: { x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1 } }));
        if (s2.switches) this.switches = s2.switches.map(x => ({ ...x }));
        if (s2.cracked) this.cracked = s2.cracked.map(c => ({ ...c }));
        this.crumbleBroken = new Set(s2.crumbleBroken || []);
        this.moves = s2.moves || 0;
        this.grassMoves = s2.grassMoves || 0;
        this._marsVisited = new Set(s2.marsVisited || []);
        if (Array.isArray(s2.tGateRots)) this.tGateRots = s2.tGateRots.slice();
        this.usedBalloons = new Set(s2.usedBalloons || []);
        this.remainingMoves = Math.max(0, this.maxMoves - (this.grassMoves || 0));
        this.queuedDir = null;
        const restoredSnap = JSON.parse(JSON.stringify(s2));
        const initialSnap = this.history && this.history.length ? this.history[0] : null;
        this.history = (initialSnap && (s2.moves || 0) > 0) ? [initialSnap, restoredSnap] : [restoredSnap];
    }

    loadDifficulty() {
        try {
            const d = localStorage.getItem('snake_puzzle_difficulty_v1');
            if (d === 'facil' || d === 'medio' || d === 'dificil') return d;
        } catch (e) { /* sin almacenamiento */ }
        return 'dificil';
    }

    setDifficulty(mode) {
        if (mode !== 'facil' && mode !== 'medio' && mode !== 'dificil') return;
        const changed = this.difficulty !== mode;
        this.difficulty = mode;
        try { localStorage.setItem('snake_puzzle_difficulty_v1', mode); } catch (e) { /* sin almacenamiento */ }
        if (this.currentLevel) {
            if (changed && typeof window !== 'undefined' && window.renderer) {
                window.renderer.cachedLevelId = null;
            }
            this.loadLevel(this.currentLevelIndex);
        }
    }

    adaptLevelForDifficulty(rawLevel, mode) {
        const lvl = JSON.parse(JSON.stringify(rawLevel));
        const m = mode || this.difficulty || 'dificil';
        if (m === 'dificil') return lvl;

        const zOf = (o) => (o && o.z !== undefined ? o.z : 1);

        // Helper: limitar elementos por piso conservando siempre la mecánica presente en ese piso
        const capPerFloor = (arr, limitByFloor) => {
            if (!Array.isArray(arr)) return arr;
            const counts = {};
            return arr.filter(it => {
                const z = zOf(it);
                const lim = limitByFloor[z];
                if (lim === undefined) return true;
                counts[z] = (counts[z] || 0) + 1;
                return counts[z] <= lim;
            });
        };

        // Helper: si se reducen compuertas L, mantener siempre los interruptores de las que quedan
        const trimLGates = (maxGates) => {
            if (!Array.isArray(lvl.lGates) || lvl.lGates.length <= maxGates) return false;
            lvl.lGates = lvl.lGates.slice(0, maxGates);
            const keepSw = new Set(lvl.lGates.map(g => g.switchId).filter(Boolean));
            if (Array.isArray(lvl.switches)) {
                lvl.switches = lvl.switches.filter(s => zOf(s) !== 4 || !s.toggle || keepSw.has(s.id));
            }
            return true;
        };

        // Helper: reducir cajas Sokoban por piso sin dejar nunca el piso sin cajas
        // (conserva la mecánica, pero con menos cajas encadenadas). No toca pisos con
        // switchDoors que requieran varias cajas simultáneas.
        const trimBlocksSafely = (maxPerFloor) => {
            if (!Array.isArray(lvl.blocks) || !lvl.blocks.length) return false;
            const sdCountByZ = {};
            for (const sw of (lvl.switches || [])) {
                if (!sw.toggle && (lvl.switchDoors || []).some(d => (d.switchId || d.id) === sw.id)) {
                    const sz = zOf(sw);
                    sdCountByZ[sz] = (sdCountByZ[sz] || 0) + 1;
                }
            }
            const kept = [];
            const countByZ = {};
            let changed = false;
            for (const b of lvl.blocks) {
                const bz = zOf(b);
                const minNeeded = Math.max(1, sdCountByZ[bz] || 0);
                const lim = Math.max(minNeeded, maxPerFloor);
                countByZ[bz] = (countByZ[bz] || 0) + 1;
                if (countByZ[bz] <= lim) kept.push(b);
                else changed = true;
            }
            lvl.blocks = kept;
            return changed;
        };

        if (m === 'medio') {
            // Modo Medio: TODAS las mecánicas activas y TODAS las compuertas L de la Luna
            // (con 1 sola L la Luna quedaba demasiado fácil). Suaviza cajas, frutas y da más movimientos.
            let simplified = false;
            if (trimBlocksSafely(3)) simplified = true;
            if (Array.isArray(lvl.fruits)) {
                const before = lvl.fruits.length;
                lvl.fruits = capPerFloor(lvl.fruits, { 0: 3, 1: 4, 2: 3, 3: 3, 4: 3 });
                if (lvl.fruits.length !== before) simplified = true;
            }
            if (simplified && lvl.par && typeof lvl.maxMoves === 'number') {
                lvl.maxMoves = Math.max(lvl.par + 6, Math.round(lvl.maxMoves * 1.1));
            }
            return lvl;
        }

        // Modo Fácil: TODAS las mecánicas activas y TODAS las compuertas L de la Luna
        // para que siga siendo un puzzle real. Baja cajas y frutas, y da movimientos ilimitados (∞)
        // + deshacer automático en pasos mortales. Conserva el par real para que las 3⭐
        // sigan siendo siempre alcanzables incluso si el camino óptimo no se acortó.
        trimBlocksSafely(2);
        if (Array.isArray(lvl.fruits)) {
            lvl.fruits = capPerFloor(lvl.fruits, { 0: 2, 1: 2, 2: 2, 3: 2, 4: 2 });
        }
        return lvl;
    }

    getDifficultyLabel(mode) {
        const m = mode || this.difficulty || 'dificil';
        if (m === 'facil') return 'Modo Fácil';
        if (m === 'medio') return 'Modo Medio';
        return 'Modo Difícil';
    }

    getMaxMoves() {
        if (!this.currentLevel) return 20;
        // Modo Fácil: sin límite de movimientos
        if (this.difficulty === 'facil') return Infinity;
        // Piso que se cae: sin limite de movimientos (cuenta el camino
        // disenado completo, no un presupuesto de pasos).
        if (this.currentLevel.crumble && this.currentLevel.crumble.length) return Infinity;
        const par = this.currentLevel.par || 10;
        let baseMax;
        if (typeof this.currentLevel.maxMoves === 'number' && this.currentLevel.maxMoves > 0) {
            baseMax = this.currentLevel.maxMoves;
        } else {
            const extra = Math.max(3, Math.ceil(par * 0.25));
            baseMax = par + extra;
        }
        if (this.difficulty === 'medio') {
            // Medio más amable: el par y las estrellas no cambian, pero el
            // juego perdona muchos más pasos antes de perder.
            return baseMax + Math.max(15, Math.ceil(par * 0.60));
        }
        return baseMax;
    }

    loadLevel(levelIndex) {
        if (levelIndex < 0 || levelIndex >= window.LEVELS.length) {
            levelIndex = 0;
        }
        this.currentLevelIndex = levelIndex;
        const levelData = window.LEVELS[levelIndex];
        this.currentLevel = this.adaptLevelForDifficulty(levelData, this.difficulty);

        // Normalize 3D floor coordinates (defaults to floor 1: Superficie)
        this.snake = this.currentLevel.snake.map(p => ({
            x: p.x,
            y: p.y,
            z: p.z !== undefined ? p.z : 1
        }));
        this.prevSnake = this.snake.map(p => ({ ...p }));

        // Natural direction always aligns straight from neck to head (never crooked!)
        if (this.snake.length > 1) {
            this.dir = { x: this.snake[0].x - this.snake[1].x, y: this.snake[0].y - this.snake[1].y };
        } else {
            this.dir = { ...this.currentLevel.dir };
        }
        this.queuedDir = null;

        this.fruits = (this.currentLevel.fruits || []).map(f => ({ ...f, z: f.z !== undefined ? f.z : 1, collected: false }));
        this.mushrooms = (this.currentLevel.mushrooms || []).map(m => ({ ...m, z: m.z !== undefined ? m.z : 1, collected: false }));
        this.keys = (this.currentLevel.keys || []).map(k => ({ ...k, z: k.z !== undefined ? k.z : 1, collected: false }));
        this.blocks = (this.currentLevel.blocks || []).map(b => ({
            ...b,
            z: b.z !== undefined ? b.z : 1,
            prevPos: { x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1 }
        }));
        this.switches = (this.currentLevel.switches || []).map(s => ({ ...s, z: s.z !== undefined ? s.z : 1, activated: false }));
        this.cracked = (this.currentLevel.cracked || []).map(c => ({ ...c, z: c.z !== undefined ? c.z : 1, broken: false, stepped: false }));
        this.crumbleBroken = new Set();
        this.isCrumbleFalling = false;
        this._crumbleDeathPending = false;
        this._subterraneanCheckpoint = null;
        this._floor3Checkpoint = null;
        this._moonCheckpoint = null;
        this.tGateRots = Array.isArray(this.currentLevel.tGates)
            ? this.currentLevel.tGates.map(g => (g.init || 0) & 3)
            : [];

        this.moves = 0;
        this.grassMoves = 0;
        this._marsVisited = new Set();
        this.maxMoves = this.getMaxMoves();
        this.remainingMoves = this.maxMoves;
        this.history = [];
        this.isGameOver = false;
        this.isLevelWon = false;
        this._winSoundPlayed = false;
        this.isAnimating = false;
        this.isBurrowing = false;
        this.isBalloonFlying = false;
        this.balloonFlight = null;
        this.balloonFlightProgress = 0;
        this.usedBalloons = new Set();
        this.hasBurrowed = false;
        this.winDir = null;
        this.lastPortal = null;
        this._portalStraightDir = null;
        this.isEnteringPortal = false;
        this.isDancing = false;
        this.danceStartTime = 0;
        this.burrowStartTime = 0;
        this.burrowDuration = 1000;
        this.portalOpenedSoundPlayed = false;
        this.hintActive = false;
        this.hint = null;
        this._hintToken = (this._hintToken || 0) + 1;

        this.saveSnapshot();
        this.progress.lastLevelIndex = this.currentLevelIndex;
        this.saveProgress();
        // La partida a medias solo se restaura en la primera carga tras un
        // interruptor de opciones (gfx/outline recarga la página);
        // toda carga explicita (reinicio, selector, siguiente nivel) es fresca.
        if (!this._midRestoreTried) {
            this._midRestoreTried = true;
            try {
                const qs = (typeof window !== 'undefined' && window.location && window.location.search) || '';
                if (qs.includes('outline=') || qs.includes('gfx=')) this.restoreMidState(levelIndex);
            } catch (e) { }
        }

        if (this.onStateChange) this.onStateChange();
    }

    _makeSnapshot() {
        return {
            snake: this.snake.map(p => ({ x: p.x, y: p.y, z: p.z !== undefined ? p.z : 1 })),
            dir: { ...this.dir },
            fruits: this.fruits.map(f => ({ ...f })),
            mushrooms: (this.mushrooms || []).map(m => ({ ...m })),
            keys: this.keys.map(k => ({ ...k })),
            blocks: this.blocks.map(b => ({ ...b, prevPos: { x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1 } })),
            switches: (this.switches || []).map(s => ({ ...s })),
            tGateRots: (this.tGateRots || []).slice(),
            cracked: (this.cracked || []).map(c => ({ ...c })),
            crumbleBroken: this.crumbleBroken ? [...this.crumbleBroken] : [],
            usedBalloons: this.usedBalloons ? [...this.usedBalloons] : [],
            moves: this.moves,
            grassMoves: this.grassMoves || 0,
            marsVisited: this._marsVisited ? [...this._marsVisited] : [],
            portalStraightDir: this._portalStraightDir ? { ...this._portalStraightDir } : null,
            isGameOver: this.isGameOver,
            isLevelWon: this.isLevelWon
        };
    }

    saveSnapshot() {
        this.history.push(this._makeSnapshot());
    }

    _restoreCheckpoint(cp, reasonToast) {
        const prev = cp.snap;
        this.snake = prev.snake.map(p => ({ x: p.x, y: p.y, z: p.z !== undefined ? p.z : 1 }));
        this.prevSnake = this.snake.map(p => ({ ...p }));
        this.dir = { ...prev.dir };
        this.fruits = prev.fruits.map(f => ({ ...f }));
        if (prev.mushrooms) this.mushrooms = prev.mushrooms.map(m => ({ ...m }));
        this.keys = prev.keys.map(k => ({ ...k }));
        this.blocks = prev.blocks.map(b => ({ ...b, prevPos: { x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1 } }));
        if (prev.switches) this.switches = prev.switches.map(s => ({ ...s }));
        if (Array.isArray(prev.tGateRots)) this.tGateRots = prev.tGateRots.slice();
        if (prev.cracked) this.cracked = prev.cracked.map(c => ({ ...c }));
        this.crumbleBroken = new Set(prev.crumbleBroken || []);
        this.usedBalloons = new Set(prev.usedBalloons || []);
        this.moves = prev.moves;
        this.grassMoves = prev.grassMoves || 0;
        this._marsVisited = new Set(prev.marsVisited || []);
        this.isGameOver = false;
        this.isAnimating = false;
        this.isBalloonFlying = false;
        this.balloonFlight = null;
        this._portalStraightDir = prev.portalStraightDir ? { ...prev.portalStraightDir } : null;
        this.queuedDir = null;
        this.maxMoves = this.getMaxMoves();
        this.remainingMoves = Math.max(0, this.maxMoves - (this.grassMoves || 0));
        if (this.history.length > cp.historyLen) this.history.length = cp.historyLen;
        if (window.soundCtrl) window.soundCtrl.playDie();
        if (window.renderer) {
            window.renderer.triggerShake(10);
            window.renderer.animProgress = 1;
            window.renderer.rawAnimProgress = 1;
        }
        this.saveMidState();
        if (this.hintActive) this.updateHint();
        if (this.hintActive) this.hint = null;
        if (reasonToast && this.onCheckpointRestore) this.onCheckpointRestore(reasonToast);
        if (this.onStateChange) this.onStateChange();
    }

    undo() {
        if (this.history.length <= 1) return false;
        if (this.isBalloonFlying) {
            this.isBalloonFlying = false;
            this.balloonFlight = null;
            this.isAnimating = false;
        } else if (this.isAnimating) {
            return false;
        }
        // Pop current
        this.history.pop();
        const prev = this.history[this.history.length - 1];

        this.snake = prev.snake.map(p => ({ x: p.x, y: p.y, z: p.z !== undefined ? p.z : 1 }));
        this.prevSnake = this.snake.map(p => ({ ...p }));
        this.dir = { ...prev.dir };
        this.fruits = prev.fruits.map(f => ({ ...f }));
        if (prev.mushrooms) this.mushrooms = prev.mushrooms.map(m => ({ ...m }));
        this.keys = prev.keys.map(k => ({ ...k }));
        this.blocks = prev.blocks.map(b => ({ ...b, prevPos: { x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1 } }));
        if (prev.switches) this.switches = prev.switches.map(s => ({ ...s }));
        if (Array.isArray(prev.tGateRots)) this.tGateRots = prev.tGateRots.slice();
        if (prev.cracked) this.cracked = prev.cracked.map(c => ({ ...c }));
        this.crumbleBroken = new Set(prev.crumbleBroken || []);
        this.usedBalloons = new Set(prev.usedBalloons || []);
        this.isCrumbleFalling = false;
        this._crumbleDeathPending = false;
        this.moves = prev.moves;
        this.grassMoves = prev.grassMoves || 0;
        this._marsVisited = new Set(prev.marsVisited || []);
        this.isGameOver = false; // Reset game over state so player can immediately explore another route!
        this._portalStraightDir = prev.portalStraightDir ? { ...prev.portalStraightDir } : null;
        this.isLevelWon = prev.isLevelWon;
        this.queuedDir = null;
        this.maxMoves = this.getMaxMoves();
        this.remainingMoves = Math.max(0, this.maxMoves - (this.grassMoves || 0));

        if (this.hintActive) {
            this.updateHint();
        } else {
            this.hint = null;
        }

        if (window.soundCtrl) window.soundCtrl.playUndo();
        this.saveMidState();
        if (this.onStateChange) this.onStateChange();
        return true;
    }

    restart() {
        this.clearMidState();
        this.loadLevel(this.currentLevelIndex);
        if (window.soundCtrl) window.soundCtrl.playUndo();
    }

    setDirection(newDir) {
        if (this.isGameOver || this.isLevelWon || this.isBurrowing || this.isDancing || this.isBalloonFlying || this.isCrumbleFalling) return;

        // Prevent moving backwards directly into the neck segment on the same plane
        if (this.snake.length > 1) {
            const head = this.snake[0];
            const neck = this.snake[1];
            const headZ = head.z !== undefined ? head.z : 1;
            const neckZ = neck.z !== undefined ? neck.z : 1;
            if (head.x + newDir.x === neck.x && head.y + newDir.y === neck.y && headZ === neckZ) {
                if (this.isAnimating) this._pendingReverseUndo = true;
                else this.undo();
                return;
            }
        }

        if (this.isAnimating) {
            this.queuedDir = newDir;
        } else {
            // Recien salido de un portal: el primer paso es derecho (la
            // salida no deja girar en la casilla de llegada; recien
            // avanzado ese paso, el giro queda libre).
            if (this._portalStraightDir) {
                const sdP = this._portalStraightDir;
                if (!(newDir.x === sdP.x && newDir.y === sdP.y)) {
                    // El giro se rechaza y la regla SIGUE activa, sin excepcion
                    // por paredes: el aro parado siempre sale en su direccion.
                    // La direccion no cambia con el intento (si cambiara, la
                    // camara giraria y el mismo boton remapearia al derecho).
                    const oldDirP = { x: this.dir.x, y: this.dir.y };
                    this.dir = newDir;
                    this.blockedMove();
                    this.dir = oldDirP;
                    return;
                }
                this.dir = newDir;
                this.step();
                // Solo se libera si el paso derecho avanzo de verdad: si
                // choco contra una pared/borde, la regla sigue activa.
                if (this._portalStraightDir === sdP && this.snake[0]) {
                    const hh = this.snake[0];
                    const moved = !(hh.x === sdP.cx && hh.y === sdP.cy && (hh.z !== undefined ? hh.z : 1) === sdP.cz);
                    if (moved || this.isBalloonFlying) {
                        this._portalStraightDir = null;
                        if (this.hintActive) {
                            this.updateHint();
                            if (this.onStateChange) this.onStateChange();
                        }
                    }
                }
                return;
            }
            this.dir = newDir;
            this.step();
        }
    }

    step() {
        if (this.isGameOver || this.isLevelWon || this.isAnimating) return;

        const head = this.snake[0];
        const curZ = head.z !== undefined ? head.z : 1;
        let nextX = head.x + this.dir.x;
        let nextY = head.y + this.dir.y;
        let nextZ = curZ;
        let ateEntryFruit = false;
        let viaRamp = false;
        let viaHole = false;
        let viaCrumble = false;
        const lvl = this.currentLevel;

        // 1. Check Ramps & Multidirectional Vertical Holes/Wells
        if (lvl.ramps) {
            for (const r of lvl.ramps) {
                if (head.x === r.x1 && head.y === r.y1 && curZ === r.z1 && nextX === r.x2 && nextY === r.y2) {
                    viaRamp = true;
                    nextZ = r.z2;
                    // Rampa de piso: sin regla de paso derecho (excepcion de
                    // salida apoyada en el piso; solo el aro parado la impone).
                    break;
                } else if (head.x === r.x2 && head.y === r.y2 && curZ === r.z2 && nextX === r.x1 && nextY === r.y1) {
                    viaRamp = true;
                    nextZ = r.z1;
                    // Rampa de piso: sin regla de paso derecho (excepcion de
                    // salida apoyada en el piso; solo el aro parado la impone).
                    break;
                }

                // Pozos verticales reales cripta (z=0) <-> superficie (z=1):
                // solo cuando la rampa ocupa la MISMA celda en ambos pisos. Las
                // escaleras de celda adyacente se resuelven arriba y no deben
                // teletransportar al gusano de piso.
                const isVerticalWell = r.x1 === r.x2 && r.y1 === r.y2;
                const isCryptHole = isVerticalWell &&
                    ((r.z1 === 0 && r.z2 === 1) || (r.z1 === 1 && r.z2 === 0));
                if (isCryptHole) {
                    const low = r.z1 === 0 ? { x: r.x1, y: r.y1 } : { x: r.x2, y: r.y2 };
                    const high = r.z1 === 1 ? { x: r.x1, y: r.y1 } : { x: r.x2, y: r.y2 };

                    // Entrar al agujero desde cualquier lado: se aparece en
                    // la MISMA casilla del otro piso, por el agujero. No hay
                    // salida diagonal desde el fondo segun el lado de acceso.
                    if ((nextX === high.x && nextY === high.y) || (nextX === low.x && nextY === low.y)) {
                        nextZ = curZ === 1 ? 0 : 1;
                        if (curZ === 0) viaHole = true;
                        // Hueco de piso: sin regla de paso derecho; al
                        // aterrizar se puede girar para cualquier lado.
                        if (window.soundCtrl && typeof window.soundCtrl.playIceSlide === 'function') {
                            window.soundCtrl.playIceSlide();
                        }
                        break;
                    }
                }
            }
        }

        // 2. Check Drop Holes & Wells (agujeros de caída)
        if (lvl.dropHoles) {
            const drop = lvl.dropHoles.find(dh => {
                const fz = dh.fromZ !== undefined ? dh.fromZ : (dh.z !== undefined ? dh.z : 1);
                const tz = dh.toZ !== undefined ? dh.toZ : 0;
                return dh.x === nextX && dh.y === nextY && (nextZ === fz || nextZ === tz);
            });
            if (drop) {
                const fz = drop.fromZ !== undefined ? drop.fromZ : (drop.z !== undefined ? drop.z : 1);
                const tz = drop.toZ !== undefined ? drop.toZ : 0;
                const entryZ = nextZ;
                nextZ = nextZ === fz ? tz : fz;
                if (entryZ === 0 && nextZ === 1) viaHole = true;
                // Hueco de piso: excepcion, sin regla de paso derecho en
                // ninguna de las dos direcciones (subir o bajar).
                // La fruta en la celda de entrada del pozo se come al pasar:
                // la cabeza cae al otro piso y nunca aterriza en esta celda.
                const entryFruit = (this.fruits || []).find(f => !f.collected && f.x === nextX && f.y === nextY && ((f.z !== undefined ? f.z : 1) === entryZ));
                if (entryFruit && entryZ !== nextZ) {
                    entryFruit.collected = true;
                    ateEntryFruit = true;
                    if (window.soundCtrl) window.soundCtrl.playEat();
                    if (window.renderer) {
                        if (typeof window.renderer.triggerEatBulge === 'function') window.renderer.triggerEatBulge();
                        else window.renderer.eatPulse = 1;
                    }
                }
                if (window.soundCtrl) window.soundCtrl.playPush();
                if (window.renderer) window.renderer.triggerShake(5);
            }
            // Sin salida diagonal desde el fondo del hueco: si estas en la
            // casilla del hueco bajo tierra, el paso siguiente es normal en
            // ese piso. Para subir hay que entrar al agujero desde una
            // casilla vecina (caso de arriba) y aparecer por el agujero.
        }

        // Piso que se cae en el sotano (invisible, de memoria): al pisar
        // una baldosa fragil bajo tierra, se cae al abismo arrastrando al
        // gusano tramo por tramo; la derrota se declara al terminar la
        // animacion de caida (en updateAnimation).
        if (lvl.crumble && curZ === 0 && nextZ === 0 && lvl.crumble.some(c => c.x === nextX && c.y === nextY)) {
            viaCrumble = true;
            if (!this.crumbleBroken) this.crumbleBroken = new Set();
            this.crumbleBroken.add(nextX + ',' + nextY);
            this.isCrumbleFalling = true;
            this._crumbleDeathPending = true;
            this._crumbleFallCell = { x: nextX, y: nextY };
            this._crumbleFallDir = { x: this.dir.x, y: this.dir.y };
            if (window.soundCtrl) {
                if (typeof window.soundCtrl.playCrumbleFall === 'function') window.soundCtrl.playCrumbleFall();
                else if (typeof window.soundCtrl.playDie === 'function') window.soundCtrl.playDie();
            }
            if (window.renderer) window.renderer.triggerShake(8);
        }

        // Colision lateral con la subida: de costado (izquierda/derecha) es
        // solido en el piso bajo; de frente se sube y desde atras se cruza
        // por debajo con el tobogan levantado (ver renderer).
        if (lvl.ramps && lvl.ramps.length) {
            for (const r of lvl.ramps) {
                const rz1 = r.z1 !== undefined ? r.z1 : 1, rz2 = r.z2 !== undefined ? r.z2 : 2;
                if (rz1 === rz2) continue;
                const low = rz1 < rz2 ? { x: r.x1, y: r.y1, z: rz1 } : { x: r.x2, y: r.y2, z: rz2 };
                const high = rz1 < rz2 ? { x: r.x2, y: r.y2, z: rz2 } : { x: r.x1, y: r.y1, z: rz1 };
                if (nextZ !== low.z || viaRamp) continue;
                const dotSide = this.dir.x * (high.x - low.x) + this.dir.y * (high.y - low.y);
                if (dotSide === 0 && nextX === low.x && nextY === low.y) {
                    this.blockedMove();
                    return;
                }
            }
        }

        // Rampas: bajar y subir siempre permitido desde los extremos (sin
        // alineacion); la cabeza gira y queda derecha con la rampa. Se
        // mantiene la colision lateral contra la subida al entrar al pie.

        // 3. Check Elevated Platforms / Bridges (Rejas / Barandillas perimetrales)
        // Si la serpiente se encuentra en la plataforma elevada (curZ === 2)
        // y NO está bajando por un tobogán/rampa ni cayendo por dropHole (nextZ === 2):
        if (curZ === 2 && nextZ === 2) {
            const hasWalkableElevated = (lvl.bridges && lvl.bridges.some(b => b.x === nextX && b.y === nextY)) ||
                (lvl.decks && lvl.decks.some(d => d.x === nextX && d.y === nextY && (d.z === undefined || d.z === 2)));
            const classMismatch = this._elevatedClass(head.x, head.y) !== this._elevatedClass(nextX, nextY);
            if (!hasWalkableElevated || classMismatch) {
                this.blockedMove();
                return; // Bloqueado por la reja/barandilla de la plataforma elevada
            }
        }
        // 3b. Check Upper Scaffold (z === 3, andamio alto sobre los arboles)
        if (curZ === 3 && nextZ === 3 && !this.isScaffoldWalkable(nextX, nextY)) {
            this.blockedMove();
            return;
        }
        // 3c. Check Moon Platform (z === 4)
        if (curZ === 4 && nextZ === 4 && !this.isMoonWalkable(nextX, nextY)) {
            this.blockedMove();
            return;
        }

        // Check level boundary
        if (nextX < 0 || nextX >= lvl.width || nextY < 0 || nextY >= lvl.height) {
            this.blockedMove();
            return; // Can't walk off grid
        }

        // Check walls (supports w.z or w.allZ) and L-gates ("eles")
        if (this.isLGateBlocked(nextX, nextY, nextZ)) {
            this.blockedMove();
            return;
        }
        if (lvl.walls && lvl.walls.some(w => w.x === nextX && w.y === nextY && (w.z === nextZ || (nextZ <= 2 && (w.z === undefined || w.allZ))))) {
            if (window.renderer && typeof window.renderer.triggerWallBump === 'function') window.renderer.triggerWallBump(nextX, nextY);
            this.blockedMove();
            return; // Blocked by wall at this floor
        }

        // Check locked Key Doors & lateral entry
        if (lvl.doors) {
            const door = lvl.doors.find(d => d.x === nextX && d.y === nextY && (d.z === undefined || d.z === nextZ));
            if (door && (!this.isDoorOpen(door) || (door.fdx !== undefined && (this.dir.x * door.fdx + this.dir.y * (door.fdy || 0) === 0)))) {
                this.blockedMove();
                return; // Locked door or side frame
            }
        }

        // Check Switch Doors & lateral entry
        if (lvl.switchDoors) {
            const sDoor = lvl.switchDoors.find(sd => sd.x === nextX && sd.y === nextY && (sd.z === undefined || sd.z === nextZ));
            if (sDoor && (!this.isSwitchDoorOpen(sDoor) || (sDoor.fdx !== undefined && (this.dir.x * sDoor.fdx + this.dir.y * (sDoor.fdy || 0) === 0)))) {
                this.blockedMove();
                return; // Closed switch barrier or side frame
            }
        }

        // Check Pushable Blocks
        let pushedBlock = null;
        const blockAtTarget = this.blocks.find(b => b.x === nextX && b.y === nextY && ((b.z !== undefined ? b.z : 1) === nextZ));
        if (blockAtTarget) {
            const blockDestX = nextX + this.dir.x;
            const blockDestY = nextY + this.dir.y;
            let blockDestZ = nextZ;

            // Check if block transitions on ramps
            if (lvl.ramps) {
                for (const r of lvl.ramps) {
                    if (blockAtTarget.x === r.x1 && blockAtTarget.y === r.y1 && (blockAtTarget.z ?? 1) === r.z1 && blockDestX === r.x2 && blockDestY === r.y2) {
                        blockDestZ = r.z2;
                        break;
                    } else if (blockAtTarget.x === r.x2 && blockAtTarget.y === r.y2 && (blockAtTarget.z ?? 1) === r.z2 && blockDestX === r.x1 && blockDestY === r.y1) {
                        blockDestZ = r.z1;
                        break;
                    }
                }
            }

            // Check if block falls through drop holes
            if (lvl.dropHoles) {
                const dropB = lvl.dropHoles.find(dh => {
                    const bfz = dh.fromZ !== undefined ? dh.fromZ : (dh.z !== undefined ? dh.z : 1);
                    const btz = dh.toZ !== undefined ? dh.toZ : 1;
                    return dh.x === blockDestX && dh.y === blockDestY && (blockDestZ === bfz || blockDestZ === btz);
                });
                if (dropB) {
                    const bfz = dropB.fromZ !== undefined ? dropB.fromZ : (dropB.z !== undefined ? dropB.z : 1);
                    const btz = dropB.toZ !== undefined ? dropB.toZ : 1;
                    blockDestZ = blockDestZ === bfz ? btz : bfz;
                }
            }

            // Bloque empujado fuera de la plataforma elevada (o hacia otra
            // clase: pasarela baja vs isla del cielo): cae al piso inferior
            if (blockDestZ === 2 && (lvl.bridges || lvl.decks)) {
                const classMismatch = this._elevatedClass(blockAtTarget.x, blockAtTarget.y) !== this._elevatedClass(blockDestX, blockDestY);
                if (!this.isElevatedWalkable(blockDestX, blockDestY) || classMismatch) {
                    if (this.isTileFreeForBlock(blockDestX, blockDestY, 1)) {
                        blockDestZ = 1;
                    } else if (classMismatch) {
                        this.blockedMove();
                        return;
                    }
                }
            }

            // El bloque tampoco entra de costado a la subida
            if (lvl.ramps && lvl.ramps.length) {
                for (const r of lvl.ramps) {
                    const rz1 = r.z1 !== undefined ? r.z1 : 1, rz2 = r.z2 !== undefined ? r.z2 : 2;
                    if (rz1 === rz2) continue;
                    const low = rz1 < rz2 ? { x: r.x1, y: r.y1, z: rz1 } : { x: r.x2, y: r.y2, z: rz2 };
                    const high = rz1 < rz2 ? { x: r.x2, y: r.y2, z: rz2 } : { x: r.x1, y: r.y1, z: rz1 };
                    if (blockDestZ !== low.z) continue;
                    if (this.dir.x * (high.x - low.x) + this.dir.y * (high.y - low.y) === 0 &&
                        blockDestX === low.x && blockDestY === low.y) {
                        this.blockedMove();
                        return;
                    }
                }
            }

            // Check if block can be pushed
            if (!this.isTileFreeForBlock(blockDestX, blockDestY, blockDestZ)) {
                this.blockedMove();
                return; // Can't push block into obstacle
            }

            // Valid push!
            pushedBlock = blockAtTarget;
            pushedBlock.prevPos = { x: pushedBlock.x, y: pushedBlock.y, z: pushedBlock.z !== undefined ? pushedBlock.z : 1 };
            pushedBlock.x = blockDestX;
            pushedBlock.y = blockDestY;
            pushedBlock.z = blockDestZ;

            if (window.soundCtrl) window.soundCtrl.playPush();
            if (window.renderer) window.renderer.triggerShake(3);
        }

        // Check Balloons (Globo Aerostático: transporte aéreo vertical o entre pisos)
        if (lvl.balloons) {
            for (let bi = 0; bi < lvl.balloons.length; bi++) {
                const balloon = lvl.balloons[bi];
                const b1Z = balloon.z1 !== undefined ? balloon.z1 : 1;
                const b2Z = balloon.z2 !== undefined ? balloon.z2 : 2;
                const bKey = balloon.id || `${bi}:${balloon.x1},${balloon.y1},${b1Z}`;
                if ((!balloon.kind || balloon.kind === "balloon") && this.usedBalloons && this.usedBalloons.has(bKey)) {
                    // El globo ya se fue y no vuelve: la casilla de salida queda libre.
                    continue;
                }
                let dest = null;
                let flightDir = 'up';
                // kind: "rocket" va 1->2 (sube o baja), "rope"/"parachute"
                // solo bajan (2->1), "balloon" sube 1->2, sin kind = resorte (1 uso, 1->2).
                if (balloon.x1 === nextX && balloon.y1 === nextY && nextZ === b1Z) {
                    if (balloon.kind === "rope" || balloon.kind === "parachute") continue;
                    dest = { x: balloon.x2, y: balloon.y2, z: b2Z, id: balloon.id };
                    flightDir = b2Z >= b1Z ? 'up' : 'down';
                } else if (balloon.x2 === nextX && balloon.y2 === nextY && nextZ === b2Z) {
                    if (!balloon.kind || balloon.kind === "rocket" || balloon.kind === "balloon" || balloon.kind === "ufo") continue;
                    dest = { x: balloon.x1, y: balloon.y1, z: b1Z, id: balloon.id };
                    flightDir = 'down';
                }
                if (!dest) continue;

                if (!this.isCellFreeForSnake(dest.x, dest.y, dest.z)) {
                    this.blockedMove();
                    return; // Plataforma de destino ocupada
                }
                if (balloon.kind === "ufo" && lvl.mars && !this._marsStrokeComplete(nextX + "," + nextY)) {
                    this.blockedMove();
                    return; // Trazo incompleto: faltan casillas punteadas
                }

                if (!balloon.kind || balloon.kind === "balloon") {
                    if (!this.usedBalloons) this.usedBalloons = new Set();
                    this.usedBalloons.add(bKey);
                }

                // La fruta en la estacion del globo se come al embarcar
                const stationFruit = (this.fruits || []).find(f => !f.collected && f.x === nextX && f.y === nextY && ((f.z !== undefined ? f.z : 1) === nextZ));
                if (stationFruit) {
                    stationFruit.collected = true;
                    if (window.soundCtrl) window.soundCtrl.playEat();
                }

                // Iniciar Secuencia Cinemática de Vuelo en Globo Aerostático
                this.isBalloonFlying = true;
                this.isAnimating = true;
                this.animStartTime = performance.now();
                const curHead = this.snake[0];
                this.prevSnake = this.snake.map(p => ({ ...p }));
                this.balloonFlight = {
                    balloon,
                    flightDir,
                    from: { x: curHead.x, y: curHead.y, z: curHead.z !== undefined ? curHead.z : 1 },
                    stationFrom: { x: nextX, y: nextY, z: nextZ },
                    stationTo: { x: dest.x, y: dest.y, z: dest.z },
                    dest: { x: dest.x, y: dest.y, z: dest.z },
                    startTime: performance.now(),
                    duration: (balloon.kind === "ufo" || balloon.id === "r_mars") ? 5200 : balloon.kind === "rocket" ? ((nextZ === 4 || dest.z === 4) ? 5200 : 2200) : (balloon.kind === "balloon" ? 2600 : (balloon.kind === "rope" ? 1500 : (balloon.kind === "parachute" ? 2600 : 1350))), // coreografía por vehículo
                    snakeSnapshot: this.snake.map(p => ({ ...p }))
                };

                this.moves++;
                if (dest.z === 1) this.grassMoves = (this.grassMoves || 0) + 1;
                this.maxMoves = this.getMaxMoves();
                this.remainingMoves = Math.max(0, this.maxMoves - (this.grassMoves || 0));

                if (window.soundCtrl) {
                    if (balloon.kind === 'rocket' && typeof window.soundCtrl.playRocket === 'function') {
                        window.soundCtrl.playRocket();
                    } else if (typeof window.soundCtrl.playPortal === 'function') {
                        window.soundCtrl.playPortal();
                    }
                }

                this.saveSnapshot();
                if (this.hintActive) this.hint = null;
                if (this.onStateChange) this.onStateChange();
                return;
            }
        }

        // Check Portals (Teleport head)
        // El destino se valida: un portal nunca deja al gusano dentro de un muro
        if (lvl.portals) {
            for (const portal of lvl.portals) {
                const p1Z = portal.z1 !== undefined ? portal.z1 : 1;
                const p2Z = portal.z2 !== undefined ? portal.z2 : 1;
                let dest = null;
                if (portal.x1 === nextX && portal.y1 === nextY && nextZ === p1Z) {
                    dest = { x: portal.x2, y: portal.y2, z: p2Z, color: portal.color };
                } else if (portal.x2 === nextX && portal.y2 === nextY && nextZ === p2Z) {
                    dest = { x: portal.x1, y: portal.y1, z: p1Z, color: portal.color };
                }
                if (!dest) continue;

                // Entrada direccional: el portal solo abre por su lado correcto
                // (a1/a2 = direccion de entrada valida en cada extremo).
                const allowedDir = (portal.x1 === nextX && portal.y1 === nextY && nextZ === p1Z) ? portal.a1 : portal.a2;
                if (allowedDir && !(this.dir.x === allowedDir[0] && this.dir.y === allowedDir[1])) {
                    this.blockedMove();
                    return;
                }

                if (!this.isCellFreeForSnake(dest.x, dest.y, dest.z)) {
                    this.blockedMove();
                    return; // Portal bloqueado: no teletransporta
                }

                // La fruta en el origen del portal se come al entrar
                const portalFruit = (this.fruits || []).find(f => !f.collected && f.x === nextX && f.y === nextY && ((f.z !== undefined ? f.z : 1) === nextZ));
                if (portalFruit) {
                    portalFruit.collected = true;
                    ateEntryFruit = true;
                    if (window.soundCtrl) window.soundCtrl.playEat();
                    if (window.renderer) {
                        if (typeof window.renderer.triggerEatBulge === 'function') window.renderer.triggerEatBulge();
                        else window.renderer.eatPulse = 1;
                    }
                }
                this.lastPortal = { from: { x: nextX, y: nextY, z: nextZ }, to: { x: dest.x, y: dest.y, z: dest.z }, at: (typeof performance !== 'undefined' ? performance.now() : 0) };
                // La salida es para un solo lado: el de la flecha del aro de
                // salida (a2 si entro por x1, a1 si entro por x2), no la
                // direccion de entrada cuando las flechas son perpendiculares.
                const isFwdEnd = (portal.x1 === nextX && portal.y1 === nextY && nextZ === p1Z);
                const exitArrow = isFwdEnd ? portal.a2 : portal.a1;
                const sdDir = exitArrow ? { x: exitArrow[0], y: exitArrow[1] } : (allowedDir ? { x: allowedDir[0], y: allowedDir[1] } : { x: this.dir.x, y: this.dir.y });
                this._portalStraightDir = { x: sdDir.x, y: sdDir.y, cx: dest.x, cy: dest.y, cz: dest.z };
                nextX = dest.x;
                nextY = dest.y;
                nextZ = dest.z;
                if (window.soundCtrl) window.soundCtrl.playPortal();
                if (window.particleSys && window.renderer) {
                    const cs = window.renderer.cellSize;
                    const ox = window.renderer.offsetX;
                    const oy = window.renderer.offsetY;
                    window.particleSys.createShockwave(ox + nextX * cs + cs / 2, oy + nextY * cs + cs / 2,
                        dest.color || '#00f0ff', 45);
                }
                break;
            }
        }

        // Check if tile is a broken pit
        if (this.cracked && this.cracked.some(c => c.broken && c.x === nextX && c.y === nextY && ((c.z !== undefined ? c.z : 1) === nextZ))) {
            this.handleDeath("¡El suelo se quebró y caíste al abismo!");
            return;
        }

        // Prepare Snake Movement
        this.prevSnake = this.snake.map(p => ({ ...p }));
        for (const b of (this.blocks || [])) {
            if (b !== pushedBlock) {
                b.prevPos = { x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1 };
            }
        }

        // Check if eating fruit
        let ateFruit = false;
        const fruit = (this.fruits || []).find(f => !f.collected && f.x === nextX && f.y === nextY && ((f.z !== undefined ? f.z : 1) === nextZ));
        if (fruit) {
            fruit.collected = true;
            ateFruit = true;
            if (window.soundCtrl) window.soundCtrl.playEat();
            if (window.renderer) {
                if (typeof window.renderer.triggerEatBulge === 'function') {
                    window.renderer.triggerEatBulge();
                } else {
                    window.renderer.eatPulse = 1;
                }
                window.renderer.triggerShake(4);
            }
            if (window.particleSys && window.renderer) {
                const cs = window.renderer.cellSize;
                const ox = window.renderer.offsetX;
                const oy = window.renderer.offsetY;
                window.particleSys.createBurst(ox + nextX * cs + cs / 2, oy + nextY * cs + cs / 2, '#fb7185', 25, 4.5);
            }

            // Distinct portal opening chime when all fruits collected!
            if (this.allFruitsCollected() && !this.portalOpenedSoundPlayed) {
                this.portalOpenedSoundPlayed = true;
                if (window.soundCtrl && typeof window.soundCtrl.playPortalOpen === 'function') {
                    setTimeout(() => window.soundCtrl.playPortalOpen(), 120);
                }
                if (window.renderer) {
                    window.renderer.triggerShake(6);
                }
            }
        }

        // Check shrink mushroom
        let ateMushroom = false;
        const mushroom = (this.mushrooms || []).find(m => !m.collected && m.x === nextX && m.y === nextY && ((m.z !== undefined ? m.z : 1) === nextZ));
        if (mushroom) {
            mushroom.collected = true;
            ateMushroom = true;
            if (window.soundCtrl && typeof window.soundCtrl.playPowerup === 'function') {
                window.soundCtrl.playPowerup();
            } else if (window.soundCtrl) {
                window.soundCtrl.playEat();
            }
            if (window.renderer && window.renderer.startWaveEffect) window.renderer.startWaveEffect();
            if (window.renderer) {
                window.renderer.triggerShake(3);
            }
            if (window.particleSys && window.renderer) {
                const cs = window.renderer.cellSize;
                const ox = window.renderer.offsetX;
                const oy = window.renderer.offsetY;
                window.particleSys.createBurst(ox + nextX * cs + cs / 2, oy + nextY * cs + cs / 2, '#38bdf8', 25, 4.0);
            }
        }

        // Check key pickup
        const key = (this.keys || []).find(k => !k.collected && k.x === nextX && k.y === nextY && ((k.z !== undefined ? k.z : 1) === nextZ));
        if (key) {
            key.collected = true;
            if (window.soundCtrl) {
                window.soundCtrl.playKey();
                if (typeof window.soundCtrl.playDoorOpen === 'function') {
                    setTimeout(() => window.soundCtrl.playDoorOpen(), 200);
                }
            }
        }

        if (lvl.mars && curZ === 3 && nextZ === 3 && this._isMarsDotted(nextX, nextY)) {
            if (!this._marsVisited) this._marsVisited = new Set();
            if (this._marsVisited.has(nextX + "," + nextY)) { this.blockedMove(); return; }
        }

        // Advance snake body
        const newHead = { x: nextX, y: nextY, z: nextZ, dir: { ...this.dir } };
        const newSnake = [newHead];

        let tailLength;
        if (ateFruit || ateEntryFruit) {
            tailLength = this.snake.length;
        } else if (ateMushroom) {
            tailLength = Math.max(1, this.snake.length - 2);
        } else {
            tailLength = this.snake.length - 1;
        }

        // Colisión con el propio cuerpo ANTES de mover: solo cuenta la parte
        // del cuerpo que se queda. Los tramos a otra altura no chocan.
        for (let i = 0; i < tailLength; i++) {
            const seg = this.snake[i];
            if (seg.x === nextX && seg.y === nextY && ((seg.z !== undefined ? seg.z : 1) === nextZ)) {
                if (window.renderer) window.renderer.triggerShake(10);
                this.handleDeath("¡Chocaste con tu propio cuerpo!");
                return;
            }
        }

        for (let i = 0; i < tailLength; i++) {
            newSnake.push({ ...this.snake[i] });
        }
        this.snake = newSnake;

        // Dynamic: Update cracked tiles
        if (this.cracked) {
            const crkOnHead = this.cracked.find(c => !c.broken && c.x === nextX && c.y === nextY && ((c.z !== undefined ? c.z : 1) === nextZ));
            if (crkOnHead) crkOnHead.stepped = true;

            for (const c of this.cracked) {
                if (c.stepped && !c.broken) {
                    const cZ = c.z !== undefined ? c.z : 1;
                    const occupied = newSnake.some(s => s.x === c.x && s.y === c.y && ((s.z !== undefined ? s.z : 1) === cZ));
                    if (!occupied) {
                        c.broken = true;
                        if (window.soundCtrl) window.soundCtrl.playPush();
                    }
                }
            }
        }

        this.moves++;
        if (nextZ === 1) this.grassMoves = (this.grassMoves || 0) + 1;
        if (lvl.mars && nextZ === 3 && this._isMarsDotted(nextX, nextY)) {
            if (!this._marsVisited) this._marsVisited = new Set();
            this._marsVisited.add(nextX + "," + nextY);
        }
        this.maxMoves = this.getMaxMoves();
        this.remainingMoves = Math.max(0, this.maxMoves - (this.grassMoves || 0));

        if (window.soundCtrl && !ateFruit && !ateMushroom && !pushedBlock) {
            if (!viaRamp && this.remainingMoves <= 2 && this.remainingMoves > 0 && typeof window.soundCtrl.playMoveWarning === 'function') {
                window.soundCtrl.playMoveWarning();
            } else {
                window.soundCtrl.playMove();
            }
        }

        // Check Hazards / Spikes
        if (lvl.hazards && lvl.hazards.some(hz => hz.x === nextX && hz.y === nextY && ((hz.z !== undefined ? hz.z : 1) === nextZ))) {
            this.handleDeath("¡Caíste en una trampa de pinchos!");
            return;
        }

        // Check Switch activation (recorre todos los interruptores para activar los mecanismos)
        if (lvl.switches) {
            let switchSoundPlayed = false;
            for (const sw of lvl.switches) {
                const liveSw = (this.switches || []).find(s => s.id === sw.id) || sw;
                const swZ = liveSw.z !== undefined ? liveSw.z : 1;
                if (liveSw.toggle) {
                    if (nextX === liveSw.x && nextY === liveSw.y && nextZ === swZ) {
                        liveSw.activated = !liveSw.activated;
                        if (Array.isArray(liveSw.tDelta) && Array.isArray(this.tGateRots)) {
                            for (let ti = 0; ti < liveSw.tDelta.length && ti < this.tGateRots.length; ti++) {
                                this.tGateRots[ti] = (this.tGateRots[ti] + (liveSw.tDelta[ti] || 0)) & 3;
                            }
                        }
                        if (!switchSoundPlayed && window.soundCtrl && typeof window.soundCtrl.playSwitch === 'function') {
                            window.soundCtrl.playSwitch();
                            switchSoundPlayed = true;
                        }
                    }
                    continue;
                }
                const wasActive = liveSw.activated;
                const nowActive = this.isSwitchActive(sw);
                if (!wasActive && nowActive && !switchSoundPlayed) {
                    if (window.soundCtrl && typeof window.soundCtrl.playSwitch === 'function') {
                        window.soundCtrl.playSwitch();
                    }
                    switchSoundPlayed = true;
                }
            }
        }

        // Check Exit Hole
        const isExitTile = lvl.exit && lvl.exit.x === nextX && lvl.exit.y === nextY && ((lvl.exit.z !== undefined ? lvl.exit.z : 1) === nextZ);
        if (isExitTile) {
            if (this.allFruitsCollected()) {
                this.isAnimating = true;
                this.animStartTime = performance.now();
                this.isDancing = false;
                this.isEnteringPortal = true;
                this.danceStartTime = performance.now();
                this.burrowDuration = 3200;
                this.burrowExit = { x: nextX, y: nextY, z: nextZ };
                this.winDir = { x: this.dir.x, y: this.dir.y };
                // Sin avance extra: la cabeza ya llego a la meta; el renderer
                // la cruza en bloque a traves del arco (updateSnake 9b).
                this.remainingMoves = Math.max(0, this.maxMoves - (this.grassMoves || 0));

                if (window.soundCtrl && typeof window.soundCtrl.playWin === 'function') {
                    this._winSoundPlayed = true;
                    window.soundCtrl.playWin();
                } else if (window.soundCtrl && typeof window.soundCtrl.playPortalOpen === 'function') {
                    window.soundCtrl.playPortalOpen();
                }
                this.saveSnapshot();
                if (this.hintActive) this.hint = null;
                if (this.onStateChange) this.onStateChange();
                setTimeout(() => {
                    this.handleVictory();
                }, this.burrowDuration);
                return;
            }
        }

        // Check Move Limit Exceeded (Game Over)
        if ((this.grassMoves || 0) >= this.maxMoves && !this.isLevelWon) {
            this.handleDeath(`¡Límite de movimientos agotado! Has utilizado todos los ${this.maxMoves} pasos permitidos.`);
            return;
        }

        // Dynamic: Ice Slide
        const onIce = (lvl.ice || []).some(ic => ic.x === nextX && ic.y === nextY && ((ic.z !== undefined ? ic.z : 1) === nextZ));
        if (onIce && !this.isGameOver && !this.isLevelWon && !this.isBurrowing) {
            if (window.soundCtrl && typeof window.soundCtrl.playIceSlide === 'function') {
                window.soundCtrl.playIceSlide();
            }
            setTimeout(() => {
                if (!this.isGameOver && !this.isLevelWon && !this.isBurrowing) {
                    this.step();
                }
            }, this.animDuration + 15);
        }

        // Start step interpolation. Caida por piso fragil en ~2.1s.
        this.animDuration = viaCrumble ? 2100 : 180;
        this.isAnimating = true;
        this.animStartTime = performance.now();

        this.saveSnapshot();
        if (!viaCrumble && curZ !== 0 && nextZ === 0 && lvl.crumble && lvl.crumble.length > 0) {
            this._subterraneanCheckpoint = {
                snap: JSON.parse(JSON.stringify(this.history[this.history.length - 1])),
                historyLen: this.history.length
            };
        }
        if (!viaCrumble && curZ !== 3 && nextZ === 3 && !this._floor3Checkpoint) {
            this._floor3Checkpoint = {
                snap: JSON.parse(JSON.stringify(this.history[this.history.length - 1])),
                historyLen: this.history.length
            };
        }
        if (!viaCrumble && curZ !== 4 && nextZ === 4 && !this._moonCheckpoint) {
            this._moonCheckpoint = {
                snap: JSON.parse(JSON.stringify(this.history[this.history.length - 1])),
                historyLen: this.history.length
            };
        }
        this.saveMidState();

        if (this.hintActive) {
            this.updateHint();
        } else {
            this.hint = null;
        }

        if (this.onStateChange) this.onStateChange();
    }

    // Comprueba si una celda es transitable para el gusano (muros, puertas y cajas)
    isCellFreeForSnake(x, y, z = 1) {
        const lvl = this.currentLevel;
        if (!lvl) return false;
        if (x < 0 || x >= lvl.width || y < 0 || y >= lvl.height) return false;
        if (lvl.walls && lvl.walls.some(w => w.x === x && w.y === y && (w.z === z || (z <= 2 && (w.z === undefined || w.allZ))))) return false;
        if (this.isLGateBlocked(x, y, z)) return false;
        if (lvl.doors && lvl.doors.some(d => d.x === x && d.y === y && (d.z === undefined || d.z === z) && !this.isDoorOpen(d))) return false;
        if (lvl.switchDoors && lvl.switchDoors.some(sd => sd.x === x && sd.y === y && (sd.z === undefined || sd.z === z) && !this.isSwitchDoorOpen(sd))) return false;
        if (this.blocks.some(b => b.x === x && b.y === y && ((b.z !== undefined ? b.z : 1) === z))) return false;
        return true;
    }

    // Aviso de choque: el movimiento no se realiza con reacción elástica
    blockedMove() {
        // Pequeño enfriamiento para que insistir contra un muro no sature
        const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
        if (this._lastBlockTime && now - this._lastBlockTime < 160) return;
        this._lastBlockTime = now;
        if (window.renderer && typeof window.renderer.triggerBump === 'function') {
            window.renderer.triggerBump(this.dir);
        } else if (window.renderer && typeof window.renderer.triggerShake === 'function') {
            window.renderer.triggerShake(2.5);
        }
        if (window.soundCtrl && typeof window.soundCtrl.playBlocked === 'function') {
            window.soundCtrl.playBlocked();
        }
    }

    // Clase de plataforma elevada: 'bridge' (pasarela baja) o 'sky' (isla del cielo)
    _elevatedClass(x, y) {
        const lvl = this.currentLevel;
        if (!lvl) return 'other';
        if ((lvl.bridges || []).some(b => b.x === x && b.y === y)) return 'bridge';
        if ((lvl.decks || []).some(d => d.x === x && d.y === y && (d.z === undefined || d.z === 2))) return 'sky';
        return 'other';
    }

    // Celda transitable de la plataforma elevada (puente/deck/rampa/dropHole en z=2)
    isElevatedWalkable(x, y) {
        const lvl = this.currentLevel;
        if (!lvl) return false;
        return !!((lvl.bridges && lvl.bridges.some(b => b.x === x && b.y === y)) ||
            (lvl.decks && lvl.decks.some(d => d.x === x && d.y === y && (d.z === undefined || d.z === 2))) ||
            (lvl.ramps && lvl.ramps.some(r => (r.x1 === x && r.y1 === y && r.z1 === 2) || (r.x2 === x && r.y2 === y && r.z2 === 2))) ||
            (lvl.dropHoles && lvl.dropHoles.some(dh => dh.x === x && dh.y === y && (dh.fromZ === undefined || dh.fromZ === 2))));
    }

    // Celda transitable del andamio superior (z=3)
    isScaffoldWalkable(x, y) {
        const lvl = this.currentLevel;
        if (!lvl) return false;
        return !!((lvl.scaffolds && lvl.scaffolds.some(s => s.x === x && s.y === y)) ||
            (lvl.decks && lvl.decks.some(d => d.x === x && d.y === y && d.z === 3)) ||
            (lvl.ramps && lvl.ramps.some(r => (r.x1 === x && r.y1 === y && r.z1 === 3) || (r.x2 === x && r.y2 === y && r.z2 === 3))));
    }

    // Celda transitable de la Luna (z=4)
    isMoonWalkable(x, y) {
        const lvl = this.currentLevel;
        if (!lvl) return false;
        return !!(lvl.moonTiles && lvl.moonTiles.some(m => m.x === x && m.y === y));
    }

    // Comprueba si una "ele" (L) o una "te" (T de 4 giros acoplados) bloquea (x, y, z)
    isLGateBlocked(x, y, z, switchesList = this.switches, tRots = this.tGateRots) {
        const lvl = this.currentLevel;
        if (!lvl) return false;
        if (lvl.lGates && lvl.lGates.length) {
            for (const lg of lvl.lGates) {
                if ((lg.z !== undefined ? lg.z : 4) !== z) continue;
                if (lg.x === x && lg.y === y) return true;
                const sw = (switchesList || []).find(s => s.id === lg.switchId);
                const toggled = !!(sw && sw.activated);
                const arms = toggled ? lg.altArms : lg.arms;
                if (arms && arms.some(([dx, dy]) => lg.x + dx === x && lg.y + dy === y)) return true;
            }
        }
        if (lvl.tGates && lvl.tGates.length) {
            const T_DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];
            for (let ti = 0; ti < lvl.tGates.length; ti++) {
                const tg = lvl.tGates[ti];
                if ((tg.z !== undefined ? tg.z : 4) !== z) continue;
                if (tg.x === x && tg.y === y) return true;
                const open = ((tRots && tRots[ti] !== undefined ? tRots[ti] : (tg.init || 0)) & 3);
                for (let d = 0; d < 4; d++) {
                    if (d === open) continue;
                    if (tg.x + T_DIRS[d][0] === x && tg.y + T_DIRS[d][1] === y) return true;
                }
            }
        }
        return false;
    }

    isTileFreeForBlock(x, y, z = 1) {
        const lvl = this.currentLevel;
        if (x < 0 || x >= lvl.width || y < 0 || y >= lvl.height) return false;
        if (z === 3 && !this.isScaffoldWalkable(x, y)) return false;
        if (z === 4 && !this.isMoonWalkable(x, y)) return false;
        // Colisión con rejas perimetrales de plataformas elevadas
        if (z === 2 && (lvl.bridges || lvl.decks)) {
            const onBridge = lvl.bridges.some(b => b.x === x && b.y === y) ||
                (lvl.ramps && lvl.ramps.some(r => (r.x1 === x && r.y1 === y && r.z1 === 2) || (r.x2 === x && r.y2 === y && r.z2 === 2))) ||
                (lvl.dropHoles && lvl.dropHoles.some(dh => dh.x === x && dh.y === y && (dh.fromZ === undefined || dh.fromZ === 2))) ||
                (lvl.decks && lvl.decks.some(d => d.x === x && d.y === y && (d.z === undefined || d.z === 2)));
            if (!onBridge) return false; // Bloqueado por la reja del puente elevado
        }
        if (lvl.walls && lvl.walls.some(w => w.x === x && w.y === y && (w.z === z || (z <= 2 && (w.z === undefined || w.allZ))))) return false;
        if (this.isLGateBlocked(x, y, z)) return false;
        if (lvl.doors && lvl.doors.some(d => d.x === x && d.y === y && (d.z === undefined || d.z === z) && !this.isDoorOpen(d))) return false;
        if (lvl.switchDoors && lvl.switchDoors.some(sd => sd.x === x && sd.y === y && (sd.z === undefined || sd.z === z) && !this.isSwitchDoorOpen(sd))) return false;
        if (this.cracked && this.cracked.some(c => c.broken && c.x === x && c.y === y && ((c.z !== undefined ? c.z : 1) === z))) return false;
        if (this.blocks.some(b => b.x === x && b.y === y && ((b.z !== undefined ? b.z : 1) === z))) return false;
        if (lvl.hazards && lvl.hazards.some(h => h.x === x && h.y === y && ((h.z !== undefined ? h.z : 1) === z))) return false;
        if (this.snake.some(s => s.x === x && s.y === y && ((s.z !== undefined ? s.z : 1) === z))) return false;
        if (lvl.exit && lvl.exit.x === x && lvl.exit.y === y && ((lvl.exit.z !== undefined ? lvl.exit.z : 1) === z)) return false;
        if (lvl.balloons && lvl.balloons.some((b, bi) => {
            const z1 = b.z1 !== undefined ? b.z1 : 1;
            const z2 = b.z2 !== undefined ? b.z2 : 1;
            if (b.kind === 'rocket' || b.kind === 'parachute' || b.kind === 'ufo') {
                return b.x1 === x && b.y1 === y && z1 === z;
            }
            const bKey = b.id || `${bi}:${b.x1},${b.y1},${z1}`;
            const used = !!(this.usedBalloons && this.usedBalloons.has(bKey));
            return used ? (b.x2 === x && b.y2 === y && z2 === z) : (b.x1 === x && b.y1 === y && z1 === z);
        })) return false;
        return true;
    }

    allFruitsCollected() {
        return this.fruits.every(f => f.collected);
    }

    isDoorOpen(door) {
        return this.keys.some(k => k.collected && this._keyMatchesDoor(k, door));
    }

    _keyMatchesDoor(key, door) {
        if (key.id !== undefined && key.id !== null && door.id !== undefined && door.id !== null) return key.id === door.id;
        return (key.color || 'yellow') === (door.color || 'yellow');
    }

    isSwitchActive(sw) {
        if (!this.switches) return false;
        const currentSw = this.switches.find(s => s.id === sw.id) || sw;
        if (currentSw.activated) return true;
        const swZ = currentSw.z !== undefined ? currentSw.z : 1;
        const snakeOn = this.snake.some(s => s.x === sw.x && s.y === sw.y && ((s.z !== undefined ? s.z : 1) === swZ));
        if (snakeOn) {
            currentSw.activated = true;
            return true;
        }
        const blockOn = this.blocks.some(b => b.x === sw.x && b.y === sw.y && ((b.z !== undefined ? b.z : 1) === swZ));
        if (blockOn) {
            currentSw.activated = true;
            return true;
        }
        return false;
    }

    isSwitchDoorOpen(switchDoor) {
        const sw = (this.switches || this.currentLevel.switches || []).find(s =>
            s.id === (switchDoor.switchId || switchDoor.id) ||
            (switchDoor.color && s.color === switchDoor.color)
        );
        if (!sw) return true;
        return this.isSwitchActive(sw);
    }

    handleDeath(reason) {
        if (this._moonCheckpoint && this.snake && this.snake[0] &&
            (this.snake[0].z !== undefined ? this.snake[0].z : 1) === 4 &&
            this.moves > this._moonCheckpoint.snap.moves) {
            this._restoreCheckpoint(this._moonCheckpoint, 'Volviendo al inicio de la Luna');
            return;
        }
        if (this._floor3Checkpoint && this.snake && this.snake[0] &&
            (this.snake[0].z !== undefined ? this.snake[0].z : 1) === 3 &&
            this.moves > this._floor3Checkpoint.snap.moves) {
            this._restoreCheckpoint(this._floor3Checkpoint, 'Volviendo al inicio del 3er piso');
            return;
        }
        // En Modo Fácil: retrocede automáticamente el paso peligroso en vez de perder el nivel
        if (this.difficulty === 'facil' && this.history && this.history.length > 1) {
            this.isCrumbleFalling = false;
            this._crumbleDeathPending = false;
            this.undo();
            if (window.soundCtrl && typeof window.soundCtrl.playBump === 'function') window.soundCtrl.playBump();
            return;
        }
        this.clearMidState();
        this.isGameOver = true;
        // Actualizar el HUD al morir: el paso que agota el limite retorna
        // antes del onStateChange normal y el contador quedaba congelado
        // en "RESTAN: 1" (18/19) pese a estar perdido. Con red de seguridad:
        // un fallo del HUD jamas puede impedir el cartel de derrota.
        try { if (this.onStateChange) this.onStateChange(); } catch (e) { /* el cartel de derrota va igual */ }
        if (window.soundCtrl) window.soundCtrl.playDie();
        if (window.renderer) window.renderer.triggerShake(14);
        if (this.onGameOver) this.onGameOver(reason);
    }

    calculateStars() {
        const par = this.currentLevel.par || 10;
        const maxMoves = this.getMaxMoves();
        if (this.difficulty === 'facil') {
            if (this.moves <= par + 6) return 3;
            if (this.moves <= par + 14) return 2;
            return 1;
        }
        if (this.difficulty === 'medio') {
            const star3Limit = par + 2;
            if (this.moves <= star3Limit) return 3;
            const midPar = isFinite(maxMoves)
                ? star3Limit + Math.max(2, Math.floor((maxMoves - star3Limit) / 2))
                : par + 8;
            if (this.moves <= midPar) return 2;
            return 1;
        }
        if (this.moves <= par) return 3;
        const midPar = isFinite(maxMoves)
            ? par + Math.max(1, Math.floor((maxMoves - par) / 2))
            : par + 4;
        if (this.moves <= midPar) return 2;
        return 1; // Al superar el nivel siempre obtienes al menos 1 estrella de victoria
    }

    dash() {
        if (this.isGameOver || this.isLevelWon || this.isAnimating || this.isBurrowing || this.isDancing || this.isBalloonFlying) return;

        // Misma regla que setDirection: recien salido del portal, el
        // impulso tampoco puede girar (la direccion actual seria el giro).
        if (this._portalStraightDir) {
            const sdD = this._portalStraightDir;
            if (!(this.dir.x === sdD.x && this.dir.y === sdD.y)) {
                // Sin excepcion por paredes: el aro parado siempre sale en
                // su direccion; el impulso tampoco puede girar.
                this.blockedMove();
                return;
            }
            // Paso derecho por impulso: se libera solo si avanzo de verdad
            // (chequeo despues de step(), mas abajo).
        }

        // Fast turbo impulse
        if (window.soundCtrl && typeof window.soundCtrl.playDash === 'function') {
            window.soundCtrl.playDash();
        }
        if (window.renderer) {
            window.renderer.triggerShake(4);
        }
        this.step();
        if (this._portalStraightDir && this.snake[0]) {
            const sdD2 = this._portalStraightDir;
            const hh2 = this.snake[0];
            const moved2 = !(hh2.x === sdD2.cx && hh2.y === sdD2.cy && (hh2.z !== undefined ? hh2.z : 1) === sdD2.cz);
            if (moved2 || this.isBalloonFlying) {
                this._portalStraightDir = null;
                if (this.hintActive) {
                    this.updateHint();
                    if (this.onStateChange) this.onStateChange();
                }
            }
        }
    }

    handleVictory() {
        this.isLevelWon = true;
        this.isEnteringPortal = false;
        this.isDancing = false;
        this.isAnimating = false;
        const par = this.currentLevel.par || 10;
        const stars = this.calculateStars();

        // Save progress
        const lvlId = this.currentLevel.id;
        const prevStars = this.progress.levelStars[lvlId] || 0;
        if (stars > prevStars) {
            this.progress.levelStars[lvlId] = stars;
        }

        const prevBest = this.progress.bestMoves[lvlId];
        if (!prevBest || this.moves < prevBest) {
            this.progress.bestMoves[lvlId] = this.moves;
        }

        if (this.currentLevelIndex + 2 > this.progress.unlockedLevel) {
            this.progress.unlockedLevel = Math.min(window.LEVELS.length, this.currentLevelIndex + 2);
        }
        this.clearMidState();
        this.saveProgress();

        if (window.soundCtrl && !this._winSoundPlayed) {
            this._winSoundPlayed = true;
            window.soundCtrl.playWin();
        }

        if (this.onLevelWin) this.onLevelWin(stars, this.moves, par);
    }

    updateAnimation(now) {
        if (this.isBalloonFlying && this.balloonFlight) {
            const bf = this.balloonFlight;
            const elapsed = now - bf.startTime;
            const p = Math.min(1, Math.max(0, elapsed / bf.duration));
            this.balloonFlightProgress = p;
            if (window.renderer) {
                window.renderer.animProgress = p;
                window.renderer.rawAnimProgress = p;
            }
            if (p >= 1) {
                this.isBalloonFlying = false;
                this.isAnimating = false;
                const d = bf.dest;
                this.snake = this.snake.map(() => ({ x: d.x, y: d.y, z: d.z, dir: { ...this.dir } }));
                if (this.currentLevel && this.currentLevel.mars && d.z === 3) {
                    this._marsVisited = new Set(this._isMarsDotted(d.x, d.y) ? [d.x + "," + d.y] : []);
                }
                this.prevSnake = this.snake.map(p => ({ ...p }));
                this.balloonFlight = null;
                this.balloonFlightProgress = 1.0;
                if (window.renderer) {
                    window.renderer.animProgress = 1.0;
                    window.renderer.rawAnimProgress = 1.0;
                }

                // Check switch / fruits at destination
                const lvl = this.currentLevel;
                if (lvl && lvl.switches) {
                    for (const sw of lvl.switches) {
                        if (this.isSwitchActive(sw)) {
                            if (window.soundCtrl && typeof window.soundCtrl.playSwitch === 'function') {
                                window.soundCtrl.playSwitch();
                            }
                        }
                    }
                }
                const fruit = (this.fruits || []).find(f => !f.collected && f.x === d.x && f.y === d.y && ((f.z !== undefined ? f.z : 1) === d.z));
                if (fruit) {
                    fruit.collected = true;
                    if (window.soundCtrl) window.soundCtrl.playEat();
                }

                if (d.z === 3 && !this._floor3Checkpoint) {
                    const landedSnap = this._makeSnapshot();
                    if (this.history.length > 0) this.history[this.history.length - 1] = landedSnap;
                    this._floor3Checkpoint = {
                        snap: JSON.parse(JSON.stringify(landedSnap)),
                        historyLen: this.history.length
                    };
                }
                if (d.z === 4 && !this._moonCheckpoint) {
                    const landedSnap = this._makeSnapshot();
                    if (this.history.length > 0) this.history[this.history.length - 1] = landedSnap;
                    this._moonCheckpoint = {
                        snap: JSON.parse(JSON.stringify(landedSnap)),
                        historyLen: this.history.length
                    };
                }

                // El vuelo consume un movimiento: si aterriza con el limite
                // agotado (y no es la salida), se pierde aca, en vez de
                // regalar un paso extra sin control.
                if ((this.grassMoves || 0) >= this.getMaxMoves() && !this.isLevelWon) {
                    this.handleDeath(`¡Límite de movimientos agotado! Has utilizado todos los ${this.getMaxMoves()} pasos permitidos.`);
                    return;
                }

                if (this.hintActive) this.updateHint();
                if (this.onStateChange) this.onStateChange();

                if (this.queuedDir) {
                    const nextD = this.queuedDir;
                    this.queuedDir = null;
                    this.setDirection(nextD);
                }
            }
            return;
        }

        if (!this.isAnimating) return;

        const elapsed = now - this.animStartTime;
        let progress = elapsed / this.animDuration;

        if (progress >= 1) {
            progress = 1;
            this.isAnimating = false;
            this.prevSnake = this.snake.map(p => ({ ...p }));
            for (const b of this.blocks) {
                b.prevPos = { x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1 };
            }

            if (window.renderer) {
                window.renderer.animProgress = 1;
                window.renderer.rawAnimProgress = 1;
            }

            if (this._crumbleDeathPending) {
                this._crumbleDeathPending = false;
                this.isCrumbleFalling = false;
                if (this._subterraneanCheckpoint) {
                    this._restoreCheckpoint(this._subterraneanCheckpoint);
                    return;
                }
                this.handleDeath('¡El piso se quebró y caíste al abismo!');
                return;
            }

            if (this._pendingReverseUndo) {
                this._pendingReverseUndo = false;
                this.queuedDir = null;
                this.undo();
                return;
            }

            // Check if queued direction was buffered
            if (this.queuedDir) {
                const nextD = this.queuedDir;
                this.queuedDir = null;
                this.setDirection(nextD);
            }
            return;
        }

        // Curva fluida continua: mezcla de lineal y smootherstep, con la
        // misma velocidad al cerrar un paso y abrir el siguiente (sin salto).
        const smooth01 = progress * progress * progress * (progress * (progress * 6 - 15) + 10);
        const ease = 0.55 * progress + 0.45 * smooth01;
        if (window.renderer) {
            window.renderer.animProgress = ease;
            window.renderer.rawAnimProgress = progress;
        }
    }

    findSolutionPath(maxStates = 900000, opts = null) {
        const gen = this._solutionSearch(maxStates, opts);
        let r = gen.next();
        while (!r.done) r = gen.next();
        return r.value;
    }

    async findSolutionPathAsync(maxStates = 900000, opts = null, shouldAbort = null) {
        const gen = this._solutionSearch(maxStates, opts);
        let r = gen.next();
        while (!r.done) {
            if (shouldAbort && shouldAbort()) return null;
            await new Promise((res) => setTimeout(res, 0));
            if (shouldAbort && shouldAbort()) return null;
            r = gen.next();
        }
        return r.value;
    }

    *_solutionSearch(maxStates = 900000, opts = null) {
        const weight = (opts && opts.weight) || 1;
        const floorLock = (opts && opts.floorLock !== undefined && opts.floorLock !== null) ? opts.floorLock : null;
        if (!this.currentLevel || this.isLevelWon || this.isGameOver) return null;
        const lvl = this.currentLevel;
        const marsDots = lvl.mars ? new Set((lvl.marsPath || []).map(c => c[0] + "," + c[1])) : null;

        const startState = {
            snake: this.snake.map(p => ({ x: p.x, y: p.y, z: p.z !== undefined ? p.z : 1 })),
            dir: { ...this.dir },
            fruits: this.fruits.filter(f => !f.collected).map(f => ({ x: f.x, y: f.y, z: f.z !== undefined ? f.z : 1 })),
            mushrooms: (this.mushrooms || []).filter(m => !m.collected).map(m => ({ x: m.x, y: m.y, z: m.z !== undefined ? m.z : 1 })),
            keys: (this.keys || []).filter(k => !k.collected).map(k => ({ x: k.x, y: k.y, z: k.z !== undefined ? k.z : 1, color: k.color || 'yellow' })),
            collectedKeyColors: new Set((this.keys || []).filter(k => k.collected).map(k => k.color || 'yellow')),
            blocks: (this.blocks || []).map(b => ({ x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1, id: b.id })),
            switches: (this.switches || []).map(s => ({ ...s })),
            tGateRots: (this.tGateRots || []).slice(),
            cracked: (this.cracked || []).map(c => ({ x: c.x, y: c.y, z: c.z !== undefined ? c.z : 1, broken: c.broken || false, stepped: c.stepped || false })),
            usedBalloons: new Set(this.usedBalloons || []),
            portalStraightDir: this._portalStraightDir ? { ...this._portalStraightDir } : null,
            grassMoves: this.grassMoves || 0,
            marsVisited: this._marsVisited ? [...this._marsVisited] : [],
            moves: this.moves,
            parent: null,
            viaDir: null
        };
        const startMoves = this.moves;
        const reconstructPath = (st) => {
            const out = [];
            let n = st;
            while (n && n.parent) { out.push(n.viaDir); n = n.parent; }
            out.reverse();
            return out;
        };

        // Solo la paridad de un switch toggle influye en el futuro si una compuerta
        // L o una switchDoor lo referencia; los demas toggles (p. ej. sw_t2/sw_t3
        // que solo rotan T) no deben partir el estado: la rotacion ya va en tgStr.
        const relevantSwIds = new Set();
        for (const lg of lvl.lGates || []) if (lg.switchId) relevantSwIds.add(lg.switchId);
        for (const sd of lvl.switchDoors || []) {
            if (sd.switchId || sd.id) relevantSwIds.add(sd.switchId || sd.id);
            if (sd.color) for (const s of lvl.switches || []) if (s.color === sd.color) relevantSwIds.add(s.id);
        }
        function stateKey(s) {
            // Cuerpo como códigos de celda (exacto; corridos +1000 para no
            // pisar los separadores ',' ';' '|').
            let bodyStr = '';
            for (let i = 0; i < s.snake.length; i++) {
                const p = s.snake[i];
                bodyStr += String.fromCharCode(1000 + (p.x + p.y * HW + gz(p) * HW * HH));
            }
            // Frutas/bloques/hongos/cracked/switches conservan siempre el
            // orden del arreglo (solo se filtran o mutan en el lugar), así
            // que no hace falta sort(): la igualdad de estados no cambia.
            const fruitStr = s.fruits.map(f => `${f.x},${f.y},${f.z}`).join(';');
            const blockStr = s.blocks.map(b => `${b.x},${b.y},${b.z}`).join(';');
            const keyStr = Array.from(s.collectedKeyColors).sort().join(';');
            const swStr = (s.switches || []).filter(sw => sw.activated && (!sw.toggle || relevantSwIds.has(sw.id))).map(sw => sw.id).join(';');
            const tgStr = (s.tGateRots || []).join(',');
            const shroomStr = (s.mushrooms || []).map(m => `${m.x},${m.y},${gz(m)}`).join(';');
            const crackStr = (s.cracked || []).map(c => `${c.x},${c.y},${gz(c)}:${c.stepped ? 1 : 0}${c.broken ? 1 : 0}`).join(';');
            const psStr = s.portalStraightDir ? `${s.portalStraightDir.x},${s.portalStraightDir.y}` : '';
            const ubStr = s.usedBalloons ? Array.from(s.usedBalloons).sort().join(';') : '';
            return `${bodyStr}|${fruitStr}|${blockStr}|${keyStr}|${swStr}|${tgStr}|${shroomStr}|${crackStr}|${psStr}|${ubStr}` + (marsDots ? '|m' + (s.marsVisited || []).slice().sort().join(';') : '');
        }

        const gz = (p) => (p && p.z !== undefined ? p.z : 1);

        // --- Heuristica por distancias reales de la topologia del nivel ---
        // BFS sin obstaculos dinamicos (puertas, cajas, serpiente) sobre las
        // casillas caminables de cada piso y los transportes (rampas, huecos,
        // portales, globos y cohetes, coste 1). Las aristas se tratan como no
        // dirigidas para obtener una cota inferior simetrica admisible.
        const HW = lvl.width, HH = lvl.height;
        const NODES = 5 * HW * HH;
        const nkey = (x, y, z) => ((z * HH + y) * HW + x);
        const graphAdj = Array.from({ length: NODES }, () => []);
        const addEdge = (ka, kb) => {
            if (!graphAdj[ka].includes(kb)) { graphAdj[ka].push(kb); graphAdj[kb].push(ka); }
        };
        // Adyacencia REVERTIDA para los transportes dirigidos (globos/cohetes):
        // los BFS de distancias salen de cada objetivo y siguen predecesores,
        // asi dist[N] es el costo REAL dirigido de N -> objetivo.
        const revAdj = Array.from({ length: NODES }, () => []);
        const addRevEdge = (pred, cur) => {
            if (!revAdj[cur].includes(pred)) revAdj[cur].push(pred);
        };
        const addBidirRev = (ka, kb) => { addRevEdge(ka, kb); addRevEdge(kb, ka); };
        const wallMask = new Uint8Array(NODES);
        for (const w of lvl.walls || []) {
            const zs = (w.z === undefined || w.allZ) ? [0, 1, 2] : [w.z];
            for (const z of zs) if (z >= 0 && z <= 4) wallMask[nkey(w.x, w.y, z)] = 1;
        }
        const walkMask = new Uint8Array(NODES);
        const crumbleMask = new Uint8Array(NODES);
        for (const c of lvl.crumble || []) if (c.x >= 0 && c.x < HW && c.y >= 0 && c.y < HH) crumbleMask[nkey(c.x, c.y, 0)] = 1;
        for (let y = 0; y < HH; y++) for (let x = 0; x < HW; x++) {
            if (!wallMask[nkey(x, y, 0)] && !crumbleMask[nkey(x, y, 0)]) walkMask[nkey(x, y, 0)] = 1;
            if (!wallMask[nkey(x, y, 1)]) walkMask[nkey(x, y, 1)] = 1;
        }
        for (const b of lvl.bridges || []) walkMask[nkey(b.x, b.y, 2)] = 1;
        for (const d of lvl.decks || []) {
            if (d.z === undefined || d.z === 2) walkMask[nkey(d.x, d.y, 2)] = 1;
            if (d.z === 3) walkMask[nkey(d.x, d.y, 3)] = 1;
        }
        for (const r of lvl.ramps || []) {
            const z1 = r.z1 !== undefined ? r.z1 : 1, z2 = r.z2 !== undefined ? r.z2 : 2;
            if (z1 === 2) walkMask[nkey(r.x1, r.y1, 2)] = 1;
            if (z2 === 2) walkMask[nkey(r.x2, r.y2, 2)] = 1;
            if (z1 === 3) walkMask[nkey(r.x1, r.y1, 3)] = 1;
            if (z2 === 3) walkMask[nkey(r.x2, r.y2, 3)] = 1;
        }
        for (const dh of lvl.dropHoles || []) {
            const a = dh.fromZ !== undefined ? dh.fromZ : (dh.z !== undefined ? dh.z : 1), b = dh.toZ !== undefined ? dh.toZ : 0;
            if (a === 2 || b === 2) walkMask[nkey(dh.x, dh.y, 2)] = 1;
            if (a === 3 || b === 3) walkMask[nkey(dh.x, dh.y, 3)] = 1;
        }
        for (const s of lvl.scaffolds || []) walkMask[nkey(s.x, s.y, 3)] = 1;
        for (const m of lvl.moonTiles || []) walkMask[nkey(m.x, m.y, 4)] = 1;
        for (const tg of lvl.tGates || []) if (tg.x >= 0 && tg.x < HW && tg.y >= 0 && tg.y < HH) walkMask[nkey(tg.x, tg.y, 4)] = 0;
        for (const lg of lvl.lGates || []) if (lg.x >= 0 && lg.x < HW && lg.y >= 0 && lg.y < HH) walkMask[nkey(lg.x, lg.y, 4)] = 0;
        const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (let z = 0; z <= 4; z++) for (let y = 0; y < HH; y++) for (let x = 0; x < HW; x++) {
            const ka = nkey(x, y, z);
            if (!walkMask[ka]) continue;
            for (const [dx, dy] of DIRS4) {
                const nx = x + dx, ny = y + dy;
                if (nx < 0 || ny < 0 || nx >= HW || ny >= HH) continue;
                const kb = nkey(nx, ny, z);
                if (walkMask[kb]) { addEdge(ka, kb); addBidirRev(ka, kb); }
            }
        }
        for (const r of lvl.ramps || []) {
            const z1 = r.z1 !== undefined ? r.z1 : 1, z2 = r.z2 !== undefined ? r.z2 : 2;
            addEdge(nkey(r.x1, r.y1, z1), nkey(r.x2, r.y2, z2));
            addBidirRev(nkey(r.x1, r.y1, z1), nkey(r.x2, r.y2, z2));
        }
        for (const dh of lvl.dropHoles || []) {
            const a = dh.fromZ !== undefined ? dh.fromZ : (dh.z !== undefined ? dh.z : 1), b = dh.toZ !== undefined ? dh.toZ : 0;
            addEdge(nkey(dh.x, dh.y, a), nkey(dh.x, dh.y, b));
            addBidirRev(nkey(dh.x, dh.y, a), nkey(dh.x, dh.y, b));
        }
        for (const p of lvl.portals || []) {
            const z1 = p.z1 !== undefined ? p.z1 : 1, z2 = p.z2 !== undefined ? p.z2 : 1;
            addEdge(nkey(p.x1, p.y1, z1), nkey(p.x2, p.y2, z2));
            addBidirRev(nkey(p.x1, p.y1, z1), nkey(p.x2, p.y2, z2));
        }
        for (const b of lvl.balloons || []) {
            const z1 = b.z1 !== undefined ? b.z1 : 1, z2 = b.z2 !== undefined ? b.z2 : 2;
            addEdge(nkey(b.x1, b.y1, z1), nkey(b.x2, b.y2, z2));
            // Dirigido como en step(): globo/cohete/resorte solo (x1,z1)->(x2,z2);
            // cuerda/paracaidas solo vuelve (x2,z2)->(x1,z1).
            if (b.kind === 'rope' || b.kind === 'parachute') addRevEdge(nkey(b.x2, b.y2, z2), nkey(b.x1, b.y1, z1));
            else addRevEdge(nkey(b.x1, b.y1, z1), nkey(b.x2, b.y2, z2));
        }
        const bfsDist = (startKey) => {
            const dmap = new Int16Array(NODES).fill(-1);
            dmap[startKey] = 0;
            const q = [startKey];
            for (let qi = 0; qi < q.length; qi++) {
                const k = q[qi], nd = dmap[k] + 1;
                const adj = revAdj[k];
                for (let ai = 0; ai < adj.length; ai++) {
                    const nb = adj[ai];
                    if (dmap[nb] === -1) { dmap[nb] = nd; q.push(nb); }
                }
            }
            return dmap;
        };
        const hPtsKey = (p) => nkey(p.x, p.y, gz(p));
        const distMaps = new Map();
        for (const f of startState.fruits) { const k = hPtsKey(f); if (!distMaps.has(k)) distMaps.set(k, bfsDist(k)); }
        if (lvl.exit) {
            const k = hPtsKey({ x: lvl.exit.x, y: lvl.exit.y, z: lvl.exit.z });
            if (!distMaps.has(k)) distMaps.set(k, bfsDist(k));
        }
        if (opts && opts.endCell) {
            const k = hPtsKey(opts.endCell);
            if (!distMaps.has(k)) distMaps.set(k, bfsDist(k));
        }
        const exitHKey = lvl.exit ? hPtsKey({ x: lvl.exit.x, y: lvl.exit.y, z: lvl.exit.z }) : -1;
        const topoDist = (a, b) => {
            const ka = hPtsKey(a), kb = hPtsKey(b);
            let mb = distMaps.get(kb);
            if (mb) { const d = mb[ka]; if (d >= 0) return d; }
            mb = distMaps.get(ka);
            if (mb) { const d = mb[kb]; if (d >= 0) return d; }
            return 0;
        };

        function heuristic(s) {
            const head = s.snake[0];
            if (opts && (opts.targetFruit || opts.endCell) && !opts.requiredFruits) {
                let hh = 0;
                let from = head;
                if (opts.targetFruit) { hh += topoDist(head, opts.targetFruit); from = opts.targetFruit; }
                if (opts.endCell) hh += topoDist(from, opts.endCell);
                return hh;
            }
            let fruitList = s.fruits;
            let endKey = exitHKey;
            let useEnd = !!lvl.exit;
            if (opts && opts.requiredFruits) {
                fruitList = s.fruits.filter(f => opts.requiredFruits.some(r => r.x === f.x && r.y === f.y && gz(f) === (r.z !== undefined ? r.z : 1)));
                if (opts.endCell) { endKey = hPtsKey(opts.endCell); useEnd = true; }
                else useEnd = false;
            }
            if (fruitList.length > 0 || useEnd) {
                const n = fruitList.length + 1 + (useEnd ? 1 : 0);
                const keys = new Array(n);
                keys[0] = hPtsKey(head);
                for (let i = 0; i < fruitList.length; i++) keys[i + 1] = hPtsKey(fruitList[i]);
                if (useEnd) keys[n - 1] = endKey;
                const inTree = new Uint8Array(n); inTree[0] = 1;
                const bestTo = new Int32Array(n).fill(0x7fffffff);
                for (let b = 1; b < n; b++) {
                    let mb = distMaps.get(keys[b]);
                    const d = mb ? mb[keys[0]] : -1;
                    bestTo[b] = d >= 0 ? d : 0;
                }
                let total = 0;
                for (let added = 1; added < n; added++) {
                    let best = 0x7fffffff, bi = -1;
                    for (let b = 1; b < n; b++) if (!inTree[b] && bestTo[b] < best) { best = bestTo[b]; bi = b; }
                    if (bi < 0) break;
                    inTree[bi] = 1; total += best;
                    const mb = distMaps.get(keys[bi]);
                    for (let b = 1; b < n; b++) if (!inTree[b]) {
                        let d = mb ? mb[keys[b]] : -1;
                        const mb2 = distMaps.get(keys[b]);
                        const dRev = mb2 ? mb2[keys[bi]] : -1;
                        if (dRev >= 0 && (d < 0 || dRev < d)) d = dRev;
                        if (d >= 0 && d < bestTo[b]) bestTo[b] = d;
                    }
                }
                return total;
            } else if (lvl.exit) {
                return topoDist(head, { x: lvl.exit.x, y: lvl.exit.y, z: lvl.exit.z !== undefined ? lvl.exit.z : 1 });
            }
            return 0;
        }

        const visited = new Map();
        const dirs = [
            { x: 1, y: 0, name: 'right', label: 'Derecha ➔' },
            { x: -1, y: 0, name: 'left', label: 'Izquierda ⬅' },
            { x: 0, y: 1, name: 'down', label: 'Abajo ⬇' },
            { x: 0, y: -1, name: 'up', label: 'Arriba ⬆' }
        ];

        // Cola de prioridad (min-heap binario) en lugar del antiguo barrido
        // lineal de 35 elementos: explora mucho mejor con el mismo presupuesto.
        const heap = [];
        const heapLess = (a, b) => (a.priority !== b.priority) ? (a.priority < b.priority) : ((a.depth || 0) > (b.depth || 0));
        const heapPush = (item) => {
            if (item.depth === undefined) item.depth = item.state ? (item.state.moves || 0) : 0;
            heap.push(item);
            let i = heap.length - 1;
            while (i > 0) {
                const parent = (i - 1) >> 1;
                if (!heapLess(heap[i], heap[parent])) break;
                [heap[parent], heap[i]] = [heap[i], heap[parent]];
                i = parent;
            }
        };
        const heapPop = () => {
            const top = heap[0];
            const last = heap.pop();
            if (heap.length > 0) {
                heap[0] = last;
                let i = 0;
                for (; ;) {
                    const left = i * 2 + 1;
                    const right = left + 1;
                    let smallest = i;
                    if (left < heap.length && heapLess(heap[left], heap[smallest])) smallest = left;
                    if (right < heap.length && heapLess(heap[right], heap[smallest])) smallest = right;
                    if (smallest === i) break;
                    [heap[smallest], heap[i]] = [heap[i], heap[smallest]];
                    i = smallest;
                }
            }
            return top;
        };
        heapPush({ state: startState, priority: weight * heuristic(startState) });

        // El presupuesto real del nivel manda: no tiene sentido sugerir una
        // ruta que agote los movimientos antes de alcanzar la salida.
        const maxAllowed = this.maxMoves || Infinity;
        let iterations = 0;

        while (heap.length > 0 && iterations < maxStates) {
            iterations++;
            if (iterations % 1200 === 0) yield;
            const { state: cur } = heapPop();
            if (typeof process !== "undefined" && process.env && process.env.SOLVER_TRACE && iterations % 100000 === 0) {
                console.log("[solver] iter=" + iterations + " heap=" + heap.length + " visited=" + visited.size + " g=" + cur.moves + " fruits=" + cur.fruits.length + " head=" + cur.snake[0].x + "," + cur.snake[0].y + "," + gz(cur.snake[0]));
            }

            const key = stateKey(cur);
            const knownCost = visited.get(key);
            // Reapertura: solo se descarta si ya se exploró con menos movimientos
            if (knownCost !== undefined && knownCost <= cur.moves) continue;
            visited.set(key, cur.moves);

            const head = cur.snake[0];
            const neck = cur.snake.length > 1 ? cur.snake[1] : null;

            // Meta de segmento (planificador guiado): comer la fruta objetivo
            // o llegar a la celda destino, sin exigir el resto del nivel.
            if (cur.moves > startMoves && opts && opts.targetFruit && !cur.portalStraightDir &&
                !cur.fruits.some(f => f.x === opts.targetFruit.x && f.y === opts.targetFruit.y && gz(f) === (opts.targetFruit.z !== undefined ? opts.targetFruit.z : 1))) {
                return reconstructPath(cur);
            }
            if (cur.moves > startMoves && opts && opts.requiredFruits && !cur.portalStraightDir &&
                !opts.requiredFruits.some(r => cur.fruits.some(f => f.x === r.x && f.y === r.y && gz(f) === (r.z !== undefined ? r.z : 1))) &&
                (!opts.endCell || (head.x === opts.endCell.x && head.y === opts.endCell.y && gz(head) === (opts.endCell.z !== undefined ? opts.endCell.z : 1)))) {
                return reconstructPath(cur);
            }
            if (cur.moves > startMoves && opts && opts.endCell &&
                head.x === opts.endCell.x && head.y === opts.endCell.y && gz(head) === (opts.endCell.z !== undefined ? opts.endCell.z : 1) &&
                (!opts.requireAllFruits || (opts.requiredFruits
                    ? !opts.requiredFruits.some(r => cur.fruits.some(f => f.x === r.x && f.y === r.y && gz(f) === (r.z !== undefined ? r.z : 1)))
                    : cur.fruits.length === 0))) {
                return reconstructPath(cur);
            }
            // Meta: se comprueba al extraer del heap (no al generar), así la
            // primera ruta encontrada es la de menos movimientos.
            if (cur.moves > startMoves && lvl.exit && cur.fruits.length === 0 &&
                head.x === lvl.exit.x && head.y === lvl.exit.y &&
                gz(head) === (lvl.exit.z !== undefined ? lvl.exit.z : 1)) {
                if (typeof process !== "undefined" && process.env && process.env.SOLVER_DEBUG) {
                    console.log("[solver] solved: iterations=" + iterations + " moves=" + cur.path.length + " visited=" + visited.size);
                }
                return reconstructPath(cur);
            }

            for (const d of dirs) {
                if (cur.portalStraightDir && !(d.x === cur.portalStraightDir.x && d.y === cur.portalStraightDir.y)) continue;
                if (neck && head.x + d.x === neck.x && head.y + d.y === neck.y && gz(head) === gz(neck)) continue;

                let nextX = head.x + d.x;
                let nextY = head.y + d.y;
                let nextZ = head.z !== undefined ? head.z : 1;

                let viaRampS = false;
                // 1. Ramps & Vertical Holes
                if (lvl.ramps) {
                    for (const r of lvl.ramps) {
                        if (head.x === r.x1 && head.y === r.y1 && nextZ === r.z1 && nextX === r.x2 && nextY === r.y2) {
                            viaRampS = true; nextZ = r.z2; break;
                        } else if (head.x === r.x2 && head.y === r.y2 && nextZ === r.z2 && nextX === r.x1 && nextY === r.y1) {
                            viaRampS = true; nextZ = r.z1; break;
                        }

                        const isVerticalWell = r.x1 === r.x2 && r.y1 === r.y2;
                        const isCryptHole = isVerticalWell &&
                            ((r.z1 === 0 && r.z2 === 1) || (r.z1 === 1 && r.z2 === 0));
                        if (isCryptHole) {
                            const low = r.z1 === 0 ? { x: r.x1, y: r.y1 } : { x: r.x2, y: r.y2 };
                            const high = r.z1 === 1 ? { x: r.x1, y: r.y1 } : { x: r.x2, y: r.y2 };
                            if ((nextX === high.x && nextY === high.y) || (nextX === low.x && nextY === low.y)) {
                                nextZ = nextZ === 1 ? 0 : 1; break;
                            }
                        }
                    }
                }

                const preHole = { x: nextX, y: nextY, z: nextZ };
                let holeToggled = false;
                // 2. Drop holes
                if (lvl.dropHoles) {
                    const dh = lvl.dropHoles.find(h => {
                        const hf = h.fromZ !== undefined ? h.fromZ : (h.z !== undefined ? h.z : 1);
                        const ht = h.toZ !== undefined ? h.toZ : 0;
                        return h.x === nextX && h.y === nextY && (nextZ === hf || nextZ === ht);
                    });
                    if (dh) {
                        const hf = dh.fromZ !== undefined ? dh.fromZ : (dh.z !== undefined ? dh.z : 1);
                        const ht = dh.toZ !== undefined ? dh.toZ : 0;
                        nextZ = nextZ === hf ? ht : hf;
                        holeToggled = true;
                    }
                    // Sin salida diagonal desde el fondo del hueco (igual que step).
                }
                // Piso que se cae en el sotano (igual que step): paso letal.
                if (lvl.crumble && nextZ === 0 && lvl.crumble.some(c => c.x === nextX && c.y === nextY)) {
                    continue;
                }

                // Colision lateral con la subida (espejo de step)
                if (lvl.ramps && lvl.ramps.length) {
                    let rampSideBlocked = false;
                    for (const r of lvl.ramps) {
                        const rz1 = r.z1 !== undefined ? r.z1 : 1, rz2 = r.z2 !== undefined ? r.z2 : 2;
                        if (rz1 === rz2) continue;
                        const low = rz1 < rz2 ? { x: r.x1, y: r.y1, z: rz1 } : { x: r.x2, y: r.y2, z: rz2 };
                        const high = rz1 < rz2 ? { x: r.x2, y: r.y2, z: rz2 } : { x: r.x1, y: r.y1, z: rz1 };
                        if (nextZ !== low.z || viaRampS) continue;
                        const dotSide = d.x * (high.x - low.x) + d.y * (high.y - low.y);
                        if (dotSide === 0 && nextX === low.x && nextY === low.y) { rampSideBlocked = true; break; }
                    }
                    if (rampSideBlocked) continue;
                }

                // Rampas (espejo de step): bajar y subir siempre permitido, sin alineacion

                // 3. Rejas/barandillas perimetrales de puentes elevados (colisión física)
                if (cur.snake[0] && gz(cur.snake[0]) === 2 && nextZ === 2) {
                    const onBridge = (lvl.bridges && lvl.bridges.some(b => b.x === nextX && b.y === nextY)) ||
                        (lvl.decks && lvl.decks.some(d => d.x === nextX && d.y === nextY && (d.z === undefined || d.z === 2)));
                    if (!onBridge || this._elevatedClass(head.x, head.y) !== this._elevatedClass(nextX, nextY)) continue; // Bloqueado por la reja del puente elevado (o cambio de clase pasarela/cielo)
                }
                if (cur.snake[0] && gz(cur.snake[0]) === 3 && nextZ === 3 && !this.isScaffoldWalkable(nextX, nextY)) continue;
                if (cur.snake[0] && gz(cur.snake[0]) === 4 && nextZ === 4 && !this.isMoonWalkable(nextX, nextY)) continue;

                if (nextX < 0 || nextX >= lvl.width || nextY < 0 || nextY >= lvl.height) continue;
                if (lvl.walls && lvl.walls.some(w => w.x === nextX && w.y === nextY && (w.z === nextZ || (nextZ <= 2 && (w.z === undefined || w.allZ))))) continue;
                if (this.isLGateBlocked(nextX, nextY, nextZ, cur.switches, cur.tGateRots)) continue;

                if (lvl.doors) {
                    const door = lvl.doors.find(dr => dr.x === nextX && dr.y === nextY && (dr.z === undefined || dr.z === nextZ));
                    if (door && (!cur.collectedKeyColors.has(door.color || 'yellow') || (door.fdx !== undefined && (d.x * door.fdx + d.y * (door.fdy || 0) === 0)))) continue;
                }

                if (lvl.switchDoors) {
                    const sDoor = lvl.switchDoors.find(sd => sd.x === nextX && sd.y === nextY && (sd.z === undefined || sd.z === nextZ));
                    if (sDoor) {
                        if (sDoor.fdx !== undefined && (d.x * sDoor.fdx + d.y * (sDoor.fdy || 0) === 0)) continue;
                        const sw = (cur.switches || []).find(s => s.id === (sDoor.switchId || sDoor.id) || (sDoor.color && s.color === sDoor.color));
                        if (!sw || !sw.activated) continue;
                    }
                }

                let nextBlocks = cur.blocks;
                let blockIdx = -1;
                for (let bi2 = 0; bi2 < cur.blocks.length; bi2++) {
                    const bb = cur.blocks[bi2];
                    if (bb.x === nextX && bb.y === nextY && gz(bb) === nextZ) { blockIdx = bi2; break; }
                }
                if (blockIdx >= 0) {
                    const blockAtTarget = cur.blocks[blockIdx];
                    const bDestX = nextX + d.x;
                    const bDestY = nextY + d.y;
                    let bDestZ = nextZ;
                    if (lvl.ramps) {
                        for (const r of lvl.ramps) {
                            if (blockAtTarget.x === r.x1 && blockAtTarget.y === r.y1 && gz(blockAtTarget) === r.z1 && bDestX === r.x2 && bDestY === r.y2) {
                                bDestZ = r.z2; break;
                            } else if (blockAtTarget.x === r.x2 && blockAtTarget.y === r.y2 && gz(blockAtTarget) === r.z2 && bDestX === r.x1 && bDestY === r.y1) {
                                bDestZ = r.z1; break;
                            }
                        }
                    }
                    if (lvl.dropHoles) {
                        const dhB = lvl.dropHoles.find(h => {
                            const hf = h.fromZ !== undefined ? h.fromZ : (h.z !== undefined ? h.z : 1);
                            const ht = h.toZ !== undefined ? h.toZ : 1;
                            return h.x === bDestX && h.y === bDestY && (bDestZ === hf || bDestZ === ht);
                        });
                        if (dhB) {
                            const hf = dhB.fromZ !== undefined ? dhB.fromZ : (dhB.z !== undefined ? dhB.z : 1);
                            const ht = dhB.toZ !== undefined ? dhB.toZ : 1;
                            bDestZ = bDestZ === hf ? ht : hf;
                        }
                    }
                    // Mismas reglas que step()/isTileFreeForBlock para el destino del bloque
                    const destFreeForBlock = (x, y, z) => {
                        if (x < 0 || x >= lvl.width || y < 0 || y >= lvl.height) return false;
                        if (z === 3 && !this.isScaffoldWalkable(x, y)) return false;
                        if (z === 4 && !this.isMoonWalkable(x, y)) return false;
                        if (z === 2 && (lvl.bridges || lvl.decks) && !this.isElevatedWalkable(x, y)) return false;
                        if (lvl.walls && lvl.walls.some(w => w.x === x && w.y === y && (w.z === z || (z <= 2 && (w.z === undefined || w.allZ))))) return false;
                        if (this.isLGateBlocked(x, y, z, cur.switches, cur.tGateRots)) return false;
                        if (lvl.doors && lvl.doors.some(dr => dr.x === x && dr.y === y && (dr.z === undefined || dr.z === z) && !cur.collectedKeyColors.has(dr.color || 'yellow'))) return false;
                        if (lvl.switchDoors) {
                            for (const sd of lvl.switchDoors) {
                                if (sd.x !== x || sd.y !== y || !(sd.z === undefined || sd.z === z)) continue;
                                const sw = (cur.switches || []).find(sw2 => sw2.id === (sd.switchId || sd.id) || (sd.color && sw2.color === sd.color));
                                if (sw && !sw.activated) return false;
                            }
                        }
                        if (cur.cracked && cur.cracked.some(c => c.broken && c.x === x && c.y === y && gz(c) === z)) return false;
                        if (nextBlocks.some(b => b.x === x && b.y === y && gz(b) === z)) return false;
                        if (lvl.hazards && lvl.hazards.some(hz => hz.x === x && hz.y === y && (hz.z === undefined || hz.z === z))) return false;
                        if (cur.snake.some(p2 => p2.x === x && p2.y === y && gz(p2) === z)) return false;
                        if (lvl.exit && lvl.exit.x === x && lvl.exit.y === y && gz(lvl.exit) === z) return false;
                        if (lvl.balloons && lvl.balloons.some((b, bi) => {
                            const z1 = b.z1 !== undefined ? b.z1 : 1;
                            const z2 = b.z2 !== undefined ? b.z2 : 1;
                            if (b.kind === 'rocket' || b.kind === 'parachute' || b.kind === 'ufo') {
                                return b.x1 === x && b.y1 === y && z1 === z;
                            }
                            const bKey = b.id || `${bi}:${b.x1},${b.y1},${z1}`;
                            const used = !!(cur.usedBalloons && cur.usedBalloons.has(bKey));
                            return used ? (b.x2 === x && b.y2 === y && z2 === z) : (b.x1 === x && b.y1 === y && z1 === z);
                        })) return false;
                        if (lvl.ramps) {
                            for (const r of lvl.ramps) {
                                const rz1 = r.z1 !== undefined ? r.z1 : 1, rz2 = r.z2 !== undefined ? r.z2 : 2;
                                if (rz1 === rz2) continue;
                                const rLow = rz1 < rz2 ? { x: r.x1, y: r.y1, z: rz1 } : { x: r.x2, y: r.y2, z: rz2 };
                                const rHigh = rz1 < rz2 ? { x: r.x2, y: r.y2, z: rz2 } : { x: r.x1, y: r.y1, z: rz1 };
                                if (z !== rLow.z) continue;
                                if (d.x * (rHigh.x - rLow.x) + d.y * (rHigh.y - rLow.y) === 0 &&
                                    (x === rLow.x && y === rLow.y)) return false;
                            }
                        }
                        return true;
                    };
                    if (bDestZ === 2 && (lvl.bridges || lvl.decks)) {
                        const classMismatch = this._elevatedClass(blockAtTarget.x, blockAtTarget.y) !== this._elevatedClass(bDestX, bDestY);
                        if (!this.isElevatedWalkable(bDestX, bDestY) || classMismatch) {
                            if (destFreeForBlock(bDestX, bDestY, 1)) bDestZ = 1;
                            else if (classMismatch) continue;
                        }
                    }
                    if (!destFreeForBlock(bDestX, bDestY, bDestZ)) continue;
                    nextBlocks = cur.blocks.slice();
                    nextBlocks[blockIdx] = { ...blockAtTarget, x: bDestX, y: bDestY, z: bDestZ };
                }

                // Estacion de transporte prohibido (planificador): pisarla
                // dispararia el vuelo real, asi que el paso no existe.
                if (opts && opts.forbidBalloonIds && lvl.balloons) {
                    let hitsForbidden = false;
                    for (let bi = 0; bi < lvl.balloons.length; bi++) {
                        const b = lvl.balloons[bi];
                        const bZ1 = b.z1 !== undefined ? b.z1 : 1, bZ2 = b.z2 !== undefined ? b.z2 : 2;
                        const bk = b.id || `${bi}:${b.x1},${b.y1},${bZ1}`;
                        if (!opts.forbidBalloonIds.includes(bk)) continue;
                        const trig = (b.kind === 'rope' || b.kind === 'parachute')
                            ? (b.x2 === nextX && b.y2 === nextY && nextZ === bZ2)
                            : (b.x1 === nextX && b.y1 === nextY && nextZ === bZ1);
                        if (trig) { hitsForbidden = true; break; }
                    }
                    if (hitsForbidden) continue;
                }
                const preBalloon = { x: nextX, y: nextY, z: nextZ };
                let balloonUsed = false;
                let nextUsedBalloons = cur.usedBalloons || new Set();
                // Solver Balloon Check (espeja step(): el destino debe estar
                // libre -sin muro, puerta cerrada ni bloque- o el vuelo no sale)
                if (lvl.balloons) {
                    let balloonBlocked = false;
                    for (let bi = 0; bi < lvl.balloons.length; bi++) {
                        const b = lvl.balloons[bi];
                        const bZ1 = b.z1 !== undefined ? b.z1 : 1;
                        const bZ2 = b.z2 !== undefined ? b.z2 : 2;
                        const bKey = b.id || `${bi}:${b.x1},${b.y1},${bZ1}`;
                        if (opts && opts.forbidBalloonIds && opts.forbidBalloonIds.includes(bKey)) continue;
                        if ((!b.kind || b.kind === "balloon") && nextUsedBalloons.has(bKey)) {
                            // El globo ya se fue: la casilla de salida queda libre.
                            continue;
                        }
                        let bDest = null;
                        // kind: rocket 1->2, rope/parachute 2->1, balloon 1->2, sin kind = resorte 1 uso 1->2
                        if (b.x1 === nextX && b.y1 === nextY && nextZ === bZ1) { if (b.kind !== "rope" && b.kind !== "parachute") bDest = { x: b.x2, y: b.y2, z: bZ2 }; }
                        else if (b.x2 === nextX && b.y2 === nextY && nextZ === bZ2) { if (b.kind && b.kind !== "rocket" && b.kind !== "balloon" && b.kind !== "ufo") bDest = { x: b.x1, y: b.y1, z: bZ1 }; }
                        if (!bDest) continue;
                        if (b.kind === "ufo" && marsDots) {
                            const mv0 = cur.marsVisited || [];
                            const complete0 = (lvl.marsPath || []).every(c => { const k = c[0] + "," + c[1]; return mv0.includes(k) || k === (b.x1 + "," + b.y1); });
                            if (!complete0) { balloonBlocked = true; break; }
                        }
                        balloonUsed = true;
                        if (!b.kind || b.kind === "balloon") {
                            if (nextUsedBalloons === cur.usedBalloons) nextUsedBalloons = new Set(nextUsedBalloons);
                            nextUsedBalloons.add(bKey);
                        }
                        let destFree = bDest.x >= 0 && bDest.x < lvl.width && bDest.y >= 0 && bDest.y < lvl.height;
                        if (destFree && lvl.walls && lvl.walls.some(w => w.x === bDest.x && w.y === bDest.y && (w.z === bDest.z || (bDest.z <= 2 && (w.z === undefined || w.allZ))))) destFree = false;
                        if (destFree && lvl.doors) {
                            const dr = lvl.doors.find(dr2 => dr2.x === bDest.x && dr2.y === bDest.y && (dr2.z === undefined || dr2.z === bDest.z));
                            if (dr && !cur.collectedKeyColors.has(dr.color || 'yellow')) destFree = false;
                        }
                        if (destFree && lvl.switchDoors) {
                            const sd = lvl.switchDoors.find(sd2 => sd2.x === bDest.x && sd2.y === bDest.y && (sd2.z === undefined || sd2.z === bDest.z));
                            if (sd) {
                                const sw = (cur.switches || []).find(s2 => s2.id === (sd.switchId || sd.id) || (sd.color && s2.color === sd.color));
                                if (!sw || !sw.activated) destFree = false;
                            }
                        }
                        if (destFree && nextBlocks.some(bb => bb.x === bDest.x && bb.y === bDest.y && gz(bb) === bDest.z)) destFree = false;
                        if (!destFree) { balloonBlocked = true; break; }
                        nextX = bDest.x; nextY = bDest.y; nextZ = bDest.z; break;
                    }
                    if (balloonBlocked) continue;
                }

                const prePortal = { x: nextX, y: nextY, z: nextZ };
                let portalUsed = false;
                let nextPortalStraightDir = null;
                // Espeja step(): tras un vuelo en globo el movimiento termina
                // al aterrizar (sin encadenar portal en el mismo paso).
                if (!balloonUsed && lvl.portals) {
                    let portalBlocked = false;
                    for (const p of lvl.portals) {
                        const pZ1 = p.z1 !== undefined ? p.z1 : 1;
                        const pZ2 = p.z2 !== undefined ? p.z2 : 1;
                        const match1 = p.x1 === nextX && p.y1 === nextY && nextZ === pZ1;
                        const match2 = !match1 && p.x2 === nextX && p.y2 === nextY && nextZ === pZ2;
                        if (!match1 && !match2) continue;
                        const allowed = match1 ? p.a1 : p.a2;
                        if (allowed && !(d.x === allowed[0] && d.y === allowed[1])) { portalBlocked = true; break; }
                        // Espeja step(): destino del portal libre de muros,
                        // puertas cerradas y bloques (nextBlocks ya empujado).
                        const pDestX = match1 ? p.x2 : p.x1, pDestY = match1 ? p.y2 : p.y1, pDestZ = match1 ? pZ2 : pZ1;
                        let pFree = pDestX >= 0 && pDestX < lvl.width && pDestY >= 0 && pDestY < lvl.height;
                        if (pFree && lvl.walls && lvl.walls.some(w => w.x === pDestX && w.y === pDestY && (w.z === pDestZ || (pDestZ <= 2 && (w.z === undefined || w.allZ))))) pFree = false;
                        if (pFree && lvl.doors) {
                            const dr = lvl.doors.find(dr2 => dr2.x === pDestX && dr2.y === pDestY && (dr2.z === undefined || dr2.z === pDestZ));
                            if (dr && !cur.collectedKeyColors.has(dr.color || 'yellow')) pFree = false;
                        }
                        if (pFree && lvl.switchDoors) {
                            const sd = lvl.switchDoors.find(sd2 => sd2.x === pDestX && sd2.y === pDestY && (sd2.z === undefined || sd2.z === pDestZ));
                            if (sd) {
                                const sw = (cur.switches || []).find(s2 => s2.id === (sd.switchId || sd.id) || (sd.color && s2.color === sd.color));
                                if (!sw || !sw.activated) pFree = false;
                            }
                        }
                        if (pFree && nextBlocks.some(bb => bb.x === pDestX && bb.y === pDestY && gz(bb) === pDestZ)) pFree = false;
                        if (!pFree) { portalBlocked = true; break; }
                        portalUsed = true;
                        const exitArrow = match1 ? p.a2 : p.a1;
                        nextPortalStraightDir = exitArrow ? { x: exitArrow[0], y: exitArrow[1] } : (allowed ? { x: allowed[0], y: allowed[1] } : { x: d.x, y: d.y });
                        nextX = pDestX; nextY = pDestY; nextZ = pDestZ;
                        break;
                    }
                    if (portalBlocked) continue;
                }

                let nextMarsVisited = cur.marsVisited || [];
                if (marsDots) {
                    const headZ0 = gz(cur.snake[0]);
                    if (balloonUsed) {
                        nextMarsVisited = (nextZ === 3 && marsDots.has(nextX + "," + nextY)) ? [nextX + "," + nextY] : [];
                    } else if (headZ0 === 3 && nextZ === 3 && marsDots.has(nextX + "," + nextY)) {
                        if (nextMarsVisited.includes(nextX + "," + nextY)) continue;
                        nextMarsVisited = [...nextMarsVisited, nextX + "," + nextY];
                    }
                }
                if (cur.cracked.some(c => c.broken && c.x === nextX && c.y === nextY && gz(c) === nextZ)) continue;
                if (lvl.hazards && lvl.hazards.some(hz => hz.x === nextX && hz.y === nextY && (hz.z === undefined || hz.z === nextZ))) continue;

                if (floorLock !== null && nextZ !== floorLock) continue;

                const fruitAt = (f) => {
                    const atFinal = f.x === nextX && f.y === nextY && gz(f) === nextZ;
                    const atEntry = (holeToggled && f.x === preHole.x && f.y === preHole.y && gz(f) === preHole.z)
                        || (balloonUsed && f.x === preBalloon.x && f.y === preBalloon.y && gz(f) === preBalloon.z)
                        || (portalUsed && f.x === prePortal.x && f.y === prePortal.y && gz(f) === prePortal.z);
                    return atFinal || atEntry;
                };
                let ateFruit = false;
                let nextFruits = cur.fruits;
                for (let fi = 0; fi < cur.fruits.length; fi++) if (fruitAt(cur.fruits[fi])) { ateFruit = true; break; }
                if (ateFruit) nextFruits = cur.fruits.filter(f => !fruitAt(f));

                let ateMushroom = false;
                let nextMushrooms = cur.mushrooms;
                if (cur.mushrooms && cur.mushrooms.length) {
                    for (let mi = 0; mi < cur.mushrooms.length; mi++) {
                        const m = cur.mushrooms[mi];
                        if (m.x === nextX && m.y === nextY && gz(m) === nextZ) { ateMushroom = true; break; }
                    }
                    if (ateMushroom) nextMushrooms = cur.mushrooms.filter(m => !(m.x === nextX && m.y === nextY && gz(m) === nextZ));
                }

                let nextKeyColors = cur.collectedKeyColors;
                let nextKeys = cur.keys;
                if (cur.keys && cur.keys.length) {
                    let ateKey = false;
                    for (let ki = 0; ki < cur.keys.length; ki++) {
                        const k = cur.keys[ki];
                        if (k.x === nextX && k.y === nextY && gz(k) === nextZ) { ateKey = true; break; }
                    }
                    if (ateKey) {
                        nextKeyColors = new Set(cur.collectedKeyColors);
                        nextKeys = cur.keys.filter(k => {
                            if (k.x === nextX && k.y === nextY && gz(k) === nextZ) { nextKeyColors.add(k.color || 'yellow'); return false; }
                            return true;
                        });
                    }
                }

                const newHead = { x: nextX, y: nextY, z: nextZ };
                const newSnake = [newHead];
                let tailLen = ateFruit ? cur.snake.length : ateMushroom ? Math.max(1, cur.snake.length - 2) : cur.snake.length - 1;
                // Segmentos compartidos: en la búsqueda nunca se mutan.
                for (let i = 0; i < tailLen; i++) newSnake.push(cur.snake[i]);

                let selfHit = false;
                for (let i = 1; i < newSnake.length; i++) {
                    if (newSnake[i].x === nextX && newSnake[i].y === nextY && gz(newSnake[i]) === nextZ) {
                        selfHit = true; break;
                    }
                }
                if (selfHit) continue;

                // Check moves limit
                if (((cur.grassMoves || 0) + (nextZ === 1 ? 1 : 0)) > maxAllowed) continue;

                // Cracked update (compartido si nada cambia)
                let nextCracked = cur.cracked;
                if (cur.cracked && cur.cracked.length) {
                    let crackChanged = false;
                    const crackNext = cur.cracked.map(c => {
                        let stepped = c.stepped || (c.x === nextX && c.y === nextY && gz(c) === nextZ);
                        let broken = c.broken;
                        if (stepped && !broken) {
                            const occupied = newSnake.some(s => s.x === c.x && s.y === c.y && gz(s) === gz(c));
                            if (!occupied) broken = true;
                        }
                        if (stepped === c.stepped && broken === c.broken) return c;
                        crackChanged = true;
                        return { ...c, stepped, broken };
                    });
                    if (crackChanged) nextCracked = crackNext;
                }

                // Switches update (compartidos si nada cambia; copia perezosa de rotaciones)
                let nextSwitches = cur.switches || [];
                let nextTGateRots = cur.tGateRots || [];
                if (cur.switches && cur.switches.length) {
                    let swChanged = false;
                    const swNext = cur.switches.map(s => {
                        const swZ = s.z !== undefined ? s.z : 1;
                        if (s.toggle) {
                            const hit = (nextX === s.x && nextY === s.y && nextZ === swZ);
                            if (hit && Array.isArray(s.tDelta)) {
                                if (nextTGateRots === cur.tGateRots) nextTGateRots = nextTGateRots.slice();
                                for (let ti = 0; ti < s.tDelta.length && ti < nextTGateRots.length; ti++) {
                                    nextTGateRots[ti] = (nextTGateRots[ti] + (s.tDelta[ti] || 0)) & 3;
                                }
                            }
                            const act = hit ? !s.activated : !!s.activated;
                            if (act === s.activated) return s;
                            swChanged = true;
                            return { ...s, activated: act };
                        }
                        if (s.activated) return s;
                        const snakeOn = newSnake.some(p => p.x === s.x && p.y === s.y && gz(p) === swZ);
                        const blockOn = nextBlocks.some(b => b.x === s.x && b.y === s.y && gz(b) === swZ);
                        const act2 = snakeOn || blockOn;
                        if (act2 === s.activated) return s;
                        swChanged = true;
                        return { ...s, activated: act2 };
                    });
                    if (swChanged) nextSwitches = swNext;
                }

                const nextState = {
                    snake: newSnake,
                    dir: d,
                    fruits: nextFruits,
                    mushrooms: nextMushrooms,
                    keys: nextKeys,
                    collectedKeyColors: nextKeyColors,
                    blocks: nextBlocks,
                    switches: nextSwitches,
                    tGateRots: nextTGateRots,
                    cracked: nextCracked,
                    usedBalloons: nextUsedBalloons,
                    portalStraightDir: nextPortalStraightDir,
                    grassMoves: (cur.grassMoves || 0) + (nextZ === 1 ? 1 : 0),
                    marsVisited: nextMarsVisited,
                    moves: cur.moves + 1,
                    parent: cur,
                    viaDir: d
                };

                const g = nextState.moves;
                const h = heuristic(nextState);
                heapPush({ state: nextState, priority: g + weight * h });
            }
        }

        if (typeof process !== "undefined" && process.env && process.env.SOLVER_DEBUG) {
            console.log("[solver] null: iterations=" + iterations + " heap=" + heap.length + " visited=" + visited.size + " maxStates=" + maxStates);
        }
        return null;
    }

    _loadSnapshotInto(c, snap) {
        c.snake = snap.snake.map(p => ({ x: p.x, y: p.y, z: p.z !== undefined ? p.z : 1 }));
        c.prevSnake = c.snake.map(p => ({ ...p }));
        c.dir = { ...snap.dir };
        c.queuedDir = null;
        c.fruits = snap.fruits.map(f => ({ ...f }));
        if (snap.mushrooms) c.mushrooms = snap.mushrooms.map(m => ({ ...m }));
        c.keys = snap.keys.map(k => ({ ...k }));
        c.blocks = snap.blocks.map(b => ({ ...b, prevPos: { x: b.x, y: b.y, z: b.z !== undefined ? b.z : 1 } }));
        if (snap.switches) c.switches = snap.switches.map(s => ({ ...s }));
        if (Array.isArray(snap.tGateRots)) c.tGateRots = snap.tGateRots.slice();
        if (snap.cracked) c.cracked = snap.cracked.map(x => ({ ...x }));
        c.crumbleBroken = new Set(snap.crumbleBroken || []);
        c.usedBalloons = new Set(snap.usedBalloons || []);
        c.moves = snap.moves;
        c.grassMoves = snap.grassMoves || 0;
        c._marsVisited = new Set(snap.marsVisited || []);
        c.isGameOver = false;
        c.isLevelWon = !!snap.isLevelWon;
        c.isEnteringPortal = false;
        c.isAnimating = false;
        c.isBalloonFlying = false;
        c.balloonFlight = null;
        c.isCrumbleFalling = false;
        c._crumbleDeathPending = false;
        c._winSoundPlayed = true;
        c._portalStraightDir = snap.portalStraightDir ? { ...snap.portalStraightDir } : null;
        c.maxMoves = c.getMaxMoves();
        c.remainingMoves = Math.max(0, c.maxMoves - (c.grassMoves || 0));
    }

    _cloneForGuided() {
        const lvl = this.currentLevel;
        if (!lvl) return null;
        const c = new SnakePuzzleGame();
        c.difficulty = this.difficulty;
        c.saveProgress = () => {};
        c.saveMidState = () => {};
        const savedLevels = window.LEVELS;
        try { window.LEVELS = [lvl]; c.loadLevel(0); } finally { window.LEVELS = savedLevels; }
        this._loadSnapshotInto(c, this._makeSnapshot());
        c.hintActive = false;
        c.hint = null;
        c.onStateChange = null;
        c.onGameOver = null;
        c.onCheckpointRestore = null;
        c.onLevelWin = null;
        return c;
    }

    _replayDirs(clone, seg) {
        const sc = window.soundCtrl, rd = window.renderer;
        window.soundCtrl = null;
        window.renderer = null;
        let ok = true;
        try {
            for (let i = 0; i < seg.length; i++) {
                const pm = clone.moves;
                clone.isAnimating = false;
                clone.queuedDir = null;
                clone.setDirection({ x: seg[i].x, y: seg[i].y });
                if (clone.isBalloonFlying) { clone.queuedDir = null; clone.updateAnimation(performance.now() + 10000); clone.queuedDir = null; }
                if (clone.isCrumbleFalling) clone.updateAnimation(performance.now() + 10000);
                if (clone.isGameOver) { ok = false; break; }
                if (clone.moves === pm && !clone.isBalloonFlying) { ok = false; break; }
            }
        } catch (e) { ok = false; }
        window.soundCtrl = sc;
        window.renderer = rd;
        return ok;
    }

    _isMarsDotted(x, y) {
        const p = this.currentLevel && this.currentLevel.marsPath;
        return !!(p && p.some(c => c[0] === x && c[1] === y));
    }

    _marsStrokeComplete(extraKey) {
        const p = this.currentLevel && this.currentLevel.marsPath;
        if (!p || !p.length) return true;
        const v = this._marsVisited || new Set();
        return p.every(c => { const k = c[0] + "," + c[1]; return v.has(k) || k === extraKey; });
    }

    _fruitsEaten(clone, list) {
        return list.every(r => !clone.fruits.some(f => !f.collected && f.x === r.x && f.y === r.y && (f.z !== undefined ? f.z : 1) === r.z));
    }

    async _eatLeg(clone, list, legOpts, depth, state, aborted) {
        if (!list.length) return [];
        if (state.calls > 90 || aborted()) return null;
        const snap0 = clone._makeSnapshot();
        if (depth === 0) {
            state.calls++;
            const seg = await clone.findSolutionPathAsync(2000000, { requiredFruits: list, forbidBalloonIds: legOpts.forbid, endCell: legOpts.endCell || undefined }, aborted);
            if (aborted()) return null;
            if (seg && this._replayDirs(clone, seg) && this._fruitsEaten(clone, list)) return seg;
            this._loadSnapshotInto(clone, snap0);
        }
        const cands = [];
        for (const f of list) {
            if (state.calls > 90 || aborted()) break;
            state.calls++;
            const seg = await clone.findSolutionPathAsync(300000, { targetFruit: f, forbidBalloonIds: legOpts.forbid }, aborted);
            if (seg) cands.push({ seg, f });
        }
        cands.sort((a, b) => a.seg.length - b.seg.length);
        for (const cand of cands.slice(0, 6)) {
            const snap = clone._makeSnapshot();
            if (this._replayDirs(clone, cand.seg) && this._fruitsEaten(clone, [cand.f])) {
                const rem = list.filter(r => clone.fruits.some(f => !f.collected && f.x === r.x && f.y === r.y && (f.z !== undefined ? f.z : 1) === r.z));
                const sub = await this._eatLeg(clone, rem, legOpts, depth + 1, state, aborted);
                if (sub) return [...cand.seg, ...sub];
            }
            this._loadSnapshotInto(clone, snap);
            if (state.calls > 90 || aborted()) return null;
        }
        return null;
    }

    async _findGuidedPath(aborted) {
        const lvl = this.currentLevel;
        if (!lvl) return null;
        const balloons = lvl.balloons || [];
        const balloonUp = balloons.find(b => (b.kind === 'balloon' || !b.kind) && (b.z2 !== undefined ? b.z2 : 2) === 3);
        const hasMoon = !!(lvl.moonTiles && lvl.moonTiles.length);
        let balloonKey = null;
        if (balloonUp) {
            const bi = balloons.indexOf(balloonUp);
            balloonKey = balloonUp.id || `${bi}:${balloonUp.x1},${balloonUp.y1},${balloonUp.z1 !== undefined ? balloonUp.z1 : 1}`;
        }
        // Si el aterrizaje del cohete de regreso esta tras una switchDoor, hay
        // que pisar su interruptor antes de irse a la Luna.
        const rocketHome = balloons.find(b => b.kind === 'rocket' && (b.z1 !== undefined ? b.z1 : 1) === 4);
        let homeGateLeg = null;
        if (rocketHome) {
            const sd = (lvl.switchDoors || []).find(d => d.x === rocketHome.x2 && d.y === rocketHome.y2 && (d.z === undefined || d.z === (rocketHome.z2 !== undefined ? rocketHome.z2 : 1)));
            if (sd) {
                const sw = (lvl.switches || []).find(s => s.id === (sd.switchId || sd.id) || (sd.color && s.color === sd.color));
                if (sw) homeGateLeg = { floors: [sw.z !== undefined ? sw.z : 1], endCell: { x: sw.x, y: sw.y, z: sw.z !== undefined ? sw.z : 1 } };
            }
        }
        const variants = [];
        if (hasMoon && balloonUp) {
            variants.push([{ floors: [1] }, { floors: [3, 4] }, { floors: [0, 2] }]);
            variants.push([{ floors: [3, 4] }, { floors: [0, 1, 2] }]);
            variants.push([{ floors: [0, 1, 2], forbid: [balloonKey] }, { floors: [3, 4] }]);
        } else if (hasMoon) {
            variants.push([{ floors: [0, 1, 2, 3] }, { floors: [4] }]);
        } else {
            variants.push([{ floors: [0, 1, 2, 3, 4] }]);
        }
        if (homeGateLeg) {
            const gated = variants.map(legs => [homeGateLeg, ...legs]);
            variants.push(...gated);
            variants.reverse();
            const gatedFirst = variants.slice(0, gated.length).reverse();
            const plain = variants.slice(gated.length).reverse();
            variants.length = 0;
            variants.push(...gatedFirst, ...plain);
        }
        for (const legs of variants) {
            if (aborted()) return null;
            const clone = this._cloneForGuided();
            if (!clone) return null;
            const startMoves = clone.moves;
            const state = { calls: 0 };
            const route = [];
            let ok = true;
            for (const leg of legs) {
                const list = clone.fruits.filter(f => !f.collected && leg.floors.includes(f.z !== undefined ? f.z : 1))
                    .map(f => ({ x: f.x, y: f.y, z: f.z !== undefined ? f.z : 1 }));
                if (!list.length) continue;
                const segRoute = await this._eatLeg(clone, list, leg, 0, state, aborted);
                if (!segRoute) { ok = false; break; }
                route.push(...segRoute);
                if (leg.endCell) {
                    const hEnd = clone.snake[0];
                    if (!(hEnd.x === leg.endCell.x && hEnd.y === leg.endCell.y && (hEnd.z !== undefined ? hEnd.z : 1) === leg.endCell.z)) {
                        const segEnd = await clone.findSolutionPathAsync(800000, { endCell: leg.endCell, forbidBalloonIds: leg.forbid }, aborted);
                        if (!segEnd || aborted()) { ok = false; break; }
                        if (!this._replayDirs(clone, segEnd)) { ok = false; break; }
                        route.push(...segEnd);
                    }
                }
            }
            if (!ok) continue;
            const exit = lvl.exit;
            if (!exit) continue;
            const remAll = clone.fruits.filter(f => !f.collected).map(f => ({ x: f.x, y: f.y, z: f.z !== undefined ? f.z : 1 }));
            const exitCell = { x: exit.x, y: exit.y, z: exit.z !== undefined ? exit.z : 1 };
            let segF = await clone.findSolutionPathAsync(1200000, { requiredFruits: remAll, endCell: exitCell }, aborted);
            if (!segF && !aborted()) segF = await clone.findSolutionPathAsync(1200000, { endCell: exitCell, requireAllFruits: true }, aborted);
            if (!segF || aborted()) continue;
            if (!this._replayDirs(clone, segF)) continue;
            route.push(...segF);
            if (!(clone.isLevelWon || clone.isEnteringPortal)) continue;
            if (route.length !== clone.moves - startMoves) continue;
            return route;
        }
        return null;
    }

    async _findStoredHintPath(aborted) {
        const lvl = this.currentLevel;
        if (!lvl || !lvl.sol || typeof lvl.sol !== "string" || !lvl.sol.length) return null;
        const dirs = [...lvl.sol].map(ch => ch === "R" ? { x: 1, y: 0 } : ch === "L" ? { x: -1, y: 0 } : ch === "D" ? { x: 0, y: 1 } : { x: 0, y: -1 });
        // Clon fresco desde el inicio del nivel: hay que reproducir la ruta
        // guardada desde cero para ubicar donde esta el jugador. (El clon
        // guiado copia el estado actual y rompe el matching a mitad de ruta.)
        const clone = (() => {
            const c = new SnakePuzzleGame();
            c.difficulty = this.difficulty;
            c.saveProgress = () => {};
            c.saveMidState = () => {};
            const savedLevels = window.LEVELS;
            try { window.LEVELS = [lvl]; c.loadLevel(0); } finally { window.LEVELS = savedLevels; }
            c.hintActive = false; c.hint = null;
            c.onStateChange = null; c.onGameOver = null; c.onCheckpointRestore = null; c.onLevelWin = null;
            return c;
        })();
        if (!clone) return null;
        const keyOf = (sn) => (sn || []).map(p => p.x + "," + p.y + "," + (p.z !== undefined ? p.z : 1)).join(";") + "|" + (sn && sn[0] && sn[0].dir ? sn[0].dir.x + "," + sn[0].dir.y : "");
        const bodyOf = (sn) => (sn || []).map(p => p.x + "," + p.y + "," + (p.z !== undefined ? p.z : 1)).join(";");
        const headOf = (sn) => { const h = sn && sn[0]; return h ? h.x + "," + h.y + "," + (h.z !== undefined ? h.z : 1) + "|" + (h.dir ? h.dir.x + "," + h.dir.y : "") + "|" + (sn.length || 0) : ""; };
        const targetKey = keyOf(this.snake);
        const targetBody = bodyOf(this.snake);
        const targetHead = headOf(this.snake);
        const matches = [];
        const bodyMatches = [];
        const headMatches = [];
        const states = [];
        const snapState = () => { const h = clone.snake[0]; states.push({ x: h.x, y: h.y, z: h.z !== undefined ? h.z : 1, len: clone.snake.length }); };
        snapState();
        if (keyOf(clone.snake) === targetKey) matches.push(0);
        if (bodyOf(clone.snake) === targetBody) bodyMatches.push(0);
        if (headOf(clone.snake) === targetHead) headMatches.push(0);
        for (let i = 0; i < dirs.length; i++) {
            if (aborted()) return null;
            if (!this._replayDirs(clone, [dirs[i]])) break;
            snapState();
            if (keyOf(clone.snake) === targetKey) matches.push(i + 1);
            else if (bodyOf(clone.snake) === targetBody) bodyMatches.push(i + 1);
            if (headOf(clone.snake) === targetHead) headMatches.push(i + 1);
            if (i % 40 === 39) await new Promise((res) => setTimeout(res, 0));
        }
        // La misma configuracion del cuerpo puede repetirse en otro punto de
        // la ruta con distinto estado oculto (frutas, bloques, teclas). Se
        // valida cada sufijo candidato desde el estado actual del jugador y
        // se devuelve el primero que gana sin chocar. Si el jugador se desvió
        // un paso de la ruta (tope perdido, giro extra), se prueban también
        // los puntos con el mismo cuerpo (distinta dirección) y luego los de
        // misma cabeza y largo, para no caer en la búsqueda larga de respaldo.
        const tried = new Set();
        const validate = (matchIdx) => {
            if (matchIdx >= dirs.length || tried.has(matchIdx)) return null;
            tried.add(matchIdx);
            const suffix = dirs.slice(matchIdx);
            const clone2 = this._cloneForGuided();
            if (!clone2 || aborted()) return null;
            return (this._replayDirs(clone2, suffix) && (clone2.isLevelWon || clone2.isEnteringPortal)) ? suffix : null;
        };
        for (const matchIdx of matches) { const s = validate(matchIdx); if (s) return s; }
        for (const matchIdx of bodyMatches) { const s = validate(matchIdx); if (s) return s; }
        for (const matchIdx of headMatches) {
            if (tried.size >= 12) break;
            const s = validate(matchIdx); if (s) return s;
        }
        // Recupero por reencuentro: si el jugador se desvió de la ruta, se
        // busca un camino corto hasta una casilla de la ruta guardada (misma
        // cabeza por piso y mismo largo) y se sigue por el sufijo desde ahí.
        // Es mucho más rápido que la búsqueda general de respaldo.
        const pHead = this.snake[0];
        if (pHead) {
            const pz = pHead.z !== undefined ? pHead.z : 1;
            const pLen = this.snake.length;
            const cands = [];
            for (let idx = 0; idx < states.length && idx < dirs.length; idx++) {
                const st = states[idx];
                if (st.len === pLen && st.z === pz && !tried.has(idx)) cands.push({ idx, d: Math.abs(st.x - pHead.x) + Math.abs(st.y - pHead.y) });
            }
            cands.sort((a, b) => a.d - b.d);
            let tries = 0;
            for (const cand of cands) {
                if (aborted()) return null;
                if (tries >= 4) break;
                tried.add(cand.idx); tries++;
                const st = states[cand.idx];
                const clone3 = this._cloneForGuided();
                if (!clone3) return null;
                const seg = await clone3.findSolutionPathAsync(120000, { endCell: { x: st.x, y: st.y, z: st.z } }, aborted);
                if (!seg || aborted()) continue;
                const combined = [...seg, ...dirs.slice(cand.idx)];
                const clone4 = this._cloneForGuided();
                if (clone4 && this._replayDirs(clone4, combined) && (clone4.isLevelWon || clone4.isEnteringPortal)) return combined;
            }
        }
        return null;
    }

    async _findFloorHintPath(aborted) {
        const lvl = this.currentLevel;
        if (!lvl || this.isBalloonFlying) return null;
        const head = this.snake[0];
        if (!head) return null;
        const hz = head.z !== undefined ? head.z : 1;
        const cands = (this.fruits || []).filter(f => !f.collected && (f.z !== undefined ? f.z : 1) === hz)
            .map(f => ({ f, d: Math.abs(f.x - head.x) + Math.abs(f.y - head.y) }))
            .sort((a, b) => a.d - b.d).slice(0, 3);
        for (const cand of cands) {
            if (aborted()) return null;
            const clone = this._cloneForGuided();
            if (!clone) return null;
            const seg = await clone.findSolutionPathAsync(150000, { targetFruit: { x: cand.f.x, y: cand.f.y, z: hz }, floorLock: hz }, aborted);
            if (!seg || !seg.length || aborted()) continue;
            if (this._replayDirs(clone, seg) && this._fruitsEaten(clone, [{ x: cand.f.x, y: cand.f.y, z: hz }])) return seg;
        }
        return null;
    }

    updateHint() {
        if (!this.hintActive || this.isLevelWon || this.isGameOver || this.isEnteringPortal || this.isBalloonFlying) {
            this.hint = null;
            return;
        }

        // Si el jugador siguió exactamente el paso sugerido sin deshacer ni desviarse,
        // avanzamos sobre la misma ruta óptima (evita recalcular y evita bucles por empates).
        if (this.hint && !this.hint.unsolvable && this.hint.totalPath && this.hint.totalPath.length > 1 &&
            this._hintMoves === this.moves - 1 &&
            this.dir && this.hint.dir &&
            this.dir.x === this.hint.dir.x && this.dir.y === this.hint.dir.y &&
            this.hint.target && this.snake[0] && this.snake[0].x === this.hint.target.x && this.snake[0].y === this.hint.target.y &&
            !this._portalStraightDir) {
            const rest = this.hint.totalPath.slice(1);
            const nextMove = rest[0];
            const head = this.snake[0];
            this._hintMoves = this.moves;
            this.hint = {
                unsolvable: false,
                dir: { x: nextMove.x, y: nextMove.y },
                name: nextMove.name,
                label: nextMove.label,
                target: { x: head.x + nextMove.x, y: head.y + nextMove.y },
                remainingMoves: rest.length,
                totalPath: rest
            };
            return;
        }

        // Busqueda asincrona por tandas: la interfaz no se congela mientras
        // busca. Si el jugador se mueve o cambia de nivel, se aborta.
        const token = (this._hintToken = (this._hintToken || 0) + 1);
        const movesAtStart = this.moves;
        const levelAtStart = this.currentLevelIndex;
        // Mientras recalcula se conserva la última flecha visible (antes la
        // flecha desaparecía toda la búsqueda, que en el teléfono se siente
        // como una pérdida definitiva de la guía).
        const prevHint = this.hint;
        this.hint = (prevHint && prevHint.dir && prevHint.totalPath) ? { ...prevHint, searching: true } : { searching: true, message: 'Buscando pista…' };
        if (this.onStateChange) this.onStateChange();
        const aborted = () => this._hintToken !== token || !this.hintActive ||
            this.moves !== movesAtStart || this.currentLevelIndex !== levelAtStart;
        const runSearch = async () => {
            let path = await this._findStoredHintPath(aborted);
            if (!path && !aborted()) path = await this._findFloorHintPath(aborted);
            if (!path && !aborted()) path = await this._findGuidedPath(aborted);
            if (!path && !aborted()) path = await this.findSolutionPathAsync(300000, null, aborted);
            if (!path && !aborted()) {
                path = await this.findSolutionPathAsync(600000, { weight: 2.5 }, aborted);
            }
            if (aborted()) return;
            if (path && path.length > 0) {
                const firstMove = path[0];
                const head = this.snake[0];
                this._hintMoves = this.moves;
                this.hint = {
                    unsolvable: false,
                    dir: { x: firstMove.x, y: firstMove.y },
                    name: firstMove.name,
                    label: firstMove.label,
                    target: { x: head.x + firstMove.x, y: head.y + firstMove.y },
                    remainingMoves: path.length,
                    totalPath: path
                };
            } else {
                this._hintMoves = null;
                this.hint = {
                    unsolvable: true,
                    message: 'No encuentro una ruta viable desde aquí. Prueba Deshacer (Z).'
                };
            }
            if (this.onStateChange) this.onStateChange();
        };
        runSearch();
    }

    toggleHint() {
        this.hintActive = !this.hintActive;
        if (this.hintActive) {
            this.updateHint();
        } else {
            this._hintToken = (this._hintToken || 0) + 1;
            this.hint = null;
        }
        if (this.onStateChange) this.onStateChange();
        return this.hint;
    }
}

window.SnakePuzzleGame = SnakePuzzleGame;
