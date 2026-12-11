// An offline, deterministic wallpaper. The centre strip doubles as the sample note's cover.
export function landscape() {
  let n = 17054
  const rand = () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296
  const int = Math.round
  let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 960" preserveAspectRatio="xMidYMid slice">
  <defs>
  <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#1d1d4b"/><stop offset=".29" stop-color="#5f59a6"/><stop offset=".46" stop-color="#b68ad3"/><stop offset=".59" stop-color="#f6bacc"/><stop offset="1" stop-color="#393469"/></linearGradient>
  <radialGradient id="haze"><stop stop-color="#ffe7ce"/><stop offset="1" stop-color="#ffaacc" stop-opacity="0"/></radialGradient>
  <linearGradient id="lake" x2="0" y2="1"><stop stop-color="#ffc5cf"/><stop offset=".16" stop-color="#b596de"/><stop offset=".7" stop-color="#3a3876"/><stop offset="1" stop-color="#1a1c42"/></linearGradient>
  <linearGradient id="glint"><stop stop-color="#55419d" stop-opacity="0"/><stop offset=".5" stop-color="#ffd4d0"/><stop offset="1" stop-color="#7553bd" stop-opacity="0"/></linearGradient>
  <linearGradient id="shoot" x2="1" y2="0"><stop stop-color="#fff4ff" stop-opacity=".98"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
  <path id="tree" d="M0 0 -5 18 -2 17 -8 31 -4 30 -12 48 -7 45 -15 61 -8 59 -18 78 -12 75 -21 94 -2 91 -2 105 2 105 2 91 19 95 11 74 16 77 8 57 14 59 6 43 11 46 4 29 7 31 2 16 5 18Z"/>
  </defs>
  <path fill="url(#sky)" d="M0 0h1600v960H0Z"/><ellipse fill="url(#haze)" cx="875" cy="550" rx="710" ry="220"/>
  <g fill="#fff6ff">`
  for (let i = 0; i < 420; i++) {
    let x = int(rand() * 1600),
      y = int(rand() * 457),
      s = rand()
    svg += `<circle cx="${x}" cy="${y}" r="${(s * 1.65 + 0.42).toFixed(1)}" opacity="${(0.25 + 0.72 * rand()).toFixed(1)}"/>`
    if (s > 0.968)
      svg += `<path opacity=".9" transform="translate(${x} ${y})" d="M0 -8Q1 0 6 0Q0 1 0 8Q-1 0 -6 0Q0 -1 0 -8"/>`
  }
  svg += `</g><circle cx="960" cy="368" r="156" fill="url(#haze)" opacity=".38"/><path fill="#fff6e4" d="M943 315a54 54 0 1 0 68 68a59 59 0 0 1-68-68Z"/>
  <path d="M470 404 707 273 473 407Z" fill="url(#shoot)"/><circle cx="472" cy="406" r="2.5" fill="#f9f0ff"/>
  <path d="M1100 406 1252 340 1101 408Z" fill="url(#shoot)"/>`
  const ridge = (p, color, end, noise, trees = 0) => {
    let line = '',
      forest = ''
    for (let i = 1; i < p.length; i++) {
      let [x1, y1] = p[i - 1],
        [x2, y2] = p[i]
      for (let x = x1; x < x2; x += 6) {
        let y = int(y1 + ((y2 - y1) * (x - x1)) / (x2 - x1) + (rand() - 0.5) * noise + Math.sin(x / 13) * 2)
        line += x + ',' + y + ' '
        if (trees && rand() > 0.21) {
          const h = trees * (0.2 + rand() ** 2) * (0.25 + 1.5 * Math.abs(x / 800 - 1))
          forest += `<use href="#tree" transform="translate(${x} ${int(y - h + 4)}) scale(${(h / 100).toFixed(2)})"/>`
        }
      }
    }
    svg += `<g fill="${color}"><polygon points="0,${end} ${line}1600,${end}"/>${forest}</g>`
  }
  ridge(
    [
      [0, 450],
      [230, 392],
      [440, 478],
      [600, 443],
      [685, 493],
      [790, 477],
      [922, 517],
      [1150, 415],
      [1220, 432],
      [1380, 359],
      [1601, 402],
    ],
    '#b384ba',
    600,
    13,
  )
  ridge(
    [
      [0, 418],
      [220, 318],
      [415, 446],
      [498, 431],
      [648, 503],
      [711, 496],
      [941, 552],
      [1110, 496],
      [1230, 446],
      [1300, 474],
      [1510, 327],
      [1601, 426],
    ],
    '#846bb2',
    600,
    11,
  )
  svg += `<path fill="#d7acdf" d="m97 380 123-62 132 86-98-44 43 46-82-63-23 17 7-14-66 34 31-23ZM1343 450 1510 327 1600 421 1526 375 1502 350 1482 389 1483 368 1418 426 1448 389Z"/>`
  ridge(
    [
      [0, 316],
      [105, 364],
      [211, 445],
      [318, 434],
      [592, 520],
      [683, 521],
      [833, 556],
      [1116, 529],
      [1308, 494],
      [1460, 429],
      [1601, 417],
    ],
    '#635598',
    600,
    9,
  )
  ridge(
    [
      [0, 388],
      [220, 453],
      [389, 525],
      [569, 530],
      [755, 565],
      [987, 565],
      [1198, 542],
      [1326, 498],
      [1462, 487],
      [1601, 422],
    ],
    '#483e80',
    580,
    6,
    14,
  )
  svg += `<path fill="url(#lake)" d="M0 570H1600V960H0Z"/><path fill="url(#glint)" opacity=".7" d="M695 570h540l-128 300H790Z"/>`
  for (let i = 0; i < 185; i++) {
    let y = 570 + int(rand() ** 1.8 * 290),
      x = 240 + int(rand() * 1200)
    svg += `<rect x="${x}" y="${y}" width="${int(rand() * 133 + 4)}" height="${int(rand() * 2 + 1)}" fill="${rand() > 0.36 ? '#ffdfeb' : '#5e55ac'}" opacity="${(rand() * 0.46).toFixed(2)}"/>`
  }
  ridge(
    [
      [0, 430],
      [233, 545],
      [347, 546],
      [550, 580],
      [650, 592],
      [815, 617],
      [923, 682],
      [1089, 642],
      [1254, 584],
      [1438, 549],
      [1601, 476],
    ],
    '#343060',
    960,
    3,
    31,
  )
  ridge(
    [
      [0, 430],
      [173, 503],
      [365, 573],
      [492, 603],
      [611, 669],
      [957, 906],
      [1082, 678],
      [1283, 620],
      [1421, 559],
      [1550, 538],
      [1601, 484],
    ],
    '#24214d',
    960,
    4,
    57,
  )
  ridge(
    [
      [0, 482],
      [141, 585],
      [330, 637],
      [704, 918],
      [1000, 972],
      [1328, 734],
      [1531, 592],
      [1601, 558],
    ],
    '#151731',
    960,
    6,
    105,
  )
  return svg + '</svg>'
}
