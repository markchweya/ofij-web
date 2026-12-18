/*
 * data.js — the real-data page. Loads daily exchange rates (from the BIS,
 * through this app's /api/datasets routes) and shows the level, the daily
 * moves, and a few summary numbers.
 */
(function () {
    'use strict';

    var SVG_NS = 'http://www.w3.org/2000/svg';
    var TABLE_ROWS = 20;
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    var COLORS = { line: '#257de0', grid: '#e7e7e7', axis: '#c2c2c2', surface: '#ffffff' };

    function byId(id) { return document.getElementById(id); }

    function svg(name, attrs) {
        var node = document.createElementNS(SVG_NS, name);
        for (var key in attrs) node.setAttribute(key, attrs[key]);
        return node;
    }

    function clear(node) {
        while (node.firstChild) node.removeChild(node.firstChild);
    }

    function formatDate(iso) {
        var parts = iso.split('-');
        return parseInt(parts[2], 10) + ' ' + MONTHS[parseInt(parts[1], 10) - 1] + ' ' + parts[0];
    }

    function formatValue(x) {
        var digits = x >= 100 ? 1 : x >= 10 ? 2 : 4;
        return x.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
    }

    function formatPercent(x, digits) {
        var sign = x > 0 ? '+' : x < 0 ? '−' : '';
        return sign + Math.abs(x * 100).toFixed(digits == null ? 1 : digits) + '%';
    }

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

    var dataset = null;     // the loaded series, as sent by the server
    var rows = [];          // the selected range: {date, value, change}
    var hover = null;       // index into rows
    var loadCounter = 0;

    // ---- Charts --------------------------------------------------------

    function createChart(container, options) {
        var root = svg('svg', { 'aria-hidden': 'true' });
        var gridLayer = svg('g', {});
        var dataLayer = svg('g', {});
        var crosshair = svg('line', { stroke: '#666666', 'stroke-width': 1, visibility: 'hidden' });
        root.appendChild(gridLayer);
        root.appendChild(dataLayer);
        root.appendChild(crosshair);
        container.appendChild(root);

        var tooltip = document.createElement('div');
        tooltip.className = 'sim-tooltip';
        tooltip.hidden = true;
        container.appendChild(tooltip);

        var margin = { top: 10, right: 12, bottom: 30, left: 64 };

        function setHover(event) {
            if (rows.length === 0) return;
            var box = container.getBoundingClientRect();
            var plotWidth = box.width - margin.left - margin.right;
            var fraction = (event.clientX - box.left - margin.left) / plotWidth;
            fraction = Math.min(1, Math.max(0, fraction));
            hover = Math.round(fraction * (rows.length - 1));
            render();
        }
        container.addEventListener('pointermove', setHover);
        container.addEventListener('pointerdown', setHover);
        container.addEventListener('pointerleave', function () { hover = null; render(); });
        container.addEventListener('focus', function () {
            if (hover === null && rows.length) { hover = rows.length - 1; render(); }
        });
        container.addEventListener('blur', function () { hover = null; render(); });
        container.addEventListener('keydown', function (event) {
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
            if (rows.length === 0) return;
            var start = hover === null ? rows.length - 1 : hover;
            hover = Math.min(rows.length - 1, Math.max(0, start + (event.key === 'ArrowLeft' ? -1 : 1)));
            render();
            event.preventDefault();
        });
        new ResizeObserver(render).observe(container);

        return {
            container: container, root: root, margin: margin, gridLayer: gridLayer,
            dataLayer: dataLayer, crosshair: crosshair, tooltip: tooltip, options: options
        };
    }

    // Labels along the bottom: one per year, or per month for short ranges.
    function dateTicks() {
        var ticks = [];
        var byMonth = rows.length <= 400;
        var previous = null;
        rows.forEach(function (row, index) {
            var key = byMonth ? row.date.slice(0, 7) : row.date.slice(0, 4);
            if (previous !== null && key !== previous) {
                var month = parseInt(row.date.slice(5, 7), 10);
                var label = byMonth
                    ? MONTHS[month - 1] + (month === 1 ? ' ' + row.date.slice(0, 4) : '')
                    : row.date.slice(0, 4);
                ticks.push({ index: index, label: label });
            }
            previous = key;
        });
        return ticks;
    }

    function drawChart(chart) {
        var box = chart.container.getBoundingClientRect();
        var width = Math.max(200, box.width);
        var height = Math.max(100, box.height);
        var m = chart.margin;
        var plotWidth = width - m.left - m.right;
        var plotHeight = height - m.top - m.bottom;
        chart.root.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
        clear(chart.gridLayer);
        clear(chart.dataLayer);
        chart.crosshair.setAttribute('visibility', 'hidden');
        chart.tooltip.hidden = true;
        if (rows.length < 2) return;

        var xOf = function (index) { return m.left + index / (rows.length - 1) * plotWidth; };
        var domain = chart.options.domain();
        var yOf = function (v) {
            return m.top + (1 - (v - domain[0]) / (domain[1] - domain[0])) * plotHeight;
        };

        niceTicks(domain[0], domain[1], chart.options.tickTarget || 4).forEach(function (t) {
            var y = yOf(t);
            chart.gridLayer.appendChild(svg('line', {
                x1: m.left, x2: width - m.right, y1: y, y2: y,
                stroke: chart.options.baseline === t ? COLORS.axis : COLORS.grid, 'stroke-width': 1
            }));
            var label = svg('text', { x: m.left - 8, y: y + 4, 'text-anchor': 'end' });
            label.textContent = chart.options.tickLabel(t);
            chart.gridLayer.appendChild(label);
        });

        // Skip date labels that would run into the previous one.
        var lastLabelX = -Infinity;
        dateTicks().forEach(function (t) {
            var x = xOf(t.index);
            if (x - lastLabelX < 56 || x > width - m.right - 16) return;
            lastLabelX = x;
            var label = svg('text', { x: x, y: height - 8, 'text-anchor': 'middle' });
            label.textContent = t.label;
            chart.gridLayer.appendChild(label);
        });

        chart.options.draw(chart.dataLayer, xOf, yOf);

        if (hover !== null && rows[hover]) {
            var row = rows[hover];
            var hx = xOf(hover);
            chart.crosshair.setAttribute('x1', hx);
            chart.crosshair.setAttribute('x2', hx);
            chart.crosshair.setAttribute('y1', m.top);
            chart.crosshair.setAttribute('y2', m.top + plotHeight);
            chart.crosshair.setAttribute('visibility', 'visible');
            chart.dataLayer.appendChild(svg('circle', {
                cx: hx, cy: yOf(chart.options.value(row)), r: 4,
                fill: COLORS.line, stroke: COLORS.surface, 'stroke-width': 2
            }));

            clear(chart.tooltip);
            var title = document.createElement('div');
            title.className = 'sim-tooltip-title';
            title.textContent = formatDate(row.date);
            chart.tooltip.appendChild(title);
            chart.options.tooltip(row).forEach(function (line) {
                var div = document.createElement('div');
                div.className = 'sim-tooltip-row';
                var value = document.createElement('strong');
                value.textContent = line.value;
                var name = document.createElement('span');
                name.textContent = line.name;
                div.appendChild(value);
                div.appendChild(name);
                chart.tooltip.appendChild(div);
            });
            chart.tooltip.hidden = false;
            var tipWidth = chart.tooltip.offsetWidth;
            var left = hx + 12;
            if (left + tipWidth > width) left = hx - 12 - tipWidth;
            chart.tooltip.style.left = Math.max(0, left) + 'px';
        }
    }

    var levelChart = createChart(byId('level-chart'), {
        domain: function () {
            var min = Infinity, max = -Infinity;
            rows.forEach(function (r) { min = Math.min(min, r.value); max = Math.max(max, r.value); });
            var pad = (max - min) * 0.08 || max * 0.01;
            return [min - pad, max + pad];
        },
        tickLabel: function (t) {
            return t.toLocaleString('en-US', { maximumFractionDigits: 4 });
        },
        value: function (row) { return row.value; },
        draw: function (layer, xOf, yOf) {
            var d = '';
            rows.forEach(function (row, index) {
                d += (index === 0 ? 'M' : 'L') + xOf(index).toFixed(1) + ' ' + yOf(row.value).toFixed(1);
            });
            layer.appendChild(svg('path', {
                d: d, fill: 'none', stroke: COLORS.line, 'stroke-width': 2,
                'stroke-linejoin': 'round', 'stroke-linecap': 'round'
            }));
        },
        tooltip: function (row) {
            return [
                { value: formatValue(row.value), name: dataset.unit },
                { value: formatPercent(row.change, 2), name: 'change on the day' }
            ];
        }
    });

    var changeChart = createChart(byId('change-chart'), {
        baseline: 0,
        tickTarget: 6,
        domain: function () {
            var biggest = 0;
            rows.forEach(function (r) { biggest = Math.max(biggest, Math.abs(r.change)); });
            biggest = (biggest || 0.01) * 1.1;
            return [-biggest, biggest];
        },
        tickLabel: function (t) { return formatPercent(t, Math.abs(t) < 0.01 && t !== 0 ? 1 : 0); },
        value: function (row) { return row.change; },
        draw: function (layer, xOf, yOf) {
            // One thin vertical stroke per day, from zero to that day's move.
            var zero = yOf(0).toFixed(1);
            var d = '';
            rows.forEach(function (row, index) {
                var x = xOf(index).toFixed(1);
                d += 'M' + x + ' ' + zero + 'L' + x + ' ' + yOf(row.change).toFixed(1);
            });
            layer.appendChild(svg('path', {
                d: d, fill: 'none', stroke: COLORS.line, 'stroke-width': 1
            }));
        },
        tooltip: function (row) {
            return [{ value: formatPercent(row.change, 2), name: 'change on the day' }];
        }
    });

    // ---- Numbers and table --------------------------------------------

    function renderNumbers() {
        var last = rows[rows.length - 1];
        var first = rows[0];
        byId('tile-latest').textContent = formatValue(last.value);
        byId('tile-latest-note').textContent = dataset.unit + ', ' + formatDate(last.date);
        byId('tile-change').textContent = formatPercent(last.value / first.value - 1);
        byId('tile-change-note').textContent = 'since ' + formatDate(first.date);

        // Daily moves, skipping the first day of the range (it has no day before it).
        var moves = rows.slice(1).map(function (r) { return r.change; });
        var mean = 0;
        moves.forEach(function (x) { mean += x; });
        mean /= moves.length;
        var variance = 0;
        moves.forEach(function (x) { variance += (x - mean) * (x - mean); });
        var typical = Math.sqrt(variance / (moves.length - 1));
        byId('tile-typical').textContent = (typical * 100).toFixed(2) + '%';

        var biggest = rows[1];
        rows.slice(1).forEach(function (r) {
            if (Math.abs(r.change) > Math.abs(biggest.change)) biggest = r;
        });
        byId('tile-biggest').textContent = formatPercent(biggest.change);
        byId('tile-biggest-note').textContent = 'on ' + formatDate(biggest.date);

        var wild = moves.filter(function (x) { return Math.abs(x - mean) > 3 * typical; }).length;
        var expected = moves.length * 0.0027;
        byId('tile-wild').textContent = String(wild);
        byId('tile-wild-note').textContent =
            'a bell curve would predict about ' + (expected < 1 ? expected.toFixed(1) : Math.round(expected));
    }

    function renderTable() {
        var body = byId('table-body');
        clear(body);
        rows.slice(-TABLE_ROWS).reverse().forEach(function (row) {
            var tr = document.createElement('tr');
            [formatDate(row.date), formatValue(row.value), formatPercent(row.change, 2)].forEach(function (text) {
                var td = document.createElement('td');
                td.textContent = text;
                tr.appendChild(td);
            });
            body.appendChild(tr);
        });
    }

    function render() {
        drawChart(levelChart);
        drawChart(changeChart);
    }

    // ---- Loading and controls -----------------------------------------

    function setMessage(text, isError) {
        var message = byId('message');
        message.hidden = !text;
        message.textContent = text || '';
        message.dataset.level = isError ? 'error' : 'info';
    }

    function applyRange() {
        if (!dataset) return;
        var all = dataset.observations;
        var years = byId('range').value;
        var from = 0;
        if (years !== 'all') {
            var lastDate = new Date(all[all.length - 1][0] + 'T00:00:00Z');
            lastDate.setUTCFullYear(lastDate.getUTCFullYear() - parseInt(years, 10));
            var cutoff = lastDate.toISOString().slice(0, 10);
            while (from < all.length - 2 && all[from][0] < cutoff) from++;
        }
        rows = [];
        for (var i = from; i < all.length; i++) {
            rows.push({
                date: all[i][0],
                value: all[i][1],
                change: i > 0 ? all[i][1] / all[i - 1][1] - 1 : 0
            });
        }
        hover = null;
        byId('level-title').textContent = dataset.title;
        byId('data-content').style.opacity = '1';
        renderNumbers();
        renderTable();
        render();
    }

    function load(id) {
        var ticket = ++loadCounter;
        setMessage(dataset ? '' : 'Loading real data from the BIS…', false);
        byId('data-content').style.opacity = dataset ? '0.5' : '0';
        fetch(byId('data-root').dataset.api + id)
            .then(function (response) {
                return response.json().then(function (body) {
                    if (!response.ok) throw new Error(body.error || 'The data could not be loaded.');
                    return body;
                });
            })
            .then(function (body) {
                if (ticket !== loadCounter) return;
                dataset = body;
                setMessage(body.stale
                    ? 'The BIS could not be reached just now, so this is the copy saved earlier.'
                    : '', false);
                applyRange();
            })
            .catch(function (error) {
                if (ticket !== loadCounter) return;
                setMessage(error.message || 'The data could not be loaded.', true);
            });
    }

    byId('dataset').addEventListener('change', function (event) { load(event.target.value); });
    byId('range').addEventListener('change', applyRange);

    byId('download').addEventListener('click', function () {
        if (!rows.length) return;
        var lines = ['date,' + dataset.currency + '_per_usd,daily_change'];
        rows.forEach(function (row) {
            lines.push([row.date, row.value, row.change.toFixed(6)].join(','));
        });
        var blob = new Blob([lines.join('\n') + '\n'], { type: 'text/csv' });
        var link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = dataset.id + '-bis.csv';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000);
    });

    load(byId('dataset').value);
})();
