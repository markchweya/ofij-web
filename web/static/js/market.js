/*
 * market.js — agent-based market model with herding.
 *
 * Traders sit on a square grid. Each tick, every trader decides to BUY (+1)
 * or SELL (-1) by adding up three things:
 *
 *   herding     * (what their four neighbours are doing)
 *   fundamental * (how cheap the price is compared with fair value)
 *   noise       * (a private random hunch)
 *
 * The price then moves in the direction of the crowd: more buyers than
 * sellers pushes it up, more sellers pushes it down. Fair value either
 * drifts slowly on its own, like news arriving, or follows a real data
 * series (see setValuePath), one observation per tick.
 *
 * The file has no DOM dependencies, so it runs in the browser and in Node.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.Market = factory();
    }
})(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    var START_PRICE = 100;
    var PRICE_IMPACT = 0.01;      // log-price move when every trader is on one side
    var VALUE_DRIFT = 0.002;      // per-tick standard deviation of fair value (log)
    var MAX_HISTORY = 5000;

    // Small seeded random number generator, so a run can be repeated exactly.
    function mulberry32(seed) {
        var a = seed >>> 0;
        return function () {
            a = (a + 0x6D2B79F5) >>> 0;
            var t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function Market(options) {
        options = options || {};
        this.size = options.size || 40;
        this.herding = options.herding != null ? options.herding : 1.0;
        this.fundamental = options.fundamental != null ? options.fundamental : 8.0;
        this.noise = options.noise != null ? options.noise : 1.0;
        this.valuePath = null;
        this.reset(options.seed != null ? options.seed : 1);
    }

    Market.prototype.reset = function (seed) {
        var n = this.size * this.size;
        this.seed = seed;
        this.random = mulberry32(seed);
        this.spareGauss = null;
        this.count = n;
        this.traders = new Int8Array(n);
        for (var i = 0; i < n; i++) {
            this.traders[i] = this.random() < 0.5 ? 1 : -1;
        }
        this.logPrice = Math.log(START_PRICE);
        this.logValue = Math.log(START_PRICE);
        this.valueOffset = 0;
        this.finished = false;
        this.tick = 0;
        this.peak = START_PRICE;
        this.worstDrop = 0;
        this.history = [];
        this.record(0, this.mood());
    };

    // Standard normal random number (Box-Muller).
    Market.prototype.gauss = function () {
        if (this.spareGauss !== null) {
            var spare = this.spareGauss;
            this.spareGauss = null;
            return spare;
        }
        var u = 0;
        while (u === 0) u = this.random();
        var radius = Math.sqrt(-2 * Math.log(u));
        var angle = 2 * Math.PI * this.random();
        this.spareGauss = radius * Math.sin(angle);
        return radius * Math.cos(angle);
    };

    // Crowd mood: -1 when everyone sells, +1 when everyone buys.
    Market.prototype.mood = function () {
        var sum = 0;
        for (var i = 0; i < this.count; i++) sum += this.traders[i];
        return sum / this.count;
    };

    Market.prototype.price = function () { return Math.exp(this.logPrice); };
    Market.prototype.value = function () { return Math.exp(this.logValue); };

    // Make fair value follow a real series instead of drifting at random.
    // `path` is a list of {date, value}; it is rebased so the first value
    // equals the starting price. Pass null to go back to random drift.
    // Call reset() afterwards to start the run from the first observation.
    Market.prototype.setValuePath = function (path) {
        this.valuePath = path && path.length > 1 ? path : null;
    };

    Market.prototype.dateAt = function (tick) {
        var path = this.valuePath;
        return path && tick < path.length ? path[tick].date : null;
    };

    Market.prototype.record = function (ret, mood) {
        this.history.push({
            tick: this.tick,
            date: this.dateAt(this.tick),
            price: this.price(),
            value: this.value(),
            mood: mood,
            ret: ret
        });
        if (this.history.length > MAX_HISTORY) this.history.shift();
    };

    // Advance the market by one tick.
    Market.prototype.step = function () {
        var size = this.size;
        var n = this.count;
        var traders = this.traders;

        var path = this.valuePath;
        if (path) {
            if (this.tick + 1 >= path.length) {
                this.finished = true;
                return null;
            }
            this.logValue = Math.log(START_PRICE) + this.valueOffset +
                Math.log(path[this.tick + 1].value / path[0].value);
        } else {
            this.logValue += VALUE_DRIFT * this.gauss();
        }
        var cheapness = this.fundamental * (this.logValue - this.logPrice);

        // Traders reconsider one at a time, in random order, so groups of
        // neighbours can pull each other along within the same tick.
        for (var k = 0; k < n; k++) {
            var i = (this.random() * n) | 0;
            var x = i % size;
            var y = (i / size) | 0;
            var left = traders[y * size + (x === 0 ? size - 1 : x - 1)];
            var right = traders[y * size + (x === size - 1 ? 0 : x + 1)];
            var up = traders[(y === 0 ? size - 1 : y - 1) * size + x];
            var down = traders[(y === size - 1 ? 0 : y + 1) * size + x];
            var neighbours = (left + right + up + down) / 4;
            var score = this.herding * neighbours + cheapness + this.noise * this.gauss();
            traders[i] = score >= 0 ? 1 : -1;
        }

        var mood = this.mood();
        var ret = PRICE_IMPACT * mood;
        this.logPrice += ret;
        this.tick += 1;

        var price = this.price();
        if (price > this.peak) this.peak = price;
        var drop = 1 - price / this.peak;
        if (drop > this.worstDrop) this.worstDrop = drop;

        this.record(ret, mood);
        return this.history[this.history.length - 1];
    };

    // News: move fair value by a fraction, e.g. -0.1 for a 10% bad-news shock.
    Market.prototype.shockValue = function (fraction) {
        this.valueOffset += Math.log(1 + fraction);
        this.logValue += Math.log(1 + fraction);
    };

    // Rumour: a square block of traders (a fraction of the grid) all turn to
    // the same side at once. direction is +1 (buy) or -1 (sell).
    Market.prototype.rumour = function (direction, fraction) {
        var size = this.size;
        var side = Math.max(1, Math.round(size * Math.sqrt(fraction)));
        var startX = (this.random() * size) | 0;
        var startY = (this.random() * size) | 0;
        for (var dy = 0; dy < side; dy++) {
            for (var dx = 0; dx < side; dx++) {
                var x = (startX + dx) % size;
                var y = (startY + dy) % size;
                this.traders[y * size + x] = direction;
            }
        }
    };

    // Summary numbers over the most recent `window` ticks.
    Market.prototype.stats = function (window) {
        var history = this.history;
        var from = Math.max(1, history.length - (window || 250));
        var count = history.length - from;
        var mean = 0;
        var i;
        for (i = from; i < history.length; i++) mean += history[i].ret;
        mean = count > 0 ? mean / count : 0;
        var variance = 0;
        for (i = from; i < history.length; i++) {
            variance += (history[i].ret - mean) * (history[i].ret - mean);
        }
        var mood = history[history.length - 1].mood;
        return {
            price: this.price(),
            value: this.value(),
            gap: this.price() / this.value() - 1,
            mood: mood,
            agreement: (1 + Math.abs(mood)) / 2,
            volatility: count > 1 ? Math.sqrt(variance / (count - 1)) : 0,
            worstDrop: this.worstDrop
        };
    };

    Market.START_PRICE = START_PRICE;
    return Market;
});
