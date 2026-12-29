/* Read-only SVG. The point numbers follow the same three orientations as room.html. */
(() => {
  'use strict';
  const face = (color, id) => `
    <linearGradient id="${id}" x2="0" y2="1">
      <stop stop-color="var(--chk-${color}-face-1)"/>
      <stop offset=".49" stop-color="var(--chk-${color}-face-2)"/>
      <stop offset="1" stop-color="var(--chk-${color}-rim)"/>
    </linearGradient>
    <g id="${id}-piece">
      <circle cy="3" r="25" fill="#240e07" opacity=".6"/>
      <circle r="25" fill="url(#${id})" stroke="var(--chk-${color}-center)" stroke-width="1.25"/>
      <circle r="20.7" fill="none" stroke="#fff9dc" stroke-opacity=".46" stroke-width="1.1"/>
      <circle r="17.5" fill="none" stroke="#2a0d04" stroke-opacity=".21" stroke-width="1.6"/>
    </g>`;
  const defs = `<defs>
    ${face('w','ivory')}${face('d','walnut')}
    <linearGradient id="frame" x1="0" x2=".28" y1="0" y2="1">
      <stop stop-color="var(--rail-light)"/><stop offset="1" stop-color="var(--rail-dark)"/>
    </linearGradient>
    <linearGradient id="felt" x2="0" y2="1">
      <stop stop-color="var(--field-edge)"/><stop offset=".49" stop-color="var(--field)"/>
      <stop offset="1" stop-color="var(--field-edge)"/>
    </linearGradient>
    <pattern id="grain" width="216" height="42" patternUnits="userSpaceOnUse">
      <path d="M0 5 Q62 11 109 4 T216 5 M0 14 Q54 19 103 12 T216 14 M0 19 Q40 18 115 24 T216 19 M0 34 Q52 38 101 35 T216 34" stroke="#4d210d" opacity=".21" fill="none" stroke-width="1.3"/>
      <path d="M0 30 Q80 39 118 30 T216 30" stroke="#ffdfa1" opacity=".23" fill="none"/>
    </pattern>
    <g id="hinge"><rect x="-18" y="-13" width="36" height="27" rx="4" fill="#dda250" stroke="#70401f"/>
      <path d="M0 -13V14" stroke="#764524" stroke-width="5"/>
      <g fill="#78441e"><circle cx="-10" cy="-6" r="2"/><circle cx="-10" cy="6" r="2"/><circle cx="10" cy="-6" r="2"/><circle cx="10" cy="6" r="2"/></g>
    </g>
  </defs>`;
  const pips = [[],[4],[0,8],[0,4,8],[0,2,6,8],[0,2,4,6,8],[0,2,3,5,6,8]];
  function die(n, x, angle) {
    return `<g transform="translate(${x} 288) rotate(${angle})">
      <rect x="-23" y="-19" width="46" height="47" rx="8" fill="#936c4b"/>
      <rect x="-23" y="-23" width="46" height="46" rx="8" fill="#fffae9" stroke="#cdaf89"/>
      ${(pips[n] || []).map(k => `<circle cx="${(k%3-1)*12}" cy="${(Math.floor(k/3)-1)*12}" r="3.35" fill="#2c211c"/>`).join('')}</g>`;
  }
  function position(point, side, variant) {
    let n=point;
    if (side==='dark') n=variant==='short' ? 25-point : (point+11)%24+1;
    const top=n>=13;
    const col=top ? n-13 : 12-n;
    return { x: 54+col*70+(col>=6?74:0), y:top?62:514, dir:top?1:-1 };
  }
  function pieces(pos, color, count) {
    const {x,y,dir}=pos;
    const gap=Math.min(52,164/Math.max(1,count-1));
    let out='';
    for(let i=0;i<count;i++) {
      out+=`<use href="#${color==='white'?'ivory':'walnut'}-piece" x="${x}" y="${y+dir*i*gap}"/>`;
    }
    pos.y+=dir*Math.max(0,count-1)*gap;
    if(count>5) out+=`<g transform="translate(${x} ${pos.y})"><circle r="15" fill="#142927" stroke="#f6dbac"/><text y="6" font-size="17" font-weight="700" fill="#fff">${count}</text></g>`;
    return out;
  }
  function arrows(moves, points, state, color, after, alternative) {
    const ink=alternative?'#ffc654':'#6ff6c8';
    const line='#12372f';
    const fromBar=points.bar;
    const home=points[NarduGame.trackToPoint(color,23,state)];
    const tray={x:home.x>475?934:18,y:home.dir===1?145:431};
    if (after) {
      return [...new Set(moves.map(move=>move.to))].filter(n=>state.points[n]?.color===color)
        .map(n=>`<circle cx="${points[n].x}" cy="${points[n].y}" r="26" fill="none" stroke="${ink}" stroke-width="4"/>`).join('');
    }
    const seen=new Set();
    const paths=[];
    for(const move of moves){
      const start=points[move.from]||fromBar;
      const end=points[move.to]||tray;
      if (!start||!end) continue;
      const key=`${move.from}-${move.to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const repeats=moves.filter(m=>m.from===move.from && m.to===move.to).length;
      const dx=end.x-start.x,dy=end.y-start.y,d=Math.hypot(dx,dy);
      if(d<1)continue;
      const bend=Math.min(90,d*.24);
      const cx=(start.x+end.x)/2+(Math.abs(dy)>230?bend:0);
      const cy=(start.y+end.y)/2+(Math.abs(dy)>230?0:start.dir*bend);
      const theta=Math.atan2(end.y-cy,end.x-cx);
      const tip={x:end.x-Math.cos(theta)*11,y:end.y-Math.sin(theta)*11};
      const route=`M${start.x} ${start.y} Q${cx} ${cy} ${tip.x} ${tip.y}`;
      const repeatBadge = repeats > 1 ? `<g transform="translate(${(start.x+2*cx+tip.x)/4} ${(start.y+2*cy+tip.y)/4})">
        <circle r="14" fill="${line}" stroke="${ink}" stroke-width="2"/>
        <text y="5" font-size="15" font-weight="700" fill="${ink}">×${repeats}</text></g>` : '';
      paths.push(`<g><circle cx="${start.x}" cy="${start.y}" r="9" stroke="${line}" stroke-width="3" fill="${ink}"/>
        <path d="${route}" fill="none" stroke="${line}" stroke-width="10"/>
        <path d="${route}" fill="none" stroke="${ink}" stroke-width="5"/>
        <path transform="translate(${tip.x} ${tip.y}) rotate(${theta*180/Math.PI})" d="M10 0 -12 -11 -9 0 -12 11Z" fill="${ink}" stroke="${line}" stroke-width="2.6" stroke-linejoin="round"/>${repeatBadge}</g>`);
    }
    return paths.join('');
  }
  function render({state,side,turn,after,moves,alternative}) {
    const positions={};
    let wedges='',men='',labels='';
    for(let n=1;n<=24;n++){
      const p=position(n,side,state.variant);
      const {x,y,dir}=p;
      positions[n]=p;
      const data=state.points[n];
      wedges+=`<g transform="translate(${x} ${y}) scale(1 ${dir})">
        <path d="M-30 0 A30 30 0 0 1 30 0 L5 175 Q0 192 -5 175Z" fill="var(--wedge-${n%2})"/>
        <path d="M-35 0 H-30 A30 30 0 0 1 30 0 H35" fill="none" stroke="#341909" stroke-width="1.5" opacity=".82"/>
        <path d="M-28 0 A28 28 0 0 1 28 0" fill="none" stroke="#31160d" stroke-width="3" opacity=".3"/>
      </g>`;
      labels+=`<text x="${x}" y="${dir===1?21:570}" fill="${dir===1?'#321809':'#fff4d9'}">${n}</text>`;
      if (data?.count) men+=pieces(p,data.color,data.count);
    }
    for (const c of ['white','dark']){
      const dir=c===side?-1:1;
      const p={x:476,y:dir===1?62:514,dir};
      if (c===turn.color) positions.bar=p;
      if(state.bar?.[c]) men+=pieces(p,c,state.bar[c]);
    }
    const cube=state.cube;
    const stake=cube ? `<g transform="translate(476 288)">
        <rect x="-24" y="-21" width="48" height="49" rx="8" fill="#583524"/>
        <rect x="-24" y="-24" width="48" height="48" rx="8" fill="#fbe8c7" stroke="#b48146" stroke-width="2.5"/>
        <text y="8" font-size="23" font-weight="700" fill="#4a2d18">${Number(cube.value)===1?64:Number(cube.value)}</text>
      </g>` : '';
    const diceX=turn.color===side?713:239;
    return `<svg class="review-board" viewBox="0 0 952 576" aria-hidden="true" text-anchor="middle" xmlns="http://www.w3.org/2000/svg">
      ${defs}
      <rect width="952" height="576" rx="21" fill="url(#frame)"/>
      <rect width="952" height="576" rx="21" fill="url(#grain)"/>
      <rect x="19" y="26" width="914" height="524" rx="9" stroke="#582e18" stroke-width="2" fill="url(#felt)"/>
      <rect x="439" y="5" width="74" height="566" rx="5" fill="var(--rail-dark)"/>
      <rect x="439" y="5" width="74" height="566" rx="5" fill="url(#grain)"/>
      <use href="#hinge" x="476" y="61"/><use href="#hinge" x="476" y="515"/>
      ${wedges}<g font-size="18" font-weight="700">${labels}</g>${men}${stake}
      ${die(turn.dice[0],diceX-33,-7)}${die(turn.dice[1],diceX+33,7)}
      ${arrows(moves,positions,state,turn.color,after,alternative)}
    </svg>`;
  }
  window.NarduReviewBoard={render};
})();
