// Original FileSure demo artwork. Only predefined keys can supply SVG markup.
const icons = {
  search: '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  help: '<circle cx="12" cy="12" r="9.5"/><path d="M9.4 9a2.7 2.7 0 1 1 4 2.35C12 12 12 12.5 12 13.5M12 17h.01"/>',
  bookmark: '<path d="M5.2 4.8a2 2 0 0 1 2-2h9.6a2 2 0 0 1 2 2v16.5L12 17l-6.8 4.3z"/>',
  map:'<path d="M20 10c0 5.5-8 12-8 12s-8-6.5-8-12a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2.7"/>',
  activity:'<circle cx="12" cy="12" r="9"/><path d="m8 12 2.7 2.7 5.5-5.5"/>',
  sort:'<path d="M4 6h11M4 11h7M4 16h4M17 9v11m-3-3 3 3 3-3"/>',
  copy:'<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/>',
  check:'<path d="m4 12 5 5L20 6"/>',
  Electricals:'<path d="M14 2 4 14h7l-1 8 10-12h-7z"/>',
  Healthcare:'<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  Software:'<rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8m-4-3v3M9 8l-3 3 3 3m6-6 3 3-3 3"/>',
  Foods:'<path d="M6 2v6m3-6v6a3 3 0 0 1-6 0V2m3 9v11m12 0V2s-5 2-5 11h5"/>',
  Agro:'<path d="M4 21c2-7 6-8 11-12M6 17C2 11 7 5 13 5c3 0 5-1 7-3 2 13-3 20-14 15Z"/>',
  Trading:'<path d="M3 21h18M5 17v-4m6 4V9m6 8v-6M3 9l6-5 5 2 6-4"/>',
  Steels:'<path d="M3 21V4h5v9l7-4v4l6-4v12ZM7 17h1m4 0h1m4 0h1"/>',
  Infra:'<path d="M2 21h20M4 21V4l10-2v19m0-14 6 2v12M8 7h2m-2 4h2m-2 4h2m-2 6v-2h2v2"/>',
  Packaging:'<path d="m3 7 9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5"/>',
  Textiles:'<path d="m8 3-6 3 2 6 3-1v10h10V11l3 1 2-6-6-3a4 4 0 0 1-8 0Z"/>',
  Logistics:'<path d="M3 17V5h12v12H9m6-9h4l3 5v4h-2"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
  Chemicals:'<path d="M8 3h8m-6 0v7l-6 9q-1 2 2 2h12q3 0 2-2l-6-9V3m-6 11h8"/>'
};
const colours = {
  Electricals:['#8152b7','#f1eafb'], Healthcare:['#048577','#def6ef'], Software:['#386ed1','#e8f0ff'],
  Foods:['#c36c2d','#fff0df'], Agro:['#4d863f','#e9f6e6'], Trading:['#9b5096','#f8eaf8'],
  Steels:['#556f93','#eaf0f8'], Infra:['#7d53a8','#f3ebfd'], Packaging:['#af6426','#fff0e5'],
  Textiles:['#b34978','#fbeaf3'], Logistics:['#386dae','#e6effa'], Chemicals:['#237e96','#ddf4fa']
};
const icon = name => `<svg aria-hidden="true" class="${name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`;

export function glyph(name) {
  const span = document.createElement('span');
  span.className = 'glyph';
  if (Object.hasOwn(icons, name)) span.innerHTML = icon(name);
  return span;
}

export function industryIcon(companyName) {
  const industry = companyName.split(' ')[1];
  const key = Object.hasOwn(colours, industry) ? industry : 'Infra';
  const badge = glyph(key);
  badge.className = 'logo';
  badge.style.setProperty('--tone', colours[key][0]);
  badge.style.setProperty('--wash', colours[key][1]);
  return badge;
}
