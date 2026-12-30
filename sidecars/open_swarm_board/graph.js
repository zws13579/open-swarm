/* Open Swarm v1.4.0 — Pixel-Bee Avatar System + Honeycomb Hive & Curved Mentions Graphs */

(function () {
  const PALETTES = [
    // Sky Cyan
    { key: 'cyan', body: '#38bdf8', dark: '#0284c7', stripe: '#0c4a6e', wing: '#e0f2fe', tile: 'rgba(56, 189, 248, 0.14)', border: 'rgba(56, 189, 248, 0.34)', text: '#7dd3fc' },
    // Coral Rose
    { key: 'rose', body: '#fb7185', dark: '#e11d48', stripe: '#4c0519', wing: '#ffe4e6', tile: 'rgba(251, 113, 133, 0.14)', border: 'rgba(251, 113, 133, 0.34)', text: '#fda4af' },
    // Periwinkle Indigo
    { key: 'indigo', body: '#818cf8', dark: '#4f46e5', stripe: '#1e1b4b', wing: '#e0e7ff', tile: 'rgba(129, 140, 248, 0.15)', border: 'rgba(129, 140, 248, 0.34)', text: '#a5b4fc' },
    // Mint Emerald
    { key: 'emerald', body: '#34d399', dark: '#059669', stripe: '#064e3b', wing: '#d1fae5', tile: 'rgba(52, 211, 153, 0.14)', border: 'rgba(52, 211, 153, 0.34)', text: '#6ee7b7' },
    // Soft Violet
    { key: 'violet', body: '#c084fc', dark: '#9333ea', stripe: '#3b0764', wing: '#f3e8ff', tile: 'rgba(192, 132, 252, 0.14)', border: 'rgba(192, 132, 252, 0.34)', text: '#d8b4fe' },
    // Warm Peach
    { key: 'orange', body: '#fb923c', dark: '#ea580c', stripe: '#431407', wing: '#ffedd5', tile: 'rgba(251, 146, 60, 0.14)', border: 'rgba(251, 146, 60, 0.34)', text: '#fdba74' },
    // Seafoam Teal
    { key: 'teal', body: '#2dd4bf', dark: '#0d9488', stripe: '#134e4a', wing: '#ccfbf1', tile: 'rgba(45, 212, 191, 0.14)', border: 'rgba(45, 212, 191, 0.34)', text: '#5eead4' },
  ];

  const COORD_PALETTE = {
    key: 'gold',
    body: '#fbbf24',
    dark: '#d97706',
    stripe: '#451a03',
    wing: '#fef3c7',
    tile: 'rgba(251, 191, 36, 0.14)',
    border: 'rgba(251, 191, 36, 0.36)',
    text: '#fcd34d',
  };

  function hashName(name) {
    const s = String(name || 'worker');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  }

  // Spread palette indices smoothly for common role/name combinations
  function rolePalette(name, role) {
    if (role === 'coordinator' || name === 'coordinator') return COORD_PALETTE;
    const s = String(name || '').toLowerCase();
    if (s.includes('design') || /\bui\b/.test(s) || s.includes('style')) return PALETTES[1]; // coral rose
    if (s.includes('build') || s.includes('impl') || s.includes('front') || s.includes('code')) return PALETTES[0]; // sky cyan
    if (s.includes('verif') || /\bqa\b/.test(s) || s.includes('test')) return PALETTES[2]; // indigo
    if (s.includes('review') || s.includes('audit')) return PALETTES[4]; // violet
    if (s.includes('research') || s.includes('doc')) return PALETTES[3]; // emerald
    return PALETTES[hashName(name) % PALETTES.length];
  }

  function beeRects(pal, isCoord) {
    return [
      // Wings
      [6, 4, 4, 2, pal.wing, 0.92],
      [7, 3, 3, 1, pal.wing, 0.65],
      [9, 5, 3, 2, pal.wing, 0.82],
      // Crown or Antennae
      ...(isCoord
        ? [
            [5, 1, 1, 2, '#facc15'],
            [7, 0, 2, 3, '#fde047'],
            [10, 1, 1, 2, '#facc15'],
            [5, 2, 6, 2, '#f59e0b'],
            [7, 2, 2, 1, '#ef4444'],
          ]
        : [
            [4, 3, 1, 1, pal.dark],
            [5, 4, 1, 1, pal.stripe],
            [7, 3, 1, 1, pal.dark],
            [7, 4, 1, 1, pal.stripe],
          ]),
      // Body outline/shadow, highlight, stripes, stinger, eye
      [3, 6, 10, 5, pal.dark],
      [4, 5, 8, 7, pal.body],
      [3, 7, 10, 3, pal.body],
      [4, 6, 6, 1, pal.wing, 0.45],
      [4, 11, 8, 1, pal.dark],
      [7, 5, 2, 7, pal.stripe, 0.88],
      [10, 6, 1, 5, pal.stripe, 0.88],
      [13, 8, 1, 1, pal.stripe],
      [4, 8, 1, 1, '#0f172a'],
      [4, 7, 1, 1, '#ffffff', 0.85],
    ];
  }

  function beeInnerMarkup(pal, isCoord, faceRight = false) {
    const flip = faceRight ? 'transform="translate(16,0) scale(-1,1)"' : '';
    const rects = beeRects(pal, isCoord)
      .map(([x, y, w, h, fill, op]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${op !== undefined ? ` opacity="${op}"` : ''}/>`)
      .join('');
    return `<g ${flip} shape-rendering="crispEdges">${rects}</g>`;
  }

  function avatarSvg(name, opts = {}) {
    const role = opts.role || (name === 'coordinator' ? 'coordinator' : 'worker');
    const status = opts.status || 'waiting';
    const paused = Boolean(opts.paused);
    const size = Number(opts.size) || 28;
    const isCoord = role === 'coordinator' || name === 'coordinator';
    const pal = rolePalette(name, role);
    const isKilled = status === 'killed';
    const isWorking = !isKilled && !paused && status === 'working';
    const isWaiting = !isKilled && !paused && !isWorking && status !== 'stopped';
    const showBadge = opts.badge !== false;

    const filterStyle = isKilled ? 'opacity:0.42;filter:grayscale(0.85);' : '';
    let badgeHtml = '';
    if (showBadge) {
      if (isWorking) {
        badgeHtml = '<span class="bee-badge working" aria-hidden="true"></span>';
      } else if (paused) {
        badgeHtml = '<span class="bee-badge paused" aria-hidden="true">❚❚</span>';
      } else if (status === 'stopped') {
        badgeHtml = '<span class="bee-badge stopped" aria-hidden="true"></span>';
      } else if (isWaiting && !isCoord) {
        badgeHtml = '<span class="bee-badge idle" aria-hidden="true">z</span>';
      }
    }

    return (
      '<span class="bee-avatar" style="width:' + size + 'px;height:' + size + 'px;background:' + pal.tile + ';border-color:' + pal.border + ';' + filterStyle + '">' +
      '<svg viewBox="0 0 16 16" width="' + Math.round(size * 0.78) + '" height="' + Math.round(size * 0.78) + '" aria-hidden="true">' +
      beeInnerMarkup(pal, isCoord, Boolean(opts.faceRight)) +
      '</svg>' +
      badgeHtml +
      '</span>'
    );
  }

  function beeSvgNode(tagHelper, name, role, cx, cy, size) {
    const isCoord = role === 'coordinator' || name === 'coordinator';
    const pal = rolePalette(name, role);
    const scale = size / 16;
    const g = tagHelper('g', { transform: `translate(${cx - size / 2}, ${cy - size / 2}) scale(${scale})`, 'shape-rendering': 'crispEdges' });
    for (const [x, y, w, h, fill, opacity] of beeRects(pal, isCoord)) {
      const attrs = { x, y, width: w, height: h, fill };
      if (opacity !== undefined) attrs.opacity = opacity;
      g.appendChild(tagHelper('rect', attrs));
    }
    return g;
  }

  window.OpenSwarmAvatar = { colorFor: rolePalette, avatarSvg, beeSvgNode };

  // ============================================================================
  // Graph Renderer (Hive Honeycomb + Curved Mentions + Hover Focus + Pan/Zoom)
  // ============================================================================

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAX_MENTION_EDGES = 500;
  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 4.0;
  const viewStates = new WeakMap();

  function svgEl(tag, attrs = {}, text = null) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
    if (text !== null) el.textContent = text;
    return el;
  }

  function statusDotColor(status, paused) {
    if (paused) return 'var(--amber)';
    if (status === 'working') return 'var(--green)';
    if (status === 'stopped') return 'var(--amber)';
    if (status === 'killed') return 'var(--muted-fg)';
    return 'var(--green)';
  }

  function truncate(str, max) {
    const s = String(str || '');
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  function naturalCmp(a, b) {
    const sa = String(a || '').split(/(\d+)/);
    const sb = String(b || '').split(/(\d+)/);
    const len = Math.max(sa.length, sb.length);
    for (let i = 0; i < len; i++) {
      const pa = sa[i] || '';
      const pb = sb[i] || '';
      if (pa === pb) continue;
      const na = /^\d+$/.test(pa) ? Number(pa) : NaN;
      const nb = /^\d+$/.test(pb) ? Number(pb) : NaN;
      if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
      return pa.localeCompare(pb);
    }
    return 0;
  }

  function getOrCreateViewState(svg) {
    let st = viewStates.get(svg);
    if (!st) {
      st = { x: 0, y: 0, k: 1, key: '', bound: false, viewport: null, onZoomChange: null };
      viewStates.set(svg, st);
    }
    return st;
  }

  function applyTransform(st) {
    if (st && st.viewport) {
      st.viewport.setAttribute('transform', `translate(${st.x.toFixed(1)}, ${st.y.toFixed(1)}) scale(${st.k.toFixed(3)})`);
    }
    if (st && typeof st.onZoomChange === 'function') {
      st.onZoomChange(st.k);
    }
  }

  function zoomAroundCenter(svg, nextK) {
    if (!svg) return;
    const st = getOrCreateViewState(svg);
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Number(nextK) || 1));
    const vb = svg.viewBox && svg.viewBox.baseVal;
    const vbW = vb && vb.width > 0 ? vb.width : 640;
    const vbH = vb && vb.height > 0 ? vb.height : 360;
    const mx = vbW / 2;
    const my = vbH / 2;
    const scaleChange = clamped / (st.k || 1);
    st.x = mx - (mx - st.x) * scaleChange;
    st.y = my - (my - st.y) * scaleChange;
    st.k = clamped;
    applyTransform(st);
  }

  function bindPanZoom(svg) {
    const st = getOrCreateViewState(svg);
    if (st.bound) return;
    st.bound = true;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let origX = 0;
    let origY = 0;
    let moved = false;

    svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('[data-member]')) return;
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      origX = st.x;
      origY = st.y;
      svg.classList.add('is-panning');
      try { svg.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });

    svg.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.hypot(dx, dy) > 2) moved = true;
      const vb = svg.viewBox && svg.viewBox.baseVal;
      const rect = svg.getBoundingClientRect();
      const ratioX = rect.width > 0 && vb && vb.width > 0 ? vb.width / rect.width : 1;
      const ratioY = rect.height > 0 && vb && vb.height > 0 ? vb.height / rect.height : 1;
      st.x = origX + dx * ratioX;
      st.y = origY + dy * ratioY;
      applyTransform(st);
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      svg.classList.remove('is-panning');
      if (moved) {
        svg.dataset.justPanned = '1';
        setTimeout(() => { delete svg.dataset.justPanned; }, 50);
      }
      try { svg.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    };
    svg.addEventListener('pointerup', endDrag);
    svg.addEventListener('pointercancel', endDrag);

    svg.addEventListener('wheel', (e) => {
      if (!st.viewport) return;
      e.preventDefault();
      const rect = svg.getBoundingClientRect();
      const vb = svg.viewBox && svg.viewBox.baseVal;
      const vbW = vb && vb.width > 0 ? vb.width : 640;
      const vbH = vb && vb.height > 0 ? vb.height : 360;
      const mx = rect.width > 0 ? ((e.clientX - rect.left) / rect.width) * vbW : vbW / 2;
      const my = rect.height > 0 ? ((e.clientY - rect.top) / rect.height) * vbH : vbH / 2;
      const factor = e.deltaY < 0 ? 1.14 : 1 / 1.14;
      const nextK = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, st.k * factor));
      const scaleChange = nextK / st.k;
      st.x = mx - (mx - st.x) * scaleChange;
      st.y = my - (my - st.y) * scaleChange;
      st.k = nextK;
      applyTransform(st);
    }, { passive: false });
  }

  function appendCanvasBackdrop(svg, W, H, idPrefix, extraDefs) {
    const defs = svgEl('defs');
    const pat = svgEl('pattern', {
      id: `${idPrefix}-dots`,
      width: 22,
      height: 22,
      patternUnits: 'userSpaceOnUse',
    });
    pat.appendChild(svgEl('circle', {
      cx: 1.5,
      cy: 1.5,
      r: 1,
      fill: 'var(--graph-dot)',
    }));
    defs.appendChild(pat);

    const glowBlue = svgEl('filter', {
      id: `${idPrefix}-glow-blue`,
      x: '-40%',
      y: '-40%',
      width: '180%',
      height: '180%',
    });
    glowBlue.appendChild(svgEl('feGaussianBlur', { stdDeviation: 5, result: 'blur' }));
    const mergeBlue = svgEl('feMerge');
    mergeBlue.appendChild(svgEl('feMergeNode', { in: 'blur' }));
    mergeBlue.appendChild(svgEl('feMergeNode', { in: 'SourceGraphic' }));
    glowBlue.appendChild(mergeBlue);
    defs.appendChild(glowBlue);

    const glowEdge = svgEl('filter', {
      id: `${idPrefix}-glow-edge`,
      x: '-25%',
      y: '-25%',
      width: '150%',
      height: '150%',
    });
    glowEdge.appendChild(svgEl('feGaussianBlur', { stdDeviation: 2.5, result: 'blur' }));
    const mergeEdge = svgEl('feMerge');
    mergeEdge.appendChild(svgEl('feMergeNode', { in: 'blur' }));
    mergeEdge.appendChild(svgEl('feMergeNode', { in: 'SourceGraphic' }));
    glowEdge.appendChild(mergeEdge);
    defs.appendChild(glowEdge);

    if (typeof extraDefs === 'function') extraDefs(defs);
    svg.appendChild(defs);

    svg.appendChild(svgEl('rect', {
      class: 'graph-backdrop-bg',
      x: 0,
      y: 0,
      width: W,
      height: H,
      fill: 'var(--graph-bg)',
    }));
    svg.appendChild(svgEl('rect', {
      class: 'graph-backdrop-dots',
      x: -2000,
      y: -2000,
      width: W + 4000,
      height: H + 4000,
      fill: `url(#${idPrefix}-dots)`,
    }));
  }

  function hexPoints(cx, cy, r) {
    const pts = [];
    for (let i = 0; i < 6; i++) {
      const a = (Math.PI / 3) * i; // flat-top hexagon
      pts.push(`${(cx + r * Math.cos(a)).toFixed(1)},${(cy + r * Math.sin(a)).toFixed(1)}`);
    }
    return pts.join(' ');
  }

  function axialSlots(count) {
    // Ring 0 is center (0,0); Ring 1 has 6 neighbors; Ring 2 has 12; Ring 3 has 18...
    const dirs = [
      [1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1],
    ];
    // Order Ring 1 nicely: top, bottom-right, bottom-left, top-right, bottom, top-left
    const preferredRing1 = [
      [0, -1], [1, 0], [-1, 1], [1, -1], [0, 1], [-1, 0],
    ];
    const coords = [];
    for (const c of preferredRing1) {
      if (coords.length >= count) break;
      coords.push(c);
    }
    let radius = 2;
    while (coords.length < count) {
      let q = -radius;
      let r = radius;
      for (let side = 0; side < 6 && coords.length < count; side++) {
        for (let step = 0; step < radius && coords.length < count; step++) {
          coords.push([q, r]);
          q += dirs[side][0];
          r += dirs[side][1];
        }
      }
      radius++;
    }
    return coords;
  }

  function axialToPixel(q, r, radius) {
    const x = radius * 1.5 * q;
    const y = radius * Math.sqrt(3) * (r + q / 2);
    return { x, y };
  }

  function boxesOverlap(a, b, padX = 10, padY = 10) {
    return (
      Math.abs(a.x - b.x) < (a.w + b.w) / 2 + padX &&
      Math.abs(a.y - b.y) < (a.h + b.h) / 2 + padY
    );
  }

  function hasRingCollision(placed, extraBoxes) {
    for (let i = 0; i < placed.length; i++) {
      for (let j = i + 1; j < placed.length; j++) {
        if (boxesOverlap(placed[i], placed[j], 10, 10)) return true;
      }
      if (extraBoxes) {
        for (let k = 0; k < extraBoxes.length; k++) {
          if (boxesOverlap(placed[i], extraBoxes[k], 14, 14)) return true;
        }
      }
    }
    return false;
  }

  function placeOnRing(batch, R, angleOffset, pillWidths, pillH, gapX) {
    const weights = batch.map((m) => (pillWidths.get(m.name) || 96) + gapX);
    const totalW = weights.reduce((acc, v) => acc + v, 0) || 1;
    let angle = -Math.PI / 2 + angleOffset;
    const placed = [];
    for (let i = 0; i < batch.length; i++) {
      const m = batch[i];
      const w = pillWidths.get(m.name) || 96;
      const span = (weights[i] / totalW) * Math.PI * 2;
      const mid = angle + span / 2;
      placed.push({
        m,
        x: R * Math.cos(mid),
        y: R * Math.sin(mid),
        w,
        h: pillH,
        angle: mid,
      });
      angle += span;
    }
    return placed;
  }

  function computeOrbitalLayout(coord, orderedWorkers, pillWidths, coordW, coordH, pillH) {
    const GAP_X = 16;
    const RADIAL_PAD = 24;
    const coordBox = coord ? [{ x: 0, y: 0, w: coordW, h: coordH }] : [];
    const rings = [];
    let remaining = orderedWorkers.slice();
    let prevR = 0;
    let prevMaxHalfW = coord ? coordW / 2 : 0;

    while (remaining.length > 0) {
      let baseR;
      if (rings.length === 0) {
        // Keep <= 12 workers cleanly on one balanced orbital ring
        baseR = orderedWorkers.length >= 9 && orderedWorkers.length <= 12
          ? Math.max(198, (coord ? coordW / 2 : 0) + 112 + RADIAL_PAD)
          : Math.max(152, (coord ? coordW / 2 : 0) + 86 + RADIAL_PAD);
      } else {
        const nextSample = remaining.slice(0, 14);
        const nextGuessHalfW = Math.max(...nextSample.map((m) => (pillWidths.get(m.name) || 96) / 2));
        baseR = Math.max(prevR + 126, prevR + prevMaxHalfW + nextGuessHalfW + RADIAL_PAD);
      }

      const prevPlaced = rings.length > 0 ? rings[rings.length - 1].placed : coordBox;
      let bestR = baseR;
      let bestPlaced = null;
      let bestCount = 0;
      let bestMaxHalfW = 0;

      for (let k = 1; k <= remaining.length; k++) {
        const cand = remaining.slice(0, k);
        const candMaxHalfW = Math.max(...cand.map((m) => (pillWidths.get(m.name) || 96) / 2));
        const effR = rings.length === 0
          ? Math.max(baseR, (coord ? coordW / 2 : 0) + candMaxHalfW + RADIAL_PAD + 36)
          : Math.max(baseR, prevR + prevMaxHalfW + candMaxHalfW + RADIAL_PAD);

        // Quick arc-chord circumference bound
        let arcSum = 0;
        for (const m of cand) {
          const w = pillWidths.get(m.name) || 96;
          arcSum += 2 * Math.asin(Math.min(0.98, (w + GAP_X) / (2 * effR)));
        }
        if (arcSum > Math.PI * 2 * 0.95 && k > 1) break;

        const angleOffset = (rings.length % 2) * (Math.PI / Math.max(6, k));
        const placed = placeOnRing(cand, effR, angleOffset, pillWidths, pillH, GAP_X);
        if (!hasRingCollision(placed, prevPlaced)) {
          bestR = effR;
          bestPlaced = placed;
          bestCount = k;
          bestMaxHalfW = candMaxHalfW;
        } else {
          break;
        }
      }

      if (!bestPlaced) {
        const solo = [remaining[0]];
        let effR = baseR;
        const soloHalfW = (pillWidths.get(solo[0].name) || 96) / 2;
        const angleOffset = (rings.length % 2) * (Math.PI / 6);
        let placed = placeOnRing(solo, effR, angleOffset, pillWidths, pillH, GAP_X);
        let guard = 0;
        while (hasRingCollision(placed, prevPlaced) && guard < 20) {
          effR += 36;
          placed = placeOnRing(solo, effR, angleOffset, pillWidths, pillH, GAP_X);
          guard++;
        }
        bestR = effR;
        bestPlaced = placed;
        bestCount = 1;
        bestMaxHalfW = soloHalfW;
      }

      rings.push({ radius: bestR, placed: bestPlaced });
      prevR = bestR;
      prevMaxHalfW = bestMaxHalfW;
      remaining = remaining.slice(bestCount);
    }

    const outerR = rings.length > 0 ? rings[rings.length - 1].radius : 120;
    const outerMargin = (rings.length > 0 ? prevMaxHalfW : 60) + 34;
    const W = Math.max(820, Math.ceil((outerR + outerMargin) * 2.04));
    const H = Math.max(500, Math.ceil((outerR + outerMargin) * 1.98));
    return { rings, outerR, W, H, cx: W / 2, cy: H / 2 };
  }

  function clipToPill(fromPt, toPt, w, h, pad = 2) {
    const dx = toPt.x - fromPt.x;
    const dy = toPt.y - fromPt.y;
    const dist = Math.hypot(dx, dy) || 1;
    const ux = dx / dist;
    const uy = dy / dist;
    const tx = (w / 2 + pad) / Math.max(1e-4, Math.abs(ux));
    const ty = (h / 2 + pad) / Math.max(1e-4, Math.abs(uy));
    const t = Math.min(dist * 0.42, Math.min(tx, ty));
    return { x: fromPt.x + ux * t, y: fromPt.y + uy * t, dist, ux, uy };
  }

  function attachHoverFocus(svg, nodeEl, memberName, incidentEdges, nodeElByName) {
    nodeEl.addEventListener('pointerenter', () => {
      svg.classList.add('has-hover-focus');
      nodeEl.classList.add('is-hover-hi');
      const inc = incidentEdges.get(memberName) || [];
      for (const e of inc) {
        e.el.classList.add('is-hover-hi');
        e.el.setAttribute('marker-end', 'url(#osw-arrow-hi)');
        if (e.labelEl) e.labelEl.classList.add('is-hover-hi');
        const other = e.from === memberName ? e.to : e.from;
        const nEl = nodeElByName.get(other);
        if (nEl) nEl.classList.add('is-hover-neighbor');
      }
    });
    nodeEl.addEventListener('pointerleave', () => {
      svg.classList.remove('has-hover-focus');
      nodeEl.classList.remove('is-hover-hi');
      const inc = incidentEdges.get(memberName) || [];
      for (const e of inc) {
        e.el.classList.remove('is-hover-hi');
        e.el.setAttribute('marker-end', `url(#${e.origMarker})`);
        if (e.labelEl) e.labelEl.classList.remove('is-hover-hi');
        const other = e.from === memberName ? e.to : e.from;
        const nEl = nodeElByName.get(other);
        if (nEl) nEl.classList.remove('is-hover-neighbor');
      }
    });
  }

  function collectActiveSlice(messages, replayIndex) {
    const slice = replayIndex >= 0 ? messages.slice(0, replayIndex + 1) : messages;
    const activeNames = new Set();
    let latestMsg = null;
    for (let i = slice.length - 1; i >= 0; i--) {
      const m = slice[i];
      if (!m || m.control) continue;
      if (!latestMsg) latestMsg = m;
      if (m.agent) activeNames.add(m.agent);
      if (Array.isArray(m.mentions)) m.mentions.forEach((n) => activeNames.add(n));
    }
    return { slice, activeNames, latestMsg };
  }

  function renderMentionsGraph(svg, opts) {
    const {
      members = [],
      channels = [],
      messages = [],
      hideInactive = false,
      expandAll = false,
      replayIndex = -1,
      onSelectMember = null,
      labels = {},
    } = opts;

    svg.innerHTML = '';
    svg.classList.remove('has-hover-focus');
    bindPanZoom(svg);
    const st = getOrCreateViewState(svg);

    const { slice, activeNames } = collectActiveSlice(messages, replayIndex);

    const nodes = members.filter((m) => {
      if (!hideInactive) return true;
      return !m.killed && (m.status === 'working' || activeNames.has(m.name) || m.role === 'coordinator');
    });

    if (nodes.length === 0) {
      svg.setAttribute('viewBox', '0 0 640 360');
      appendCanvasBackdrop(svg, 640, 360, 'osw-m');
      svg.appendChild(
        svgEl('text', { x: 320, y: 180, fill: 'var(--muted-fg)', 'text-anchor': 'middle', 'font-size': 13 }, labels.noMembers || 'No members'),
      );
      return;
    }

    const nodeNames = new Set(nodes.map((n) => n.name));

    // Channel subscribers map
    const chSubscribers = new Map();
    for (const ch of channels || []) {
      if (ch && ch.name) chSubscribers.set(ch.name, []);
    }
    for (const m of nodes) {
      for (const ch of Array.isArray(m.channels) ? m.channels : []) {
        if (ch === '*') continue;
        if (!chSubscribers.has(ch)) chSubscribers.set(ch, []);
        chSubscribers.get(ch).push(m.name);
      }
    }

    // Aggregate directed edges first so smart ring ordering can put peer-linked nodes on the inner ring
    const edgeCounts = new Map();
    const allCounts = new Map();
    let totalAllPosts = 0;
    for (const msg of slice) {
      if (!msg || msg.control) continue;
      if (Array.isArray(msg.mentions)) {
        for (const to of msg.mentions) {
          if (!nodeNames.has(msg.agent) || !nodeNames.has(to) || msg.agent === to) continue;
          const k = `${msg.agent}\0${to}\0direct`;
          edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
        }
      }
      if (Array.isArray(msg.channel_mentions)) {
        for (const chName of msg.channel_mentions) {
          for (const sub of chSubscribers.get(chName) || []) {
            if (!nodeNames.has(msg.agent) || !nodeNames.has(sub) || msg.agent === sub) continue;
            const k = `${msg.agent}\0${sub}\0ch`;
            edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
          }
        }
      }
      if (msg.all) {
        totalAllPosts++;
        allCounts.set(msg.agent, (allCounts.get(msg.agent) || 0) + 1);
        if (expandAll) {
          for (const m of nodes) {
            if (m.name === msg.agent || !nodeNames.has(msg.agent)) continue;
            const k = `${msg.agent}\0${m.name}\0all`;
            edgeCounts.set(k, (edgeCounts.get(k) || 0) + 1);
          }
        }
      }
    }

    const coord = nodes.find((n) => n.role === 'coordinator' || n.name === 'coordinator') || null;
    const coordName = coord ? coord.name : '';
    const workers = nodes.filter((n) => n !== coord);

    // Compute peer & total degree for smart orbital ordering
    const peerDeg = new Map();
    const totalDeg = new Map();
    for (const [k, count] of edgeCounts.entries()) {
      const [from, to] = k.split('\0');
      totalDeg.set(from, (totalDeg.get(from) || 0) + count);
      totalDeg.set(to, (totalDeg.get(to) || 0) + count);
      if (from !== coordName && to !== coordName) {
        peerDeg.set(from, (peerDeg.get(from) || 0) + count);
        peerDeg.set(to, (peerDeg.get(to) || 0) + count);
      }
    }

    const peerLinked = [];
    const highActivity = [];
    const rest = [];
    for (const m of workers) {
      if ((peerDeg.get(m.name) || 0) > 0) peerLinked.push(m);
      else if ((totalDeg.get(m.name) || 0) >= 4) highActivity.push(m);
      else rest.push(m);
    }
    peerLinked.sort((a, b) => naturalCmp(a.name, b.name));
    highActivity.sort((a, b) => naturalCmp(a.name, b.name));
    rest.sort((a, b) => naturalCmp(a.name, b.name));
    const orderedWorkers = [...peerLinked, ...highActivity, ...rest];

    // Precompute exact capsule widths
    const coordH = 34;
    const pillH = 28;
    const pillWidths = new Map();
    for (const m of nodes) {
      if (m === coord) {
        const label = truncate(m.name, 16);
        pillWidths.set(m.name, Math.max(122, Math.ceil(label.length * 7.4 + 44)));
      } else {
        const label = truncate(m.name, 16);
        pillWidths.set(m.name, Math.max(84, Math.min(168, Math.ceil(label.length * 6.9 + 34))));
      }
    }
    const coordW = coord ? (pillWidths.get(coord.name) || 122) : 0;

    // Guaranteed non-overlapping concentric orbital layout
    const layout = computeOrbitalLayout(coord, orderedWorkers, pillWidths, coordW, coordH, pillH);
    const { rings, outerR, W, H, cx, cy } = layout;
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

    const pos = new Map();
    if (coord) pos.set(coord.name, { x: cx, y: cy, w: coordW, h: coordH });
    for (const ring of rings) {
      for (const item of ring.placed) {
        pos.set(item.m.name, { x: cx + item.x, y: cy + item.y, w: item.w, h: item.h });
      }
    }

    appendCanvasBackdrop(svg, W, H, 'osw-m', (defs) => {
      const makeMarker = (id, color) => {
        const mk = svgEl('marker', {
          id,
          viewBox: '0 0 10 10',
          refX: 8.5,
          refY: 5,
          markerWidth: 5.5,
          markerHeight: 5.5,
          orient: 'auto-start-reverse',
        });
        mk.appendChild(svgEl('path', { d: 'M 0 1.4 L 8.6 5 L 0 8.6 z', fill: color }));
        return mk;
      };
      defs.appendChild(makeMarker('osw-arrow-muted', 'var(--graph-edge-rest)'));
      defs.appendChild(makeMarker('osw-arrow-accent', 'var(--graph-accent-hi)'));
      defs.appendChild(makeMarker('osw-arrow-hi', 'var(--graph-accent-hi)'));
    });

    const viewport = svgEl('g', { class: 'graph-viewport' });
    st.viewport = viewport;
    applyTransform(st);
    svg.appendChild(viewport);

    // Subtle concentric orbital track rings & radial glow disc
    const orbitLayer = svgEl('g', { class: 'graph-orbits' });
    if (rings.length > 0) {
      orbitLayer.appendChild(svgEl('circle', {
        class: 'orbit-disc',
        cx: cx.toFixed(1),
        cy: cy.toFixed(1),
        r: (outerR + 54).toFixed(1),
        fill: 'var(--orbit-disc)',
        stroke: 'var(--orbit-ring)',
        'stroke-width': 1,
      }));
      for (const ring of rings) {
        orbitLayer.appendChild(svgEl('circle', {
          class: 'orbit-ring',
          cx: cx.toFixed(1),
          cy: cy.toFixed(1),
          r: ring.radius.toFixed(1),
          fill: 'none',
          stroke: 'var(--orbit-ring)',
          'stroke-width': 1,
        }));
      }
    }
    viewport.appendChild(orbitLayer);

    // Highlight active replay message edge
    const activeMsg = replayIndex >= 0 ? slice[slice.length - 1] : null;
    const isActiveEdge = (from, to) => {
      if (!activeMsg || activeMsg.control) return false;
      if (activeMsg.agent !== from) return false;
      if (Array.isArray(activeMsg.mentions) && activeMsg.mentions.includes(to)) return true;
      if (activeMsg.all && expandAll) return true;
      return false;
    };

    const allEntries = [...edgeCounts.entries()];
    const truncatedEdges = allEntries.length > MAX_MENTION_EDGES;
    const sortedEdges = truncatedEdges
      ? allEntries.sort((a, b) => b[1] - a[1]).slice(0, MAX_MENTION_EDGES)
      : allEntries;

    const edgeLayer = svgEl('g', { class: 'graph-edges' });
    const labelLayer = svgEl('g', { class: 'graph-edge-labels' });
    const nodeLayer = svgEl('g', { class: 'graph-nodes' });
    viewport.appendChild(edgeLayer);
    viewport.appendChild(labelLayer);
    viewport.appendChild(nodeLayer);

    const incidentEdges = new Map();
    const nodeElByName = new Map();
    const pushIncident = (name, entry) => {
      if (!incidentEdges.has(name)) incidentEdges.set(name, []);
      incidentEdges.get(name).push(entry);
    };

    const quietLabels = nodes.length > 12;
    const baseEdgeOpacity = sortedEdges.length > 60 ? 0.20 : 0.28;

    for (const [k, count] of sortedEdges) {
      const [from, to, kind] = k.split('\0');
      const p1 = pos.get(from);
      const p2 = pos.get(to);
      if (!p1 || !p2) continue;

      const sPt = clipToPill(p1, p2, p1.w, p1.h, 2);
      const ePt = clipToPill(p2, p1, p2.w, p2.h, 5);
      const x1 = sPt.x;
      const y1 = sPt.y;
      const x2 = ePt.x;
      const y2 = ePt.y;
      const dx = x2 - x1;
      const dy = y2 - y1;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;
      const nx = -uy;
      const ny = ux;

      const touchesCoord = from === coordName || to === coordName;
      const hasReverse =
        edgeCounts.has(`${to}\0${from}\0direct`) ||
        edgeCounts.has(`${to}\0${from}\0ch`) ||
        edgeCounts.has(`${to}\0${from}\0all`);
      const dirSign = hasReverse ? (from < to ? 1 : -1) : ((hashName(from + to) % 2 === 0) ? 1 : -1);

      let pathD;
      let lx;
      let ly;
      if (touchesCoord) {
        const perp = Math.min(52, dist * 0.16) * dirSign;
        const cp1x = x1 + dx * 0.34 + nx * perp;
        const cp1y = y1 + dy * 0.34 + ny * perp;
        const cp2x = x1 + dx * 0.66 + nx * perp * 0.45;
        const cp2y = y1 + dy * 0.66 + ny * perp * 0.45;
        pathD = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
        lx = 0.125 * x1 + 0.375 * cp1x + 0.375 * cp2x + 0.125 * x2;
        ly = 0.125 * y1 + 0.375 * cp1y + 0.375 * cp2y + 0.125 * y2;
      } else {
        const curveBase = Math.max(26, Math.min(72, dist * 0.24)) * dirSign;
        const mx = (x1 + x2) / 2 + nx * curveBase;
        const my = (y1 + y2) / 2 + ny * curveBase;
        pathD = `M ${x1.toFixed(1)} ${y1.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
        lx = 0.25 * x1 + 0.5 * mx + 0.25 * x2;
        ly = 0.25 * y1 + 0.5 * my + 0.25 * y2;
      }

      const isDashed = kind === 'all' || kind === 'ch';
      const active = isActiveEdge(from, to);
      const strokeW = Math.min(3.6, (active ? 2.4 : 1.05) + Math.max(0, count - 1) * 0.32);
      const stroke = active || isDashed ? 'var(--graph-accent-hi)' : 'var(--graph-edge-rest)';
      const markerId = active || isDashed ? 'osw-arrow-accent' : 'osw-arrow-muted';

      const path = svgEl('path', {
        d: pathD,
        class: `mention-edge${active ? ' is-active' : ''}${isDashed ? ' is-dashed' : ''}`,
        fill: 'none',
        stroke,
        'stroke-width': strokeW.toFixed(2),
        'stroke-linecap': 'round',
        ...(isDashed ? { 'stroke-dasharray': '5 4' } : {}),
        'marker-end': `url(#${markerId})`,
        opacity: active ? 1 : baseEdgeOpacity,
        'data-from': from,
        'data-to': to,
      });
      edgeLayer.appendChild(path);

      let lbl = null;
      if (count >= 2 || sortedEdges.length <= 16) {
        lbl = svgEl('g', {
          class: `edge-count-pill${quietLabels ? ' is-quiet-label' : ''}`,
          'data-from': from,
          'data-to': to,
        });
        lbl.appendChild(svgEl('rect', {
          x: (lx - 9).toFixed(1),
          y: (ly - 8).toFixed(1),
          width: 18,
          height: 16,
          rx: 5,
          fill: 'var(--graph-bg)',
          stroke: 'var(--bdr)',
          'stroke-width': 0.6,
        }));
        lbl.appendChild(svgEl('text', {
          x: lx.toFixed(1),
          y: (ly + 3.5).toFixed(1),
          fill: active ? 'var(--graph-accent-hi)' : 'var(--fg-secondary)',
          'text-anchor': 'middle',
          'font-size': 10,
          'font-weight': 600,
          'font-family': 'var(--mono)',
        }, String(count)));
        labelLayer.appendChild(lbl);
      }

      const ref = { from, to, el: path, labelEl: lbl, origMarker: markerId };
      pushIncident(from, ref);
      pushIncident(to, ref);
    }

    for (const m of nodes) {
      const p = pos.get(m.name);
      const w = p.w;
      const h = p.h;
      const isCoord = m === coord;
      const isPaused = Boolean(m.paused || m.status === 'paused');
      const isSilent = !activeNames.has(m.name) && m.status !== 'working';

      const g = svgEl('g', {
        transform: `translate(${p.x.toFixed(1)}, ${p.y.toFixed(1)})`,
        class: `graph-node${isCoord ? ' is-coordinator' : ''}${m.killed ? ' is-killed' : ''}${onSelectMember ? ' is-clickable' : ''}`,
        'data-member': m.name,
        'data-x': p.x.toFixed(1),
        'data-y': p.y.toFixed(1),
        'data-w': String(w),
        'data-h': String(h),
      });

      if (isCoord) {
        g.appendChild(svgEl('rect', {
          class: 'node-pill is-coord-pill',
          x: (-w / 2).toFixed(1),
          y: (-h / 2).toFixed(1),
          width: w,
          height: h,
          rx: h / 2,
          fill: 'var(--graph-coord-bg)',
          stroke: 'var(--graph-coord-bdr)',
          'stroke-width': 1.4,
          filter: 'url(#osw-m-glow-blue)',
        }));
        g.appendChild(svgEl('circle', {
          cx: (-w / 2 + 16).toFixed(1),
          cy: 0,
          r: 4,
          fill: '#93c5fd',
        }));
        g.appendChild(svgEl('text', {
          class: 'node-label',
          x: 7,
          y: 4,
          fill: 'var(--graph-coord-fg)',
          'text-anchor': 'middle',
          'font-size': 12,
          'font-weight': 600,
        }, truncate(m.name, 16)));
      } else {
        const strokeCol = m.status === 'working'
          ? 'var(--hex-stroke-done)'
          : isPaused || m.status === 'stopped'
            ? 'var(--amber)'
            : 'var(--graph-node-bdr)';
        const dotColor = m.killed
          ? 'var(--muted-fg)'
          : statusDotColor(m.status, isPaused);

        g.appendChild(svgEl('rect', {
          class: 'node-pill',
          x: (-w / 2).toFixed(1),
          y: (-h / 2).toFixed(1),
          width: w,
          height: h,
          rx: h / 2,
          fill: 'var(--graph-node-bg)',
          stroke: strokeCol,
          'stroke-width': m.status === 'working' ? 1.4 : 1,
          ...(isSilent && nodes.length <= 24 ? { 'stroke-dasharray': '3 3' } : {}),
        }));
        g.appendChild(svgEl('circle', {
          cx: (-w / 2 + 13).toFixed(1),
          cy: 0,
          r: 3.6,
          fill: dotColor,
        }));
        g.appendChild(svgEl('text', {
          class: 'node-label',
          x: 5,
          y: 4,
          fill: m.killed ? 'var(--fg-secondary)' : 'var(--fg)',
          'text-anchor': 'middle',
          'font-size': 11.5,
          'font-weight': 500,
        }, truncate(m.name, 16)));
      }

      // Floating @all N badge on smaller swarms
      const allN = allCounts.get(m.name) || 0;
      if (!expandAll && allN > 0 && nodes.length <= 24) {
        const bw = 38 + String(allN).length * 5;
        const bx = w / 2 - bw + 6;
        const by = -h / 2 - 12;
        g.appendChild(svgEl('rect', {
          x: bx.toFixed(1),
          y: by.toFixed(1),
          width: bw,
          height: 17,
          rx: 8.5,
          fill: 'var(--muted-bg)',
          stroke: 'var(--bdr-strong)',
          'stroke-width': 0.9,
        }));
        g.appendChild(svgEl('text', {
          x: (bx + bw / 2).toFixed(1),
          y: (by + 11.5).toFixed(1),
          fill: 'var(--fg-secondary)',
          'text-anchor': 'middle',
          'font-size': 9.5,
          'font-weight': 600,
          'font-family': 'var(--mono)',
        }, `@all ${allN}`));
      }

      g.appendChild(svgEl('title', {}, `${m.name} (${m.status})`));

      if (onSelectMember) {
        g.addEventListener('click', (e) => {
          if (svg.dataset.justPanned === '1') return;
          e.stopPropagation();
          onSelectMember(m.name);
        });
      }

      nodeLayer.appendChild(g);
      nodeElByName.set(m.name, g);
    }

    // Wire O(degree) hover focus on ALL node counts (including 110+ real nodes)
    for (const m of nodes) {
      const nEl = nodeElByName.get(m.name);
      if (nEl) attachHoverFocus(svg, nEl, m.name, incidentEdges, nodeElByName);
    }

    if (truncatedEdges) {
      svg.appendChild(svgEl('text', {
        x: W - 12,
        y: H - 10,
        fill: 'var(--muted-fg)',
        'text-anchor': 'end',
        'font-size': 10,
      }, (labels.edgesCapped || 'Top {n} edges shown').replace('{n}', String(MAX_MENTION_EDGES))));
    }

    svg.dataset.allCount = String(totalAllPosts);
  }

  function renderHiveGraph(svg, opts) {
    const {
      members = [],
      messages = [],
      plan = null,
      hideInactive = false,
      replayIndex = -1,
      onSelectMember = null,
      labels = {},
    } = opts;

    svg.innerHTML = '';
    bindPanZoom(svg);
    const st = getOrCreateViewState(svg);

    const { activeNames: activeByReplay, latestMsg } = collectActiveSlice(messages, replayIndex);

    const memberByName = new Map(members.map((m) => [m.name, m]));
    const coord = members.find((m) => m.role === 'coordinator' || m.name === 'coordinator') || {
      name: 'coordinator',
      role: 'coordinator',
      status: 'waiting',
      killed: false,
    };

    const rawWorkers = members.filter((m) => m !== coord);
    const filteredWorkers = hideInactive
      ? rawWorkers.filter((m) => !m.killed && (m.status === 'working' || activeByReplay.has(m.name)))
      : rawWorkers;

    // Build thread-based hex cells when plan.threads exist, else group by channel / cluster
    const rawThreads = Array.isArray(plan?.threads) ? plan.threads : [];
    const cells = [];

    if (rawThreads.length > 0) {
      const assigned = new Set();
      const claimedUnthreaded = new Set();
      for (const th of rawThreads) {
        const taskNames = Array.isArray(th.tasks) ? th.tasks : [];
        const mems = taskNames
          .map((n) => memberByName.get(n))
          .filter((m) => m && (!hideInactive || (!m.killed && (m.status === 'working' || activeByReplay.has(m.name)))));
        mems.forEach((m) => assigned.add(m.name));
        // Derive done state from linked task items or member done markers; deduplicate unthreaded tasks across threads (P3-2)
        const planItems = Array.isArray(plan?.taskItems) ? plan.taskItems : [];
        const linkedTasks = planItems.filter((ti) => {
          const matches = (ti.thread ? ti.thread === th.id : taskNames.includes(ti.owner));
          if (!matches) return false;
          if (!ti.thread) {
            const key = ti.id || `${ti.owner}:${ti.title || ''}`;
            if (claimedUnthreaded.has(key)) return false;
            claimedUnthreaded.add(key);
          }
          return true;
        });
        const doneCount = linkedTasks.length > 0
          ? linkedTasks.filter((ti) => ti.status === 'done').length
          : mems.filter((m) => m.killed || (m.status === 'waiting' && m.posts > 0)).length;
        const totalCount = linkedTasks.length > 0 ? linkedTasks.length : Math.max(1, mems.length || taskNames.length);
        const isWorking = mems.some((m) => !m.killed && m.status === 'working');
        const isDone = totalCount > 0 && doneCount >= totalCount && !isWorking;
        cells.push({
          id: th.id || th.title,
          title: th.title || th.id || 'Thread',
          members: mems,
          done: doneCount,
          total: totalCount,
          isWorking,
          isDone,
        });
      }
      const extras = filteredWorkers.filter((m) => !assigned.has(m.name));
      if (extras.length > 0) {
        cells.push({
          id: 'other',
          title: labels.otherWorkers || 'Other',
          members: extras,
          done: 0,
          total: extras.length,
          isWorking: extras.some((m) => !m.killed && m.status === 'working'),
          isDone: false,
        });
      }
    } else {
      // Group by primary channel, splitting large channels into neat honeycomb cells
      const byChannel = new Map();
      for (const m of filteredWorkers) {
        const ch = (Array.isArray(m.channels) && m.channels[0]) || 'main';
        if (!byChannel.has(ch)) byChannel.set(ch, []);
        byChannel.get(ch).push(m);
      }
      for (const [ch, list] of byChannel.entries()) {
        if (list.length <= 6) {
          const isWorking = list.some((m) => !m.killed && m.status === 'working');
          const done = list.filter((m) => m.killed || (m.status === 'waiting' && m.posts > 0)).length;
          cells.push({
            id: `ch-${ch}`,
            title: `#${ch}`,
            members: list,
            done,
            total: list.length,
            isWorking,
            isDone: list.length > 0 && done >= list.length && !isWorking,
          });
        } else {
          // Chunk into max 6 hex clusters so 256-worker swarms stay tidy
          const chunkSize = Math.ceil(list.length / Math.min(12, Math.ceil(list.length / 8)));
          for (let i = 0; i < list.length; i += chunkSize) {
            const part = list.slice(i, i + chunkSize);
            const isWorking = part.some((m) => !m.killed && m.status === 'working');
            const done = part.filter((m) => m.killed || (m.status === 'waiting' && m.posts > 0)).length;
            cells.push({
              id: `ch-${ch}-${i}`,
              title: `#${ch} · ${Math.floor(i / chunkSize) + 1}`,
              members: part,
              done,
              total: part.length,
              isWorking,
              isDone: part.length > 0 && done >= part.length && !isWorking,
            });
          }
        }
      }
    }

    const totalThreads = cells.length;
    const doneThreads = cells.filter((c) => c.isDone).length;
    const radius = cells.length <= 6 ? 78 : cells.length <= 12 ? 68 : 60;
    const slots = axialSlots(cells.length);

    // Compute bounding box so honeycomb is perfectly centered
    let minX = -radius;
    let maxX = radius;
    let minY = -radius;
    let maxY = radius;
    const cellCoords = cells.map((cell, idx) => {
      const [q, r] = slots[idx];
      const p = axialToPixel(q, r, radius + 7);
      minX = Math.min(minX, p.x - radius);
      maxX = Math.max(maxX, p.x + radius);
      minY = Math.min(minY, p.y - radius);
      maxY = Math.max(maxY, p.y + radius);
      return { cell, x: p.x, y: p.y };
    });

    const padX = 48;
    const padY = 40;
    const W = Math.max(640, maxX - minX + padX * 2);
    const H = Math.max(380, maxY - minY + padY * 2);
    const offX = W / 2 - (minX + maxX) / 2;
    const offY = H / 2 - (minY + maxY) / 2;
    svg.setAttribute('viewBox', `0 0 ${Math.round(W)} ${Math.round(H)}`);

    appendCanvasBackdrop(svg, Math.round(W), Math.round(H), 'osw-h');

    const viewport = svgEl('g', { class: 'graph-viewport' });
    st.viewport = viewport;
    applyTransform(st);
    svg.appendChild(viewport);

    const hexLayer = svgEl('g', { class: 'hive-hexes' });
    const beamLayer = svgEl('g', { class: 'hive-beams' });
    const beeLayer = svgEl('g', { class: 'hive-bees-top' });
    viewport.appendChild(hexLayer);
    viewport.appendChild(beamLayer);
    viewport.appendChild(beeLayer);

    // Track pixel positions of each bee for live message beam
    const beeCoords = new Map();

    // Render center Coordinator hex
    const cX = offX;
    const cY = offY;
    const coordStroke = totalThreads > 0 && doneThreads >= totalThreads
      ? 'var(--hex-stroke-done)'
      : coord.status === 'working'
        ? 'var(--hex-stroke-working)'
        : 'var(--hex-stroke-coord)';

    const cg = svgEl('g', { class: 'hive-cell is-coordinator' });
    cg.appendChild(svgEl('polygon', {
      points: hexPoints(cX, cY, radius),
      fill: 'var(--card-bg)',
      stroke: coordStroke,
      'stroke-width': totalThreads > 0 && doneThreads >= totalThreads ? 2 : 1.5,
    }));
    cg.appendChild(beeSvgNode(svgEl, coord.name, 'coordinator', cX, cY - 12, 34));
    cg.appendChild(svgEl('text', {
      x: cX,
      y: cY + 24,
      fill: 'var(--fg)',
      'text-anchor': 'middle',
      'font-size': 12.5,
      'font-weight': 600,
    }, labels.coordinator || 'Coordinator'));
    const coordSub = totalThreads > 0
      ? (labels.doneProgress || '{done} / {total}').replace('{done}', String(doneThreads)).replace('{total}', String(totalThreads))
      : `${filteredWorkers.filter((w) => !w.killed).length} ${labels.membersUnit || 'members'}`;
    cg.appendChild(svgEl('text', {
      x: cX,
      y: cY + 40,
      fill: 'var(--muted-fg)',
      'text-anchor': 'middle',
      'font-size': 10.5,
      'font-family': 'var(--mono)',
    }, coordSub));
    hexLayer.appendChild(cg);
    beeCoords.set(coord.name, { x: cX, y: cY - 12 });

    // Render surrounding thread/channel hexes
    for (const { cell, x, y } of cellCoords) {
      const hx = offX + x;
      const hy = offY + y;
      const stroke = cell.isDone
        ? 'var(--hex-stroke-done)'
        : cell.isWorking
          ? 'var(--hex-stroke-working)'
          : 'var(--bdr-strong)';

      const g = svgEl('g', { class: `hive-cell${cell.isDone ? ' is-done' : ''}${cell.isWorking ? ' is-working' : ''}` });
      g.appendChild(svgEl('polygon', {
        points: hexPoints(hx, hy, radius),
        fill: 'var(--card-bg)',
        stroke,
        'stroke-width': cell.isDone || cell.isWorking ? 1.8 : 1.1,
      }));

      // Thread / Channel title (up to 16 chars)
      g.appendChild(svgEl('text', {
        x: hx,
        y: hy - radius * 0.44,
        fill: 'var(--fg)',
        'text-anchor': 'middle',
        'font-size': 11,
        'font-weight': 600,
      }, truncate(cell.title, 15)));

      // Progress count
      g.appendChild(svgEl('text', {
        x: hx,
        y: hy - radius * 0.24,
        fill: cell.isDone ? 'var(--green)' : 'var(--muted-fg)',
        'text-anchor': 'middle',
        'font-size': 10,
        'font-family': 'var(--mono)',
      }, `${cell.done}/${cell.total}`));

      // Draw up to 4 pixel-bees inside hex
      const vis = cell.members.slice(0, 4);
      const overflow = Math.max(0, cell.members.length - vis.length);
      vis.forEach((m, mi) => {
        let bx = hx;
        let by = hy + 14;
        let bSize = 26;
        if (vis.length === 2) {
          bx = hx + (mi === 0 ? -20 : 20);
          by = hy + 12;
          bSize = 22;
        } else if (vis.length === 3) {
          const pts = [[0, 2], [-22, 22], [22, 22]];
          bx = hx + pts[mi][0];
          by = hy + pts[mi][1];
          bSize = 19;
        } else if (vis.length >= 4) {
          const pts = [[-19, 2], [19, 2], [-19, 26], [19, 26]];
          bx = hx + pts[mi][0];
          by = hy + pts[mi][1];
          bSize = 18;
        }
        const bg = svgEl('g', {
          class: `hive-bee${m.killed ? ' is-killed' : ''}${onSelectMember ? ' is-clickable' : ''}`,
          'data-member': m.name,
        });
        bg.appendChild(beeSvgNode(svgEl, m.name, m.role, bx, by, bSize));
        bg.appendChild(svgEl('circle', {
          cx: bx + bSize * 0.36,
          cy: by - bSize * 0.36,
          r: 3.1,
          fill: statusDotColor(m.status, Boolean(m.paused)),
          stroke: 'var(--card-bg)',
          'stroke-width': 1.2,
        }));
        if (vis.length === 1) {
          bg.appendChild(svgEl('text', {
            x: bx,
            y: by + 24,
            fill: 'var(--muted-fg)',
            'text-anchor': 'middle',
            'font-size': 10,
            'paint-order': 'stroke',
            stroke: 'var(--card-bg)',
            'stroke-width': 3.5,
            'stroke-linejoin': 'round',
          }, truncate(m.name, 14)));
        } else if (vis.length === 2) {
          bg.appendChild(svgEl('text', {
            x: bx,
            y: by + 22,
            fill: 'var(--muted-fg)',
            'text-anchor': 'middle',
            'font-size': 9,
            'paint-order': 'stroke',
            stroke: 'var(--card-bg)',
            'stroke-width': 3.5,
            'stroke-linejoin': 'round',
          }, truncate(m.name, 8)));
        }
        bg.appendChild(svgEl('title', {}, `${m.name} · ${m.status}`));
        if (onSelectMember) {
          bg.addEventListener('click', (e) => {
            if (svg.dataset.justPanned === '1') return;
            e.stopPropagation();
            onSelectMember(m.name);
          });
        }
        beeLayer.appendChild(bg);
        beeCoords.set(m.name, { x: bx, y: by });
      });

      if (overflow > 0) {
        g.appendChild(svgEl('text', {
          x: hx,
          y: hy + radius * 0.62,
          fill: 'var(--muted-fg)',
          'text-anchor': 'middle',
          'font-size': 9.5,
          'font-family': 'var(--mono)',
        }, `+${overflow}`));
      } else if (cell.members.length === 0) {
        g.appendChild(svgEl('text', {
          x: hx,
          y: hy + 16,
          fill: 'var(--muted-fg)',
          'text-anchor': 'middle',
          'font-size': 10,
        }, labels.emptyCell || '—'));
      }

      hexLayer.appendChild(g);
    }

    // Draw gentle curved beam underneath bees so sprites & labels stay crisp
    if (latestMsg && latestMsg.agent && beeCoords.has(latestMsg.agent)) {
      const fromPt = beeCoords.get(latestMsg.agent);
      const targets = [...new Set(
        Array.isArray(latestMsg.mentions) && latestMsg.mentions.length
          ? latestMsg.mentions.filter((t) => t !== latestMsg.agent && beeCoords.has(t))
          : (latestMsg.all ? [...beeCoords.keys()].filter((t) => t !== latestMsg.agent).slice(0, 6) : []),
      )];
      for (const tName of targets) {
        const toPt = beeCoords.get(tName);
        const dx = toPt.x - fromPt.x;
        const dy = toPt.y - fromPt.y;
        const dist = Math.hypot(dx, dy) || 1;
        const ux = dx / dist;
        const uy = dy / dist;
        const rPad = 17;
        const sx = fromPt.x + ux * rPad;
        const sy = fromPt.y + uy * rPad;
        const ex = toPt.x - ux * rPad;
        const ey = toPt.y - uy * rPad;
        const mx = (sx + ex) / 2 - uy * 38;
        const my = (sy + ey) / 2 + ux * 38;
        beamLayer.appendChild(svgEl('path', {
          d: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}`,
          fill: 'none',
          stroke: 'var(--blue)',
          'stroke-width': 1.8,
          'stroke-opacity': 0.72,
          'stroke-linecap': 'round',
        }));
        beamLayer.appendChild(svgEl('circle', {
          cx: ex.toFixed(1),
          cy: ey.toFixed(1),
          r: 3.5,
          fill: 'var(--blue)',
        }));
      }
    }
  }

  window.OpenSwarmGraph = {
    render(svg, opts = {}) {
      if (!svg) return;
      const st = getOrCreateViewState(svg);
      if (typeof opts.onZoomChange === 'function') st.onZoomChange = opts.onZoomChange;
      const nextKey = `${opts.mode || 'hive'}:${opts.convId || ''}`;
      if (st.key !== nextKey) {
        st.key = nextKey;
        st.x = 0;
        st.y = 0;
        st.k = 1;
      }
      if (opts.mode === 'hive') renderHiveGraph(svg, opts);
      else renderMentionsGraph(svg, opts);
      if (typeof st.onZoomChange === 'function') st.onZoomChange(st.k);
    },
    zoomBy(svg, factor = 1.25) {
      if (!svg) return;
      const st = getOrCreateViewState(svg);
      zoomAroundCenter(svg, (st.k || 1) * (Number(factor) || 1));
    },
    setZoom(svg, k = 1) {
      zoomAroundCenter(svg, k);
    },
    getZoom(svg) {
      if (!svg) return 1;
      return getOrCreateViewState(svg).k || 1;
    },
    resetView(svg) {
      if (!svg) return;
      const st = getOrCreateViewState(svg);
      st.x = 0;
      st.y = 0;
      st.k = 1;
      applyTransform(st);
    },
  };
})();
