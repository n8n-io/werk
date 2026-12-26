(() => {
  // What the render check reads: the page's errors, and a promise that settles once everything is drawn.
  const errors = (window.__canvasErrors = []);

  const report = e => {
    errors.push(String((e && e.message) || e));
  };

  addEventListener('error', e => report(e.error || e.message));
  addEventListener('unhandledrejection', e => report(e.reason));
  let markReady;
  window.__canvasReady = new Promise(r => (markReady = r));

  const wires = [];
  let svg;
  const el = s => (typeof s === 'string' ? document.querySelector(s) : s);
  const NS = 'http://www.w3.org/2000/svg';

  // The page's way out of its frame: the app opens a project file beside the chat, or starts a question in the composer.
  const post = msg => {
    if (parent !== window)
      parent.postMessage(Object.assign({source: 'rokura-preview'}, msg), '*');
  };

  /** open("src/file.ts:12"): shows that project file in the app. Any element with data-open does the same on click. */
  const open = path => post({type: 'open-file', path: String(path)});
  /** ask("About X: "): puts the text in the composer for the user to finish. Any element with data-ask does the same. */
  const ask = text => post({type: 'ask', text: String(text)});
  document.addEventListener('click', e => {
    const t =
      e.target && e.target.closest
        ? e.target.closest('[data-open], [data-ask]')
        : null;

    if (!t) return;
    e.preventDefault();
    if (t.hasAttribute('data-open')) open(t.getAttribute('data-open'));
    else ask(t.getAttribute('data-ask'));
  });

  function layer() {
    if (svg) return svg;
    svg = document.createElementNS(NS, 'svg');
    svg.classList.add('wires');
    document.body.prepend(svg);

    return svg;
  }

  function marker(cls) {
    const id = 'ah-' + (cls || 'base');

    if (!svg.querySelector('#' + id)) {
      let defs = svg.querySelector('defs');
      if (!defs) svg.prepend((defs = document.createElementNS(NS, 'defs')));
      defs.insertAdjacentHTML(
        'beforeend',
        '<marker id="' +
          id +
          '" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M0,0L10,5L0,10z" style="fill:' +
          (cls === 'issue'
            ? 'var(--color-danger)'
            : cls === 'hot'
              ? 'var(--color-ink)'
              : 'currentColor') +
          ';stroke:none"/></marker>',
      );
    }

    return 'url(#' + id + ')';
  }

  function draw() {
    if (!svg) return;
    const root = document.body.getBoundingClientRect();
    svg.setAttribute('height', document.body.scrollHeight);

    for (const w of wires) {
      const fa = el(w.from),
        fb = el(w.to);

      if (!fa || !fb) continue;
      const a = fa.getBoundingClientRect(),
        b = fb.getBoundingClientRect();

      const acx = a.left + a.width / 2 - root.left,
        bcx = b.left + b.width / 2 - root.left;

      const acy = a.top + a.height / 2 - root.top,
        bcy = b.top + b.height / 2 - root.top;

      let d, lx, ly;

      if (b.top < a.bottom && a.top < b.bottom) {
        const right = acx < bcx;
        const x1 = (right ? a.right : a.left) - root.left,
          x2 = (right ? b.left : b.right) - root.left,
          mx = (x1 + x2) / 2;

        d =
          'M' +
          x1 +
          ',' +
          acy +
          ' C' +
          mx +
          ',' +
          acy +
          ' ' +
          mx +
          ',' +
          bcy +
          ' ' +
          x2 +
          ',' +
          bcy;

        lx = mx;
        ly = (acy + bcy) / 2 - 5;
      } else {
        const down = acy < bcy;
        const y1 = (down ? a.bottom : a.top) - root.top,
          y2 = (down ? b.top : b.bottom) - root.top,
          my = (y1 + y2) / 2;

        d =
          'M' +
          acx +
          ',' +
          y1 +
          ' C' +
          acx +
          ',' +
          my +
          ' ' +
          bcx +
          ',' +
          my +
          ' ' +
          bcx +
          ',' +
          y2;

        lx = (acx + bcx) / 2 + 6;
        ly = my + 3;
      }

      w.path.setAttribute('d', d);
      w.path.setAttribute(
        'marker-end',
        marker(
          w.path.classList.contains('hot') ? 'hot' : w.issue ? 'issue' : '',
        ),
      );

      if (w.text) {
        w.text.setAttribute('x', lx);
        w.text.setAttribute('y', ly);
      }
    }
  }

  function connect(from, to, opts) {
    opts = opts || {};
    const s = layer();
    const path = document.createElementNS(NS, 'path');
    if (opts.issue) path.classList.add('issue');
    if (opts.dashed) path.classList.add('dashed');
    s.appendChild(path);
    let text;

    if (opts.label) {
      text = document.createElementNS(NS, 'text');
      text.textContent = opts.label;
      s.appendChild(text);
    }

    wires.push({from, to, path, text, issue: !!opts.issue});
    requestAnimationFrame(draw);
  }

  document.addEventListener('click', e => {
    const n = e.target.closest && e.target.closest('.node');
    if (!wires.length || (n && !(n instanceof HTMLElement))) return;
    const nodes = [...document.querySelectorAll('.node')];

    if (!n || n.classList.contains('hot')) {
      nodes.forEach(x => x.classList.remove('hot', 'dim'));
      wires.forEach(w => w.path.classList.remove('hot'));
    } else {
      const near = new Set([n]);
      wires.forEach(w => {
        const on = el(w.from) === n || el(w.to) === n;
        w.path.classList.toggle('hot', on);

        if (on) {
          near.add(el(w.from));
          near.add(el(w.to));
        }
      });

      nodes.forEach(x => {
        x.classList.toggle('hot', x === n);
        x.classList.toggle('dim', !near.has(x));
      });
    }

    draw();
  });

  function players() {
    document.querySelectorAll('.player').forEach(p => {
      const items = [
        ...document.querySelectorAll(p.dataset.for + ' [data-step]'),
      ];

      if (!items.length) return;
      let i = 0;
      p.innerHTML =
        '<button type="button">◀</button><button type="button">▶</button><span class="badge"></span>';

      const show = () => {
        items.forEach((x, j) => x.classList.toggle('on', j <= i));
        p.querySelector('span').textContent = i + 1 + ' / ' + items.length;
      };

      p.children[0].onclick = () => {
        i = Math.max(0, i - 1);
        show();
      };

      p.children[1].onclick = () => {
        i = Math.min(items.length - 1, i + 1);
        show();
      };

      show();
    });
  }

  // ---------------------------------------------------------------------------------------------- shared helpers
  const esc = s =>
    String(s == null ? '' : s).replace(
      /[&<>"]/g,
      c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'})[c],
    );

  const color = (s, i) => s.color || 'var(--series-' + ((i % 6) + 1) + ')';
  const svgOf = (w, h, inner) =>
    '<svg xmlns="' +
    NS +
    '" viewBox="0 0 ' +
    w +
    ' ' +
    h +
    '" height="' +
    h +
    '">' +
    inner +
    '</svg>';

  const later = [];

  /** Draws now, and again whenever the container's width changes. */
  function responsive(host, render) {
    let last = -1;

    const run = () => {
      const w = host.clientWidth;

      if (w && w !== last) {
        last = w;
        render(w);
        draw();
      }
    };

    later.push(run);
    new ResizeObserver(run).observe(host);
    run();
  }

  function niceTicks(min, max, count) {
    if (min === max) {
      max = min + 1;
    }

    const span = max - min,
      raw = span / count,
      mag = Math.pow(10, Math.floor(Math.log10(raw)));

    const step =
      [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => span / s <= count) ||
      mag * 10;

    const lo = Math.floor(min / step) * step,
      hi = Math.ceil(max / step) * step,
      out = [];

    for (let v = lo; v <= hi + step / 2; v += step) out.push(+v.toFixed(10));

    return out;
  }

  function formatter(f) {
    if (typeof f === 'function') return f;
    const short = v =>
      Math.abs(v) >= 1e6
        ? +(v / 1e6).toFixed(1) + 'M'
        : Math.abs(v) >= 1e3
          ? +(v / 1e3).toFixed(1) + 'k'
          : String(+(+v).toFixed(2));

    if (f === '%') return v => short(v) + '%';
    if (typeof f === 'string') return v => short(v) + f;

    return short;
  }

  function tooltip(host) {
    let tip = host.querySelector('.tip');

    if (!tip) {
      host.style.position = 'relative';
      tip = document.createElement('div');
      tip.className = 'tip';
      host.appendChild(tip);
    }

    host.onmousemove = e => {
      const m = e.target.closest && e.target.closest('[data-tip]');

      if (!m) {
        tip.style.opacity = 0;

        return;
      }

      const r = host.getBoundingClientRect();
      tip.textContent = m.getAttribute('data-tip');
      tip.style.left = e.clientX - r.left + 12 + 'px';
      tip.style.top = e.clientY - r.top - 28 + 'px';
      tip.style.opacity = 1;
    };

    host.onmouseleave = () => {
      tip.style.opacity = 0;
    };
  }

  function legend(series) {
    return (
      '<div class="legend">' +
      series
        .map(
          (s, i) =>
            '<span><i style="background:' +
            color(s, i) +
            '"></i>' +
            esc(s.name) +
            '</span>',
        )
        .join('') +
      '</div>'
    );
  }

  // ------------------------------------------------------------------------------------------------------ charts
  /**
   * chart(target, { type: "line" | "area" | "bar" | "stacked" | "hbar" | "scatter" | "donut", labels, series: [{ name, values, color }],
   * xLabel, yLabel, format: "%" | "ms" | fn, height, min, notes: [{ at: label, text }] }).
   */
  function chart(target, o) {
    const host = el(target);
    host.classList.add('chart');
    const series = o.series || [];
    const labels =
      o.labels || (series[0] ? series[0].values.map((_, i) => i + 1) : []);

    const fmt = formatter(o.format);
    const H = o.height || 260;
    const box = document.createElement('div');
    host.innerHTML = '';
    host.appendChild(box);
    if (series.length > 1 || o.type === 'donut')
      host.insertAdjacentHTML(
        'beforeend',
        o.type === 'donut'
          ? legend(
              labels.map((l, i) => ({
                name: l + ' · ' + fmt(series[0].values[i]),
                color: (series[0].colors || [])[i],
              })),
            )
          : legend(series),
      );
    tooltip(host);
    responsive(host, W => {
      if (o.type === 'donut')
        return (box.innerHTML = donut(W, H, labels, series[0], fmt));
      const hbar = o.type === 'hbar';
      const L = hbar
          ? Math.min(
              160,
              12 + 6.5 * Math.max(...labels.map(l => String(l).length)),
            )
          : 48,
        R = 14,
        T = 12,
        B = o.xLabel ? 40 : 26;

      const iw = W - L - R,
        ih = H - T - B;

      const scatter = o.type === 'scatter';
      const stacked = o.type === 'stacked';
      const vals = [];
      if (stacked)
        labels.forEach((_, i) =>
          vals.push(series.reduce((t, s) => t + (+s.values[i] || 0), 0)),
        );
      else
        series.forEach(s =>
          s.values.forEach(v => vals.push(scatter ? v[1] : +v)),
        );
      const xs = scatter ? series.flatMap(s => s.values.map(v => v[0])) : [];
      const ticks = niceTicks(
        o.min != null ? o.min : Math.min(0, ...vals),
        Math.max(...vals),
        5,
      );

      const lo = ticks[0],
        hi = ticks[ticks.length - 1];

      const vpos = v =>
        hbar ? ((v - lo) / (hi - lo)) * iw : ih - ((v - lo) / (hi - lo)) * ih;

      const xt = scatter
        ? niceTicks(Math.min(...xs), Math.max(...xs), 6)
        : null;

      const band = (hbar ? ih : iw) / Math.max(1, labels.length);
      const xpos = scatter
        ? v => ((v - xt[0]) / (xt[xt.length - 1] - xt[0])) * iw
        : i => band * i + band / 2;

      let g =
        '<g transform="translate(' + L + ',' + T + ')"><g class="grid axis">';

      ticks.forEach(t => {
        const p = vpos(t);
        g += hbar
          ? '<line x1="' +
            p +
            '" x2="' +
            p +
            '" y1="0" y2="' +
            ih +
            '"/><text x="' +
            p +
            '" y="' +
            (ih + 14) +
            '" text-anchor="middle">' +
            esc(fmt(t)) +
            '</text>'
          : '<line x1="0" x2="' +
            iw +
            '" y1="' +
            p +
            '" y2="' +
            p +
            '"/><text x="-8" y="' +
            (p + 3) +
            '" text-anchor="end">' +
            esc(fmt(t)) +
            '</text>';
      });

      const every = Math.ceil(labels.length / Math.max(1, Math.floor(iw / 64)));
      if (scatter)
        xt.forEach(
          t =>
            (g +=
              '<text x="' +
              xpos(t) +
              '" y="' +
              (ih + 16) +
              '" text-anchor="middle">' +
              esc(fmt(t)) +
              '</text>'),
        );
      else
        labels.forEach((l, i) => {
          if (hbar)
            g +=
              '<text x="-8" y="' +
              (xpos(i) + 3) +
              '" text-anchor="end">' +
              esc(l) +
              '</text>';
          else if (i % every === 0)
            g +=
              '<text x="' +
              xpos(i) +
              '" y="' +
              (ih + 16) +
              '" text-anchor="middle">' +
              esc(l) +
              '</text>';
        });
      g += '</g>';
      if (o.yLabel)
        g +=
          '<text class="axis-title" transform="rotate(-90)" x="' +
          -ih / 2 +
          '" y="' +
          (12 - L) +
          '" text-anchor="middle">' +
          esc(o.yLabel) +
          '</text>';
      if (o.xLabel)
        g +=
          '<text class="axis-title" x="' +
          iw / 2 +
          '" y="' +
          (ih + 34) +
          '" text-anchor="middle">' +
          esc(o.xLabel) +
          '</text>';

      if (o.type === 'bar' || hbar || stacked) {
        const base = stacked ? labels.map(() => 0) : null;
        const n = stacked ? 1 : series.length,
          bw = Math.min(48, (band * 0.72) / n);

        series.forEach((s, si) =>
          s.values.forEach((v, i) => {
            v = +v || 0;
            const off = stacked ? 0 : (si - (n - 1) / 2) * bw;
            const from = stacked ? base[i] : Math.max(lo, 0),
              to = from + (stacked ? v : v - from);

            if (stacked) base[i] += v;
            const a = vpos(from),
              b = vpos(stacked ? to : v),
              c = xpos(i) + off - bw / 2;

            const tip = esc(
              (s.name ? s.name + ' · ' : '') + labels[i] + ': ' + fmt(v),
            );

            g += hbar
              ? '<rect class="mark" data-tip="' +
                tip +
                '" x="' +
                Math.min(a, b) +
                '" y="' +
                c +
                '" width="' +
                Math.abs(b - a) +
                '" height="' +
                bw +
                '" rx="3" fill="' +
                color(s, si) +
                '"/>'
              : '<rect class="mark" data-tip="' +
                tip +
                '" x="' +
                c +
                '" y="' +
                Math.min(a, b) +
                '" width="' +
                bw +
                '" height="' +
                Math.abs(b - a) +
                '" rx="3" fill="' +
                color(s, si) +
                '"/>';
          }),
        );
      } else {
        series.forEach((s, si) => {
          const pts = s.values.map((v, i) =>
            scatter ? [xpos(v[0]), vpos(v[1]), v] : [xpos(i), vpos(+v), v],
          );

          const line = pts
            .map((p, i) => (i ? 'L' : 'M') + p[0] + ',' + p[1])
            .join('');

          if (o.type === 'area')
            g +=
              '<path d="' +
              line +
              'L' +
              pts[pts.length - 1][0] +
              ',' +
              vpos(Math.max(lo, 0)) +
              'L' +
              pts[0][0] +
              ',' +
              vpos(Math.max(lo, 0)) +
              'Z" fill="' +
              color(s, si) +
              '" opacity=".18"/>';
          if (!scatter)
            g +=
              '<path d="' +
              line +
              '" fill="none" stroke="' +
              color(s, si) +
              '" stroke-width="2" stroke-linejoin="round"/>';
          pts.forEach((p, i) => {
            const tip = esc(
              (s.name ? s.name + ' · ' : '') +
                (scatter
                  ? fmt(p[2][0]) + ', ' + fmt(p[2][1])
                  : labels[i] + ': ' + fmt(p[2])),
            );

            g +=
              '<circle class="mark" data-tip="' +
              tip +
              '" cx="' +
              p[0] +
              '" cy="' +
              p[1] +
              '" r="' +
              (scatter ? 4 : 3) +
              '" fill="' +
              color(s, si) +
              '" stroke="var(--color-surface)" stroke-width="1.5"/>';
          });
        });
      }

      (o.notes || []).forEach(n => {
        const i = labels.indexOf(n.at);
        if (i < 0) return;
        const x = xpos(i);
        g +=
          '<line class="note-line" x1="' +
          x +
          '" x2="' +
          x +
          '" y1="0" y2="' +
          ih +
          '"/><text class="note-text" x="' +
          (x + 4) +
          '" y="10">' +
          esc(n.text) +
          '</text>';
      });

      box.innerHTML = svgOf(W, H, g + '</g>');
    });
  }

  function donut(W, H, labels, s, fmt) {
    const total = s.values.reduce((t, v) => t + (+v || 0), 0) || 1,
      r = Math.min(H, W) / 2 - 8,
      cx = W / 2,
      cy = H / 2;

    let a = -Math.PI / 2,
      g = '';

    s.values.forEach((v, i) => {
      const sweep = ((+v || 0) / total) * Math.PI * 2,
        b = a + sweep,
        large = sweep > Math.PI ? 1 : 0;

      const p = (ang, rad) =>
        cx + Math.cos(ang) * rad + ',' + (cy + Math.sin(ang) * rad);

      const fill = (s.colors || [])[i] || 'var(--series-' + ((i % 6) + 1) + ')';
      g +=
        '<path class="mark" data-tip="' +
        esc(
          labels[i] +
            ': ' +
            fmt(v) +
            ' (' +
            Math.round((+v / total) * 100) +
            '%)',
        ) +
        '" fill="' +
        fill +
        '" d="M' +
        p(a, r) +
        'A' +
        r +
        ',' +
        r +
        ' 0 ' +
        large +
        ' 1 ' +
        p(b - 0.0001, r) +
        'L' +
        p(b - 0.0001, r * 0.6) +
        'A' +
        r * 0.6 +
        ',' +
        r * 0.6 +
        ' 0 ' +
        large +
        ' 0 ' +
        p(a, r * 0.6) +
        'Z" stroke="var(--color-canvas)" stroke-width="2"/>';

      a = b;
    });

    g +=
      '<text x="' +
      cx +
      '" y="' +
      (cy + 5) +
      '" text-anchor="middle" style="font-size:16px;font-weight:600;fill:var(--color-ink)">' +
      esc(s.center != null ? s.center : fmt(total)) +
      '</text>';

    return svgOf(W, H, g);
  }

  // ----------------------------------------------------------------------------------------- diagrams (Mermaid)
  const domReady = new Promise(r => addEventListener('DOMContentLoaded', r));
  const loaded = new Promise(r => addEventListener('load', r));
  let mermaidLoad;

  function loadMermaid() {
    return (mermaidLoad =
      mermaidLoad ||
      new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '__KIT__/mermaid.js';

        s.onload = () => {
          // mermaid.min.js registers a window "load" listener with startOnLoad: true.
          // Disable it synchronously before any await (e.g. fonts) can yield to window.load,
          // otherwise Mermaid auto-renders <pre class="mermaid"> in its default light theme
          // and sets data-processed="true", causing our themed mermaid.run() to skip it.
          if (window.mermaid) window.mermaid.initialize({startOnLoad: false});
          resolve(window.mermaid);
        };

        s.onerror = () => reject(new Error("The diagram library didn't load."));
        document.head.appendChild(s);
      }));
  }

  /** A token's colour as #rrggbb, whatever CSS it's written in (Mermaid can't read var() or color-mix()). */
  const hex = (() => {
    const ctx = document
      .createElement('canvas')
      .getContext('2d', {willReadFrequently: true});

    const resolveCss = name => {
      const probe = document.createElement('i');
      probe.style.color = 'var(--' + name + ')';
      document.body.appendChild(probe);
      const css = getComputedStyle(probe).color;
      probe.remove();

      return css;
    };

    return (name, backdrop = 'color-surface') => {
      const css = resolveCss(name);
      ctx.clearRect(0, 0, 1, 1);

      if (backdrop && backdrop !== name) {
        ctx.fillStyle = resolveCss(backdrop);
        ctx.fillRect(0, 0, 1, 1);
      }

      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;

      return (
        '#' +
        [d[0], d[1], d[2]].map(v => v.toString(16).padStart(2, '0')).join('')
      );
    };
  })();

  async function renderMermaid() {
    const blocks = [...document.querySelectorAll('pre.mermaid, div.mermaid')];
    if (!blocks.length) return;
    const mermaid = await loadMermaid();

    try {
      await document.fonts.load('13px "Inter Variable"');
      await document.fonts.ready;
    } catch {}

    const c = n => hex('color-' + n);
    const isDark = document.documentElement.dataset.mode === 'dark';
    const nodeBg = isDark ? c('surface-soft') : c('surface');
    const fontFamily = getComputedStyle(document.body).fontFamily;
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: 'base',
      fontFamily,
      flowchart: {
        curve: 'basis',
        padding: 12,
        nodeSpacing: 40,
        rankSpacing: 52,
        diagramPadding: 8,
        subGraphTitleMargin: {top: 8, bottom: 4},
        htmlLabels: true,
        useMaxWidth: true,
        wrappingWidth: 220,
      },
      sequence: {useMaxWidth: true},
      themeVariables: {
        darkMode: isDark,
        fontFamily,
        fontSize: '13px',
        background: c('canvas'),
        mainBkg: nodeBg,
        primaryColor: nodeBg,
        primaryBorderColor: c('hairline-strong'),
        nodeBorder: c('hairline-strong'),
        primaryTextColor: c('ink'),
        nodeTextColor: c('ink'),
        secondaryColor: c('surface-card'),
        tertiaryColor: c('surface-card'),
        lineColor: c('muted-soft'),
        defaultLinkColor: c('muted-soft'),
        arrowheadColor: c('muted-soft'),
        textColor: c('body'),
        clusterBkg: c('surface-card'),
        clusterBorder: c('hairline'),
        edgeLabelBackground: c('canvas'),
        titleColor: c('muted'),
        noteBkgColor: c('warning-soft'),
        noteTextColor: c('ink'),
        noteBorderColor: c('hairline'),
        actorBkg: nodeBg,
        actorBorder: c('hairline-strong'),
        actorTextColor: c('ink'),
        actorLineColor: c('hairline-strong'),
        signalColor: c('ink'),
        signalTextColor: c('body'),
        labelBoxBkgColor: c('surface-card'),
        labelBoxBorderColor: c('hairline'),
        errorBkgColor: c('error-soft'),
        errorTextColor: c('error-ink'),
      },
    });

    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];

      try {
        await mermaid.run({nodes: [b]});
        b.classList.add('mm');
        wire(b);
      } catch (e) {
        report(
          'Diagram ' + (i + 1) + " didn't draw: " + ((e && e.message) || e),
        );

        b.classList.add('mm');
      }
    }
  }

  /** Indexes a drawn diagram's boxes and arrows by the ids in its source, tints its zones, and wires clicks. */
  function wire(b) {
    const svg = b.querySelector('svg');
    if (!svg) return;
    const ids = b.__ids,
      meta = b.__meta || {},
      nodes = new Map(),
      edges = [];

    svg.querySelectorAll('g.node').forEach(g => {
      const m = /-flowchart-(.+)-\d+$/.exec(g.id);
      if (!m) return;
      const id = ids ? ids.get(m[1]) || m[1] : m[1];
      nodes.set(id, g);
      g.__id = id;
      if (meta[id] && meta[id].kind) g.classList.add(meta[id].kind);
    });

    const raw = new Map(
      [...nodes].map(([id, g]) => [/-flowchart-(.+)-\d+$/.exec(g.id)[1], id]),
    );

    svg
      .querySelectorAll("path[data-id^='L_'], path.flowchart-link")
      .forEach(p => {
        const core = (p.getAttribute('data-id') || '')
          .replace(/^L_/, '')
          .replace(/_\d+$/, '');

        for (const [a, from] of raw) {
          const rest = core.slice(a.length + 1);

          if (core.startsWith(a + '_') && raw.has(rest)) {
            edges.push({
              from,
              to: raw.get(rest),
              path: p,
              label: svg.querySelector(
                '.edgeLabel [data-id="' + p.getAttribute('data-id') + '"]',
              ),
            });

            break;
          }
        }
      });

    // Back edges were written reversed for layout; give them their real direction again.
    const given = b.__edges || [];
    edges.forEach(x => {
      if (
        !given.some(e => e.from === x.from && e.to === x.to) &&
        given.some(e => e.from === x.to && e.to === x.from)
      ) {
        [x.from, x.to] = [x.to, x.from];
        x.reversed = true;
      }
    });

    (b.__edges || []).forEach(e => {
      if (!e.issue) return;
      edges
        .filter(x => x.from === e.from && x.to === e.to)
        .forEach(x => x.path.classList.add('issue'));
    });

    // Zones are outlined, not filled.
    svg.querySelectorAll('g.cluster').forEach(g => {
      const rect = g.querySelector('rect');

      if (rect) {
        rect.setAttribute('rx', 10);
        rect.setAttribute('ry', 10);
        // Zone names sit top-left, like a section label, instead of centred.
        const label = g.querySelector('.cluster-label');

        if (label) {
          const m = /translate\(\s*([-\d.]+)[ ,]+([-\d.]+)/.exec(
            label.getAttribute('transform') || '',
          );

          if (m)
            label.setAttribute(
              'transform',
              'translate(' + (+rect.getAttribute('x') + 12) + ', ' + m[2] + ')',
            );
        }
      }
    });

    b.__graph = {nodes, edges, layer: svg};
    const detail =
      b.parentElement && b.parentElement.querySelector(':scope > .detail');

    svg.addEventListener('click', e => {
      const g = e.target.closest('g.node');

      if (!g || g.classList.contains('hot')) {
        light(b.__graph, [], [], true);
        if (detail) detail.innerHTML = detail.__hint || '';

        return;
      }

      const near = edges.filter(x => x.from === g.__id || x.to === g.__id);
      light(
        b.__graph,
        [g.__id, ...near.flatMap(x => [x.from, x.to])],
        near.map(x => [x.from, x.to]),
        false,
        g.__id,
      );

      const m = meta[g.__id];
      if (detail && m)
        detail.innerHTML =
          '<b>' +
          esc(m.label || m.id) +
          '</b>' +
          (m.note ? ' - ' + esc(m.note) : '') +
          (m.path ? '<span class="path">' + esc(m.path) + '</span>' : '');
    });
  }

  // ------------------------------------------------------------------------------------------- diagrams (ELK)
  let elkLoad;

  function loadElk() {
    return (elkLoad =
      elkLoad ||
      new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = '__KIT__/elk.js';
        s.onload = () => resolve(new window.ELK());
        s.onerror = () => reject(new Error("The layout library didn't load."));
        document.head.appendChild(s);
      }));
  }

  const meter = document.createElement('canvas').getContext('2d');

  const widthOf = (text, font) => {
    meter.font = font;

    return meter.measureText(text).width;
  };

  /** Text broken into at most three lines no wider than max. */
  function wrap(text, font, max) {
    const lines = [];
    let line = '';
    text.split(/\s+/).forEach(w => {
      const next = line ? line + ' ' + w : w;
      if (line && widthOf(next, font) > max) {
        lines.push(line);
        line = w;
      } else line = next;
    });

    if (line) lines.push(line);

    if (lines.length > 3) {
      lines.length = 3;
      lines[2] += '\u2026';
    }

    return lines;
  }

  /** A path through the points with its corners rounded. Bends a pixel or two apart are layout rounding, not turns. */
  function route(given) {
    const pts = [given[0]];

    for (let i = 1; i < given.length; i++) {
      const a = pts[pts.length - 1],
        b = {x: given[i].x, y: given[i].y};

      if (Math.abs(b.x - a.x) < 4) b.x = a.x;
      if (Math.abs(b.y - a.y) < 4) b.y = a.y;
      if (b.x === a.x && b.y === a.y) continue;
      // A point on the way along a straight run isn't a corner.
      const before = pts[pts.length - 2];
      if (
        before &&
        ((before.x === a.x && a.x === b.x) || (before.y === a.y && a.y === b.y))
      )
        pts.pop();
      pts.push(b);
    }

    if (pts.length < 2) pts.push(given[given.length - 1]);
    let d = 'M' + pts[0].x + ',' + pts[0].y;

    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1],
        b = pts[i],
        c = pts[i + 1];

      const r = Math.min(
        8,
        Math.hypot(b.x - a.x, b.y - a.y) / 2,
        Math.hypot(c.x - b.x, c.y - b.y) / 2,
      );

      const toward = q => {
        const len = Math.hypot(q.x - b.x, q.y - b.y) || 1;

        return (
          b.x + ((q.x - b.x) * r) / len + ',' + (b.y + ((q.y - b.y) * r) / len)
        );
      };

      d += ' L' + toward(a) + ' Q' + b.x + ',' + b.y + ' ' + toward(c);
    }

    const z = pts[pts.length - 1];

    return d + ' L' + z.x + ',' + z.y;
  }

  /** A box's outline for its kind, at x, y with size w, h. */
  function outline(kind, x, y, w, h) {
    const pts = list =>
      '<polygon class="shape" points="' +
      list.map(p => p.join(',')).join(' ') +
      '"/>';

    if (kind === 'decision')
      return pts([
        [x + 12, y],
        [x + w - 12, y],
        [x + w, y + h / 2],
        [x + w - 12, y + h],
        [x + 12, y + h],
        [x, y + h / 2],
      ]);
    if (kind === 'io')
      return pts([
        [x + 10, y],
        [x + w, y],
        [x + w - 10, y + h],
        [x, y + h],
      ]);

    if (kind === 'store') {
      const rx = w / 2,
        top = 'M' + x + ',' + (y + 5) + ' a' + rx + ',5 0 0 1 ' + w + ',0';

      return (
        '<path class="shape" d="' +
        top +
        ' v' +
        (h - 10) +
        ' a' +
        rx +
        ',5 0 0 1 ' +
        -w +
        ',0 z' +
        '"/><path class="shape" style="fill:none" d="M' +
        x +
        ',' +
        (y + 5) +
        ' a' +
        rx +
        ',5 0 0 0 ' +
        w +
        ',0"/>'
      );
    }

    return (
      '<rect class="shape" x="' +
      x +
      '" y="' +
      y +
      '" width="' +
      w +
      '" height="' +
      h +
      '" rx="' +
      (kind === 'start' || kind === 'end' ? h / 2 : 8) +
      '"/>'
    );
  }

  const drawing = [];
  let diagrams = 0;

  async function drawDiagram(host, stage, detail, o) {
    await domReady;
    const elk = await loadElk();

    try {
      await document.fonts.load('13px "Inter Variable"');
      await document.fonts.ready;
    } catch {}

    const family = getComputedStyle(document.body).fontFamily;
    const nameFont = '510 13px ' + family,
      noteFont = '400 12px ' + family,
      labelFont = '400 11.5px ' + family;

    const nodes = (o.nodes || []).slice(),
      edges = o.edges || [],
      groups = o.groups || [];

    const meta = new Map(nodes.map(n => [n.id, n]));

    // A box named only by an arrow or a group still gets drawn.
    const need = id => {
      if (!meta.has(id)) {
        const n = {id};
        meta.set(id, n);
        nodes.push(n);
      }
    };

    edges.forEach(e => {
      need(e.from);
      need(e.to);
    });

    groups.forEach(g => (g.nodes || []).forEach(need));

    const size = new Map();
    nodes.forEach(n => {
      const name = String(n.label || n.id),
        lines = n.note ? wrap(String(n.note), noteFont, 170) : [];

      const pad = n.kind === 'decision' || n.kind === 'io' ? 22 : 14,
        top = n.kind === 'store' ? 6 : 0;

      const w = Math.max(
        widthOf(name, nameFont),
        ...lines.map(l => widthOf(l, noteFont)),
      );

      size.set(n.id, {
        name,
        lines,
        pad,
        top,
        w: Math.max(88, Math.ceil(w) + pad * 2),
        h: 38 + lines.length * 16 + top,
      });
    });

    const spacing = {
      'elk.spacing.nodeNode': '20',
      'elk.layered.spacing.nodeNodeBetweenLayers': '36',
      'elk.spacing.edgeNode': '18',
      'elk.spacing.edgeEdge': '12',
      'elk.layered.spacing.edgeNodeBetweenLayers': '16',
      'elk.spacing.edgeLabel': '4',
    };

    const box = id => ({
      id: 'n:' + id,
      width: size.get(id).w,
      height: size.get(id).h,
    });

    const arrange = down => {
      const placed = new Set();
      const children = groups.map((g, i) => ({
        id: 'g:' + i,
        layoutOptions: Object.assign(
          {'elk.padding': '[top=36,left=16,bottom=16,right=16]'},
          spacing,
        ),
        children: (g.nodes || [])
          .filter(id => !placed.has(id) && placed.add(id))
          .map(box),
      }));

      nodes.forEach(n => {
        if (!placed.has(n.id)) children.push(box(n.id));
      });

      return elk.layout({
        id: 'root',
        layoutOptions: Object.assign(
          {
            'elk.algorithm': 'layered',
            'elk.direction': down ? 'DOWN' : 'RIGHT',
            'elk.edgeRouting': 'ORTHOGONAL',
            'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
            'elk.padding': '[top=2,left=2,bottom=2,right=2]',
            'elk.layered.nodePlacement.strategy': 'NETWORK_SIMPLEX',
            'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
          },
          spacing,
        ),
        children,
        edges: edges.map((e, i) => ({
          id: 'e:' + i,
          sources: ['n:' + e.from],
          targets: ['n:' + e.to],
          labels: e.label
            ? [
                {
                  text: String(e.label),
                  width: Math.ceil(widthOf(String(e.label), labelFont)) + 8,
                  height: 16,
                },
              ]
            : [],
        })),
      });
    };

    // Left to right reads best, but only while it fits: with no direction asked for, a picture too wide for its
    // place is laid out top to bottom instead when that needs less shrinking.
    let laid = await arrange(o.direction === 'tb');
    const room = stage.clientWidth || innerWidth;

    if (!o.direction && laid.width > room) {
      const tall = await arrange(true);
      if (tall.width < laid.width) laid = tall;
    }

    // ELK places children relative to their parent, and an arrow relative to the box that contains both its ends.
    const at = new Map([['root', {x: 0, y: 0}]]),
      drawn = [];

    (function walk(parent, ox, oy) {
      (parent.edges || []).forEach(e => drawn.push({e, inside: parent.id}));
      (parent.children || []).forEach(c => {
        at.set(c.id, {x: ox + c.x, y: oy + c.y, w: c.width, h: c.height});
        walk(c, ox + c.x, oy + c.y);
      });
    })(laid, 0, 0);

    const mark = 'dg-arrow-' + ++diagrams;
    let s =
      '<defs><marker id="' +
      mark +
      '" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1.5,1.5 L8.5,5 L1.5,8.5" fill="none" stroke="context-stroke" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>';

    groups.forEach((g, i) => {
      const b = at.get('g:' + i);
      if (!b) return;
      s +=
        '<g class="zone"><rect x="' +
        b.x +
        '" y="' +
        b.y +
        '" width="' +
        b.w +
        '" height="' +
        b.h +
        '" rx="12"/><text x="' +
        (b.x + 16) +
        '" y="' +
        (b.y + 23) +
        '">' +
        esc(g.label || g.id || '') +
        '</text></g>';
    });

    drawn.forEach(({e, inside}) => {
      const off = at.get(e.container || inside) || at.get('root'),
        given = edges[+e.id.slice(2)] || {};

      (e.sections || []).forEach(sec => {
        const pts = [sec.startPoint]
          .concat(sec.bendPoints || [], [sec.endPoint])
          .map(p => ({x: p.x + off.x, y: p.y + off.y}));

        s +=
          '<path class="link' +
          (given.dashed ? ' dashed' : '') +
          (given.issue ? ' issue' : '') +
          '" data-edge="' +
          esc(e.id) +
          '" d="' +
          route(pts) +
          '" marker-end="url(#' +
          mark +
          ')"/>';
      });

      (e.labels || []).forEach(l => {
        s +=
          '<text class="elabel" data-edge="' +
          esc(e.id) +
          '" x="' +
          (l.x + off.x + 4) +
          '" y="' +
          (l.y + off.y + 12) +
          '">' +
          esc(l.text) +
          '</text>';
      });
    });

    nodes.forEach((n, i) => {
      const b = at.get('n:' + n.id),
        z = size.get(n.id);

      if (!b) return;
      let y = b.y + z.top + (b.h - z.top - 18 - z.lines.length * 16) / 2 + 13;
      s +=
        '<g class="node' +
        (n.kind ? ' ' + esc(n.kind) : '') +
        '" data-node="' +
        i +
        '" tabindex="0" role="button">' +
        outline(n.kind, b.x, b.y, b.w, b.h) +
        '<text class="name" x="' +
        (b.x + z.pad) +
        '" y="' +
        y +
        '">' +
        esc(z.name) +
        '</text>';

      z.lines.forEach(l => {
        y += 16;
        s +=
          '<text class="note" x="' +
          (b.x + z.pad) +
          '" y="' +
          (y + 1) +
          '">' +
          esc(l) +
          '</text>';
      });

      s += '</g>';
    });

    stage.innerHTML =
      '<svg xmlns="' +
      NS +
      '" viewBox="0 0 ' +
      Math.ceil(laid.width) +
      ' ' +
      Math.ceil(laid.height) +
      '" width="' +
      Math.ceil(laid.width) +
      '" height="' +
      Math.ceil(laid.height) +
      '">' +
      s +
      '</svg>';

    const svgEl = stage.firstChild,
      byId = new Map(),
      links = [];

    svgEl.querySelectorAll('g.node').forEach(g => {
      g.__id = nodes[+g.getAttribute('data-node')].id;
      byId.set(g.__id, g);
    });

    edges.forEach((e, i) => {
      const path = svgEl.querySelector('path[data-edge="e:' + i + '"]');
      if (path)
        links.push({
          from: e.from,
          to: e.to,
          path,
          label: svgEl.querySelector('text[data-edge="e:' + i + '"]'),
        });
    });

    const graph = (host.__graph = {nodes: byId, edges: links, layer: svgEl});

    // Pointing at a box shows what it connects to; clicking keeps that and says what the box is and where it lives.
    const around = id => {
      const near = links.filter(x => x.from === id || x.to === id);
      light(
        graph,
        [id].concat(near.flatMap(x => [x.from, x.to])),
        near.map(x => [x.from, x.to]),
        false,
        id,
      );
    };

    const rest = () => {
      if (host.__picked != null) around(host.__picked);
      else if (host.__step) host.__step();
      else light(graph, [], [], true);
    };

    const describe = () => {
      const n = host.__picked != null ? meta.get(host.__picked) : null;

      if (!n) {
        detail.innerHTML = '';

        return;
      }

      const name = String(n.label || n.id);
      detail.innerHTML =
        '<b>' +
        esc(name) +
        '</b>' +
        (n.note ? '<span>' + esc(n.note) + '</span>' : '') +
        (n.path
          ? '<span class="path" data-open="' +
            esc(n.path) +
            '" title="Open in the app">' +
            esc(n.path) +
            '</span>'
          : '') +
        '<button type="button" data-ask="' +
        esc(
          'About "' + name + '"' + (n.path ? ' (' + n.path + ')' : '') + ': ',
        ) +
        '">Ask about this</button>';
    };

    const pick = id => {
      host.__picked = id == null || host.__picked === id ? null : id;
      describe();
      rest();
    };

    host.__unpick = () => {
      host.__picked = null;
      describe();
    };

    svgEl.addEventListener('mouseover', e => {
      const g = e.target.closest('g.node');
      if (g && host.__picked == null) around(g.__id);
    });

    svgEl.addEventListener('mouseout', e => {
      const g = e.target.closest('g.node');
      if (g && !g.contains(e.relatedTarget)) rest();
    });

    svgEl.addEventListener('click', e => {
      const g = e.target.closest('g.node');
      pick(g ? g.__id : null);
    });

    svgEl.addEventListener('keydown', e => {
      const g = e.target.closest('g.node');

      if (g && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        pick(g.__id);
      }
    });
  }

  /**
   * diagram(target, { direction: "lr" | "tb", groups: [{ id, label, nodes: [ids] }], nodes: [{ id, label, note, path, kind }],
   * edges: [{ from, to, label, dashed, issue }], steps: [{ text, nodes, edges }] }), laid out by ELK with right-angle arrows.
   */
  function diagram(target, o) {
    const host = el(target);
    host.classList.add('dg');
    host.innerHTML = '<div></div><div class="detail"></div>';
    host.__graph = null;
    host.__picked = null;
    drawing.push(
      drawDiagram(host, host.children[0], host.children[1], o || {}).catch(e =>
        report("The diagram didn't draw: " + ((e && e.message) || e)),
      ),
    );

    if (o && o.steps && o.steps.length) steps(host, o.steps);

    return host;
  }

  /** compare(target, { before: { title, diagram | html }, after: { title, diagram | html } }): two sides, one picture each. */
  function compare(target, o) {
    const host = el(target);
    host.classList.add('compare');
    host.innerHTML = '';
    [
      [o.before || {}, 'Before'],
      [o.after || {}, 'After'],
    ].forEach(([s, title]) => {
      const side = document.createElement('div');
      side.innerHTML = '<h2>' + esc(s.title || title) + '</h2>';
      const body = document.createElement('div');
      side.appendChild(body);
      host.appendChild(side);
      if (s.diagram) diagram(body, s.diagram);
      else body.innerHTML = s.html || '';
    });

    return host;
  }

  /** Old name: flowcharts are diagrams now, laid out by Mermaid. */
  function flowchart(target, o) {
    return diagram(target, {
      direction: o.direction === 'lr' ? 'lr' : 'tb',
      nodes: o.nodes,
      edges: o.edges,
      groups: o.groups,
      steps: o.steps,
    });
  }

  // ------------------------------------------------------------------------------------------------------- steps
  /** The boxes and arrows inside target: a Mermaid diagram's, else hand-made .node boxes and canvas.connect() arrows. */
  function graphOf(host) {
    const dg =
      host.classList && host.classList.contains('dg')
        ? host
        : host.querySelector && host.querySelector('.dg');

    if (dg) return dg.__graph;
    const pre =
      host.matches && host.matches('pre.mermaid')
        ? host
        : host.querySelector('pre.mermaid');

    if (pre && pre.__graph) return pre.__graph;
    const nodes = new Map();
    (host === document.body ? document : host)
      .querySelectorAll('.node[id]')
      .forEach(n => nodes.set(n.id, n));

    const idOf = s => (typeof s === 'string' ? s.replace(/^#/, '') : s && s.id);

    return {
      nodes,
      edges: wires.map(w => ({
        from: idOf(w.from),
        to: idOf(w.to),
        path: w.path,
        label: w.text,
      })),
      layer: layer(),
    };
  }

  let moving = [];

  /** Lights up the given boxes and arrows, dims the rest, and sends a dot along each arrow; nothing given clears it. */
  function light(g, nodeIds, edgePairs, clear, hot) {
    moving.forEach(m => {
      cancelAnimationFrame(m.raf);
      m.dot.remove();
    });

    moving = [];
    const on = new Set(nodeIds);
    const pairs = edgePairs.map(e =>
      typeof e === 'string' ? e.split(/\s*-?>\s*/) : e,
    );

    pairs.forEach(([a, b]) => {
      on.add(a);
      on.add(b);
    });

    const any = !clear && on.size > 0;
    g.nodes.forEach((n, id) => {
      n.classList.toggle('dim', any && !on.has(id));
      n.classList.toggle('on', any && on.has(id) && id !== hot);
      n.classList.toggle('hot', any && id === hot);
    });

    g.edges.forEach(e => {
      const lit = any && pairs.some(([a, b]) => e.from === a && e.to === b);
      e.path.classList.toggle('hot', lit);
      e.path.classList.toggle('dim', any && !lit);
      if (e.label && e.label.classList)
        e.label.classList.toggle('dim', any && !lit);

      if (lit && !hot) {
        const dot = document.createElementNS(NS, 'circle');
        dot.setAttribute('r', 4);
        dot.classList.add('dot');
        e.path.parentNode.appendChild(dot);
        const len = e.path.getTotalLength(),
          m = {dot, raf: 0},
          t0 = performance.now();

        const tick = t => {
          const k = ((t - t0) % 1600) / 1200;
          const p = e.path.getPointAtLength(
            (e.reversed ? 1 - Math.min(1, k) : Math.min(1, k)) * len,
          );

          dot.setAttribute('cx', p.x);
          dot.setAttribute('cy', p.y);
          dot.style.opacity = k > 1 ? 0 : 1;
          m.raf = requestAnimationFrame(tick);
        };

        m.raf = requestAnimationFrame(tick);
        moving.push(m);
      }
    });
  }

  /**
   * steps(target, [{ text, nodes: [ids], edges: [[from, to]] }]): numbered stops under a diagram; each lights up its boxes,
   * dims the rest and sends a dot along its arrows, with text as the caption. The whole picture shows until one is
   * pressed, and pressing the lit stop again goes back to it.
   */
  function steps(target, list) {
    const host = el(target);
    const ui = document.createElement('div');
    ui.className = 'walk';
    ui.innerHTML =
      '<div class="ctl"><button type="button" aria-label="Previous">\u25C0</button><div class="stops"></div><button type="button" aria-label="Next">\u25B6</button></div><div class="cap"></div>';

    host.appendChild(ui);
    const stops = list.map((_, i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = i + 1;
      b.onclick = () => go(i === at ? -1 : i);
      ui.querySelector('.stops').appendChild(b);

      return b;
    });

    let at = -1;

    const show = () => {
      const g = graphOf(host);
      if (!g) return;
      if (at < 0) light(g, [], [], true);
      else light(g, list[at].nodes || [], list[at].edges || []);
    };

    const go = j => {
      at = Math.max(-1, Math.min(list.length - 1, j));
      stops.forEach((b, k) => b.classList.toggle('on', k === at));
      ui.querySelector('.cap').innerHTML = at < 0 ? '' : list[at].text || '';
      if (host.__unpick) host.__unpick();
      show();
    };

    // What a diagram goes back to after the pointer leaves a box.
    host.__step = show;
    ui.querySelector('.ctl > button:first-child').onclick = () => go(at - 1);
    ui.querySelector('.ctl > button:last-child').onclick = () => go(at + 1);
  }

  // ------------------------------------------------------------------------------------------- sequence diagrams
  /** sequence(target, { actors: ["UI", "Main", ...], messages: [{ from, to, label, reply, issue }] }); from === to is a self-call. */
  function sequence(target, o) {
    const host = el(target);
    host.classList.add('seq');
    responsive(host, W => {
      const actors = o.actors || [],
        msgs = o.messages || [],
        col = W / actors.length,
        top = 40,
        rowH = 36;

      const H = top + 20 + msgs.length * rowH + 10;
      const x = a => col * actors.indexOf(a) + col / 2;
      let g =
        '<defs><marker id="seq-ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0L10,5L0,10z" fill="var(--color-ink)"/></marker></defs>';

      actors.forEach(a => {
        const w = Math.min(col - 16, 22 + a.length * 7.5);
        g +=
          '<line class="life" x1="' +
          x(a) +
          '" x2="' +
          x(a) +
          '" y1="' +
          top +
          '" y2="' +
          H +
          '"/><g class="actor"><rect x="' +
          (x(a) - w / 2) +
          '" y="4" width="' +
          w +
          '" height="' +
          (top - 8) +
          '" rx="8"/><text x="' +
          x(a) +
          '" y="' +
          (top / 2 + 4) +
          '" text-anchor="middle">' +
          esc(a) +
          '</text></g>';
      });

      msgs.forEach((m, i) => {
        const y = top + 26 + i * rowH,
          x1 = x(m.from),
          x2 = x(m.to);

        const cls =
          'msg' + (m.reply ? ' reply' : '') + (m.issue ? ' issue' : '');

        const label =
          '<tspan class="num">' + (i + 1) + '. </tspan>' + esc(m.label);

        g +=
          x1 === x2
            ? '<g class="' +
              cls +
              '"><path d="M' +
              x1 +
              ',' +
              (y - 6) +
              ' h28 v14 h-26' +
              '" marker-end="url(#seq-ah)"/><text x="' +
              (x1 + 34) +
              '" y="' +
              (y + 4) +
              '">' +
              label +
              '</text></g>'
            : '<g class="' +
              cls +
              '"><line x1="' +
              x1 +
              '" x2="' +
              (x2 + (x2 > x1 ? -2 : 2)) +
              '" y1="' +
              y +
              '" y2="' +
              y +
              '" marker-end="url(#seq-ah)"/><text x="' +
              (x1 + x2) / 2 +
              '" y="' +
              (y - 6) +
              '" text-anchor="middle">' +
              label +
              '</text></g>';
      });

      host.innerHTML = svgOf(W, H, g);
    });
  }

  addEventListener('resize', draw);
  addEventListener('load', () => {
    later.forEach(f => f());
    draw();
  });

  addEventListener('DOMContentLoaded', () => {
    players();
    new ResizeObserver(draw).observe(document.body);
  });

  const rendered = domReady
    .then(() => Promise.all([renderMermaid()].concat(drawing)))
    .catch(report);

  Promise.all([rendered, loaded])
    .then(
      () =>
        new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))),
    )
    .then(() => markReady());

  window.canvas = {
    connect,
    chart,
    diagram,
    compare,
    steps,
    flowchart,
    sequence,
    open,
    ask,
    redraw: draw,
  };
})();
