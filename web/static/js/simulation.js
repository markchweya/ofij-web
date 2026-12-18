/*
 * simulation.js — runs the Market model in the page and draws it:
 * controls, headline numbers, two line charts, the trader grid, a data table.
 */
(function () {
    'use strict';

    var SVG_NS = 'http://www.w3.org/2000/svg';
    var WINDOW = 400;          // ticks shown in the charts
    var TABLE_ROWS = 20;
    var MAX_STEPS_PER_FRAME = 25;
    var WARM_UP_TICKS = 150;    // history already on screen when a run starts

    var COLORS = {
        price: '#257de0',
        value: '#f47230',
        buy: '#257de0',
        sell: '#ec4647',
        grid: '#e7e7e7',
        axis: '#c2c2c2',
        surface: '#ffffff'
    };

    var PRESETS = {
        calm: { herding: 0.5, fundamental: 8, noise: 1 },
        tipping: { herding: 2.0, fundamental: 8, noise: 1 },
        mania: { herding: 3.5, fundamental: 8, noise: 1 }
    };

    function byId(id) { return document.getElementById(id); }

    function svg(name, attrs) {
        var node = document.createElementNS(SVG_NS, name);
        for (var key in attrs) node.setAttribute(key, attrs[key]);
        return node;
    }

    function formatPrice(x) { return x.toFixed(2); }

    function formatPercent(x, digits) {
        var sign = x > 0 ? '+' : x < 0 ? '−' : '';
        return sign + Math.abs(x * 100).toFixed(digits == null ? 1 : digits) + '%';
    }

    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    // '2024-03-15' -> '15 Mar 2024', or 'Mar 2024' when short is true.
    function formatDate(iso, short) {
        var parts = iso.split('-');
        var monthYear = MONTHS[parseInt(parts[1], 10) - 1] + ' ' + parts[0];
        return short ? monthYear : parseInt(parts[2], 10) + ' ' + monthYear;
    }

    function tickTitle(row) {
        var tick = 'Tick ' + row.tick.toLocaleString('en-US');
        return row.date ? formatDate(row.date) + ' · ' + tick : tick;
    }

    function buyingShare(mood) { return Math.round((1 + mood) * 50) + '%'; }

    // Round tick positions for an axis covering [min, max].
    function niceTicks(min, max, target) {
        var span = max - min || 1;
        var rough = span / target;
        var power = Math.pow(10, Math.floor(Math.log10(rough)));
        var unit = rough / power;
        var step = (unit >= 5 ? 10 : unit >= 2 ? 5 : unit >= 1 ? 2 : 1) * power;
        var ticks = [];
        for (var t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) {
            ticks.push(Math.round(t / step) * step);
        }
        return ticks;
    }

    // ---- State ---------------------------------------------------------

    var market = new Market({ seed: newSeed() });
    var running = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var ticksPerSecond = 30;
    var pending = 0;            // fractional ticks owed to the clock
    var lastFrame = null;
    var dirty = true;
    var hover = null;           // pointer position as a fraction of the plot width

    function newSeed() { return (Math.random() * 0xffffffff) >>> 0; }

    // ---- Line charts ---------------------------------------------------

    function createChart(container, options) {
        var margin = { top: 10, right: 12, bottom: 30, left: 56 };
        var root = svg('svg', { 'aria-hidden': 'true' });
        var gridLayer = svg('g', {});
        var dataLayer = svg('g', {});
        var crosshair = svg('line', {
            stroke: '#666666', 'stroke-width': 1, visibility: 'hidden'
        });
        root.appendChild(gridLayer);
        root.appendChild(dataLayer);
        root.appendChild(crosshair);
        container.appendChild(root);

        var tooltip = document.createElement('div');
        tooltip.className = 'sim-tooltip';
        tooltip.hidden = true;
        container.appendChild(tooltip);

        var chart = {
            container: container,
            width: 0,
            height: 0,
            margin: margin,
            gridLayer: gridLayer,
            dataLayer: dataLayer,
            crosshair: crosshair,
            tooltip: tooltip,
            options: options
        };

        function setHover(event) {
            var box = container.getBoundingClientRect();
            var plotWidth = box.width - margin.left - margin.right;
            var fraction = (event.clientX - box.left - margin.left) / plotWidth;
            hover = Math.min(1, Math.max(0, fraction));
            dirty = true;
        }
        container.addEventListener('pointermove', setHover);
        container.addEventListener('pointerdown', setHover);
        container.addEventListener('pointerleave', function () { hover = null; dirty = true; });
        container.addEventListener('focus', function () {
            if (hover === null) { hover = 1; dirty = true; }
        });
        container.addEventListener('blur', function () { hover = null; dirty = true; });
        container.addEventListener('keydown', function (event) {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            var delta = (event.key === 'ArrowLeft' ? -1 : 1) / WINDOW;
            hover = Math.min(1, Math.max(0, (hover === null ? 1 : hover) + delta));
            dirty = true;
            event.preventDefault();
        });

        new ResizeObserver(function () { dirty = true; }).observe(container);
        return chart;
    }

    function clear(node) {
        while (node.firstChild) node.removeChild(node.firstChild);
    }

    function linePath(rows, xOf, yOf) {
        var d = '';
        for (var i = 0; i < rows.length; i++) {
            d += (i === 0 ? 'M' : 'L') + xOf(rows[i]).toFixed(1) + ' ' + yOf(rows[i]).toFixed(1);
        }
        return d;
    }

    function drawChart(chart, rows, hoverRow) {
        var box = chart.container.getBoundingClientRect();
        var width = Math.max(200, box.width);
        var height = Math.max(100, box.height);
        var m = chart.margin;
        var plotWidth = width - m.left - m.right;
        var plotHeight = height - m.top - m.bottom;
        chart.container.querySelector('svg').setAttribute('viewBox', '0 0 ' + width + ' ' + height);

        var firstTick = rows[0].tick;
        var xOf = function (row) { return m.left + (row.tick - firstTick) / (WINDOW - 1) * plotWidth; };

        var domain = chart.options.domain(rows);
        var yOf = function (v) {
            return m.top + (1 - (v - domain[0]) / (domain[1] - domain[0])) * plotHeight;
        };

        // Grid, axis labels
        clear(chart.gridLayer);
        var ticks = chart.options.ticks(domain);
        ticks.forEach(function (t) {
            var y = yOf(t.value);
            chart.gridLayer.appendChild(svg('line', {
                x1: m.left, x2: width - m.right, y1: y, y2: y,
                stroke: t.baseline ? COLORS.axis : COLORS.grid, 'stroke-width': 1
            }));
            var label = svg('text', { x: m.left - 8, y: y + 4, 'text-anchor': 'end' });
            label.textContent = t.label;
            chart.gridLayer.appendChild(label);
        });
        niceTicks(firstTick, firstTick + WINDOW - 1, 5).forEach(function (t) {
            var x = m.left + (t - firstTick) / (WINDOW - 1) * plotWidth;
            var label = svg('text', { x: x, y: height - 6, 'text-anchor': 'middle' });
            var date = market.dateAt(t);
            label.textContent = date ? formatDate(date, true) : 'Tick ' + t.toLocaleString('en-US');
            chart.gridLayer.appendChild(label);
        });

        // Data
        clear(chart.dataLayer);
        chart.options.draw(chart.dataLayer, rows, xOf, yOf, {
            left: m.left, right: width - m.right, top: m.top, bottom: m.top + plotHeight
        });

        // Hover
        if (hoverRow) {
            var hx = xOf(hoverRow);
            chart.crosshair.setAttribute('x1', hx);
            chart.crosshair.setAttribute('x2', hx);
            chart.crosshair.setAttribute('y1', m.top);
            chart.crosshair.setAttribute('y2', m.top + plotHeight);
            chart.crosshair.setAttribute('visibility', 'visible');
            chart.options.markers(chart.dataLayer, hoverRow, hx, yOf);
            fillTooltip(chart.tooltip, hoverRow, chart.options.tooltipRows(hoverRow));
            chart.tooltip.hidden = false;
            var tipWidth = chart.tooltip.offsetWidth;
            var left = hx + 12;
            if (left + tipWidth > width) left = hx - 12 - tipWidth;
            chart.tooltip.style.left = Math.max(0, left) + 'px';
        } else {
            chart.crosshair.setAttribute('visibility', 'hidden');
            chart.tooltip.hidden = true;
        }
    }

    function fillTooltip(tooltip, row, lines) {
        clear(tooltip);
        var title = document.createElement('div');
        title.className = 'sim-tooltip-title';
        title.textContent = tickTitle(row);
        tooltip.appendChild(title);
        lines.forEach(function (line) {
            var div = document.createElement('div');
            div.className = 'sim-tooltip-row';
            if (line.color) {
                var key = document.createElement('i');
                key.className = 'sim-key';
                key.style.background = line.color;
                div.appendChild(key);
            }
            var value = document.createElement('strong');
            value.textContent = line.value;
            var name = document.createElement('span');
            name.textContent = line.name;
            div.appendChild(value);
            div.appendChild(name);
            tooltip.appendChild(div);
        });
    }

    function marker(layer, x, y, color) {
        layer.appendChild(svg('circle', {
            cx: x, cy: y, r: 4, fill: color, stroke: COLORS.surface, 'stroke-width': 2
        }));
    }

    var priceChart = createChart(byId('price-chart'), {
        domain: function (rows) {
            var min = Infinity, max = -Infinity;
            rows.forEach(function (r) {
                min = Math.min(min, r.price, r.value);
                max = Math.max(max, r.price, r.value);
            });
            var pad = Math.max((max - min) * 0.08, 0.5);
            return [min - pad, max + pad];
        },
        ticks: function (domain) {
            return niceTicks(domain[0], domain[1], 4).map(function (v) {
                return { value: v, label: v.toFixed(v % 1 === 0 ? 0 : 1) };
            });
        },
        draw: function (layer, rows, xOf, yOf) {
            layer.appendChild(svg('path', {
                d: linePath(rows, xOf, function (r) { return yOf(r.value); }),
                fill: 'none', stroke: COLORS.value, 'stroke-width': 2,
                'stroke-linejoin': 'round', 'stroke-linecap': 'round'
            }));
            layer.appendChild(svg('path', {
                d: linePath(rows, xOf, function (r) { return yOf(r.price); }),
                fill: 'none', stroke: COLORS.price, 'stroke-width': 2,
                'stroke-linejoin': 'round', 'stroke-linecap': 'round'
            }));
        },
        markers: function (layer, row, x, yOf) {
            marker(layer, x, yOf(row.value), COLORS.value);
            marker(layer, x, yOf(row.price), COLORS.price);
        },
        tooltipRows: function (row) {
            return [
                { color: COLORS.price, value: formatPrice(row.price), name: 'Price' },
                { color: COLORS.value, value: formatPrice(row.value), name: 'Fair value' },
                { value: formatPercent(row.price / row.value - 1), name: 'Gap' }
            ];
        }
    });

    var clipCounter = 0;
    var moodChart = createChart(byId('mood-chart'), {
        domain: function () { return [-1, 1]; },
        ticks: function () {
            return [
                { value: 1, label: 'All buy' },
                { value: 0, label: 'Even', baseline: true },
                { value: -1, label: 'All sell' }
            ];
        },
        draw: function (layer, rows, xOf, yOf, plot) {
            var zero = yOf(0);
            var area = linePath(rows, xOf, function (r) { return yOf(r.mood); }) +
                'L' + xOf(rows[rows.length - 1]).toFixed(1) + ' ' + zero.toFixed(1) +
                'L' + xOf(rows[0]).toFixed(1) + ' ' + zero.toFixed(1) + 'Z';
            var id = 'sim-mood-clip-' + (clipCounter++ % 4);
            var defs = svg('defs', {});
            var above = svg('clipPath', { id: id + '-up' });
            above.appendChild(svg('rect', {
                x: plot.left, y: plot.top, width: plot.right - plot.left, height: zero - plot.top
            }));
            var below = svg('clipPath', { id: id + '-down' });
            below.appendChild(svg('rect', {
                x: plot.left, y: zero, width: plot.right - plot.left, height: plot.bottom - zero
            }));
            defs.appendChild(above);
            defs.appendChild(below);
            layer.appendChild(defs);
            layer.appendChild(svg('path', {
                d: area, fill: COLORS.buy, 'clip-path': 'url(#' + id + '-up)'
            }));
            layer.appendChild(svg('path', {
                d: area, fill: COLORS.sell, 'clip-path': 'url(#' + id + '-down)'
            }));
        },
        markers: function (layer, row, x, yOf) {
            marker(layer, x, yOf(row.mood), row.mood >= 0 ? COLORS.buy : COLORS.sell);
        },
        tooltipRows: function (row) {
            return [
                { color: COLORS.buy, value: buyingShare(row.mood), name: 'Buying' },
                { color: COLORS.sell, value: buyingShare(-row.mood), name: 'Selling' }
            ];
        }
    });

    // ---- Trader grid ---------------------------------------------------

    var crowdCanvas = byId('crowd');
    var crowdContext = crowdCanvas.getContext('2d');

    function drawCrowd() {
        var box = crowdCanvas.getBoundingClientRect();
        var scale = window.devicePixelRatio || 1;
        var pixels = Math.max(100, Math.round(box.width * scale));
        if (crowdCanvas.width !== pixels) {
            crowdCanvas.width = pixels;
            crowdCanvas.height = pixels;
        }
        var size = market.size;
        var cell = pixels / size;
        var gap = cell >= 6 ? Math.max(1, Math.round(scale)) : 0;
        crowdContext.fillStyle = COLORS.surface;
        crowdContext.fillRect(0, 0, pixels, pixels);
        for (var side = 1; side >= -1; side -= 2) {
            crowdContext.fillStyle = side === 1 ? COLORS.buy : COLORS.sell;
            for (var y = 0; y < size; y++) {
                for (var x = 0; x < size; x++) {
                    if (market.traders[y * size + x] !== side) continue;
                    var left = Math.round(x * cell);
                    var top = Math.round(y * cell);
                    crowdContext.fillRect(
                        left, top,
                        Math.round((x + 1) * cell) - left - gap,
                        Math.round((y + 1) * cell) - top - gap
                    );
                }
            }
        }
    }

    new ResizeObserver(function () { dirty = true; }).observe(crowdCanvas);

    // ---- Numbers, status, table ---------------------------------------

    function describe() {
        if (market.finished) {
            var last = market.history[market.history.length - 1];
            return { level: 'calm', icon: '✓', title: 'End of the real data.',
                text: 'The run reached ' + formatDate(last.date) + ', the latest day available. Press Start over to replay it.' };
        }
        var recent = market.history.slice(-100);
        var herd = 0;
        recent.forEach(function (r) { herd += Math.abs(r.mood); });
        herd /= recent.length;
        if (herd < 0.15) {
            return { level: 'calm', icon: '✓', title: 'Calm.',
                text: 'Traders are mostly thinking for themselves, so buyers and sellers balance out and the price stays near fair value.' };
        }
        if (herd < 0.45) {
            return { level: 'restless', icon: '!', title: 'Restless.',
                text: 'Groups of traders are starting to copy each other, and the price is drifting away from fair value at times.' };
        }
        return { level: 'herd', icon: '!', title: 'Herding.',
            text: 'Most traders are moving together, so the price overshoots and then snaps back.' };
    }

    function renderNumbers() {
        var stats = market.stats(250);
        byId('tile-price').textContent = formatPrice(stats.price);
        byId('tile-value').textContent = 'Fair value ' + formatPrice(stats.value);
        byId('tile-gap').textContent = formatPercent(stats.gap);
        byId('tile-gap-note').textContent =
            Math.abs(stats.gap) < 0.005 ? 'about right' : stats.gap > 0 ? 'too expensive' : 'too cheap';
        byId('tile-agreement').textContent = Math.round(stats.agreement * 100) + '%';
        byId('tile-agreement-note').textContent =
            Math.abs(stats.mood) < 0.02 ? 'evenly split' : stats.mood > 0 ? 'mostly buying' : 'mostly selling';
        byId('tile-volatility').textContent = (stats.volatility * 100).toFixed(2) + '%';
        byId('tile-drop').textContent = formatPercent(-stats.worstDrop);

        var buyers = Math.round((1 + stats.mood) / 2 * market.count);
        byId('crowd-caption').textContent =
            buyers.toLocaleString('en-US') + ' buying, ' +
            (market.count - buyers).toLocaleString('en-US') + ' selling';

        var status = describe();
        byId('status').dataset.level = status.level;
        byId('status-icon').textContent = status.icon;
        byId('status-title').textContent = status.title;
        byId('status-text').textContent = status.text;
    }

    function renderTable() {
        if (!byId('table-details').open) return;
        byId('table-first-heading').textContent = market.valuePath ? 'Date' : 'Tick';
        var body = byId('table-body');
        clear(body);
        market.history.slice(-TABLE_ROWS).reverse().forEach(function (row) {
            var tr = document.createElement('tr');
            [
                row.date ? formatDate(row.date) : row.tick.toLocaleString('en-US'),
                formatPrice(row.price),
                formatPrice(row.value),
                formatPercent(row.price / row.value - 1),
                buyingShare(row.mood),
                formatPercent(Math.exp(row.ret) - 1, 2)
            ].forEach(function (text) {
                var td = document.createElement('td');
                td.textContent = text;
                tr.appendChild(td);
            });
            body.appendChild(tr);
        });
    }

    function render() {
        var rows = market.history.slice(-WINDOW);
        var hoverRow = null;
        if (hover !== null) {
            var index = Math.round(hover * (WINDOW - 1));
            hoverRow = rows[Math.min(rows.length - 1, index)];
        }
        drawChart(priceChart, rows, hoverRow);
        drawChart(moodChart, rows, hoverRow);
        drawCrowd();
        renderNumbers();
        renderTable();
    }

    // ---- Controls ------------------------------------------------------

    var sliders = ['herding', 'fundamental', 'noise'];

    function readSliders() {
        sliders.forEach(function (name) {
            var value = parseFloat(byId(name).value);
            market[name] = value;
            byId(name + '-out').textContent = value.toFixed(name === 'fundamental' ? 0 : 1);
        });
        var active = null;
        for (var key in PRESETS) {
            var p = PRESETS[key];
            if (p.herding === market.herding && p.fundamental === market.fundamental && p.noise === market.noise) {
                active = key;
            }
        }
        document.querySelectorAll('[data-preset]').forEach(function (button) {
            button.setAttribute('aria-pressed', String(button.dataset.preset === active));
        });
    }

    sliders.forEach(function (name) {
        byId(name).addEventListener('input', readSliders);
    });

    document.querySelectorAll('[data-preset]').forEach(function (button) {
        button.addEventListener('click', function () {
            var preset = PRESETS[button.dataset.preset];
            sliders.forEach(function (name) { byId(name).value = preset[name]; });
            readSliders();
        });
    });

    function setRunning(value) {
        running = value;
        lastFrame = null;
        pending = 0;
        byId('play').textContent = running ? 'Pause' : 'Play';
    }

    byId('play').addEventListener('click', function () { setRunning(!running); });

    byId('step').addEventListener('click', function () {
        setRunning(false);
        market.step();
        dirty = true;
    });

    // ---- Real data as fair value ---------------------------------------

    var sourceSelect = byId('source');
    var sourceNote = byId('source-note');
    var sourceRequest = 0;

    function restart() {
        market.reset(newSeed());
        for (var warm = 0; warm < WARM_UP_TICKS; warm++) market.step();
        dirty = true;
    }

    function useRandomValue() {
        market.setValuePath(null);
        sourceNote.textContent = 'Fair value drifts at random, like made-up news arriving.';
        restart();
    }

    function useRealValue(id) {
        var request = ++sourceRequest;
        sourceNote.textContent = 'Loading real data from the BIS…';
        fetch(sourceSelect.dataset.api + id)
            .then(function (response) {
                return response.json().then(function (body) {
                    if (!response.ok) throw new Error(body.error || 'The data could not be loaded.');
                    return body;
                });
            })
            .then(function (body) {
                if (request !== sourceRequest) return;
                var path = body.observations.map(function (item) {
                    return { date: item[0], value: item[1] };
                });
                market.setValuePath(path);
                sourceNote.textContent =
                    'Fair value follows the real rate for the ' + body.title + ', from ' +
                    formatDate(path[0].date) + ' to ' + formatDate(path[path.length - 1].date) +
                    ', rescaled to start at 100. One tick is one trading day. Source: BIS.' +
                    (body.stale ? ' The BIS could not be reached just now, so this is the copy saved earlier.' : '');
                restart();
            })
            .catch(function (error) {
                if (request !== sourceRequest) return;
                sourceSelect.value = '';
                useRandomValue();
                sourceNote.textContent = (error.message || 'The data could not be loaded.') +
                    ' Fair value is drifting at random instead.';
            });
    }

    sourceSelect.addEventListener('change', function () {
        sourceRequest++;
        if (sourceSelect.value) useRealValue(sourceSelect.value);
        else useRandomValue();
    });

    byId('reset').addEventListener('click', restart);

    byId('speed').addEventListener('change', function (event) {
        ticksPerSecond = parseFloat(event.target.value);
    });

    document.querySelectorAll('[data-event]').forEach(function (button) {
        button.addEventListener('click', function () {
            var kind = button.dataset.event;
            if (kind === 'good-news') market.shockValue(0.10);
            if (kind === 'bad-news') market.shockValue(-0.10);
            if (kind === 'sell-rumour') market.rumour(-1, 0.25);
            // Take one tick so the effect shows even while paused.
            market.step();
            dirty = true;
        });
    });

    byId('table-details').addEventListener('toggle', function () { dirty = true; });

    byId('download').addEventListener('click', function () {
        var lines = ['tick,date,price,fair_value,mood,log_return'];
        market.history.forEach(function (row) {
            lines.push([
                row.tick, row.date || '', row.price.toFixed(4), row.value.toFixed(4),
                row.mood.toFixed(4), row.ret.toFixed(6)
            ].join(','));
        });
        var blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv' });
        var link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = 'pretend-market-seed-' + market.seed + '.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
    });

    // ---- Main loop -----------------------------------------------------

    function frame(now) {
        if (running) {
            if (lastFrame !== null) {
                pending += (now - lastFrame) / 1000 * ticksPerSecond;
            }
            lastFrame = now;
            var steps = Math.min(MAX_STEPS_PER_FRAME, Math.floor(pending));
            pending -= Math.floor(pending);
            for (var i = 0; i < steps; i++) market.step();
            if (steps > 0) dirty = true;
            if (market.finished) setRunning(false);
        }
        if (dirty) {
            dirty = false;
            render();
        }
        requestAnimationFrame(frame);
    }

    // Each run starts with some history on screen, so the charts are not empty.
    readSliders();
    useRandomValue();
    setRunning(running);
    requestAnimationFrame(frame);

    // Exposed for debugging from the browser console.
    window.pretendMarket = { get market() { return market; } };
})();
