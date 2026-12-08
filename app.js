/* =========================================================
   Nook – app.js (vanilla JS + Leaflet)
   Sections: 1 Data · 2 State · 3 Helpers · 4 Map · 5 Cards
             6 Filters · 7 Details modal · 8 Add listing · 9 Init
   ========================================================= */
'use strict';

/* ---------- 1. Data (Supabase) ---------- */
const CAMPUS = [9.7766, 118.7346];
const SUPABASE_URL = 'https://hbldsntlgyxzjurhetos.supabase.co';
const SUPABASE_KEY = 'sb_publishable_ec-trkYmv1rfjTmm_2c-Vg_9hLqNWC3';   // safe to publish; row-level security protects the data
// Some preview windows relay fetch() through postMessage, which cannot copy a Headers object
const plainFetch = (url, init) => window.fetch(url, init?.headers instanceof Headers ? { ...init, headers: Object.fromEntries(init.headers) } : init);
const sb = window.supabase?.createClient(SUPABASE_URL, SUPABASE_KEY, { global: { fetch: plainFetch } });

/** Inline SVG placeholder image (no network needed). */
function placeholder(color, label) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="#1E3A8A"/></linearGradient></defs>
    <rect width="640" height="320" fill="url(#g)"/>
    <path d="M220 190v-50l100-60 100 60v50z M290 190v-40h60v40z" fill="#fff" opacity=".85"/>
    <text x="320" y="250" font-family="sans-serif" font-size="22" fill="#fff" text-anchor="middle">${label}</text></svg>`;
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
}
const imgs = (c, n) => [placeholder(c, n + ' · Room'), placeholder(c, n + ' · Common area'), placeholder(c, n + ' · Exterior')];

const DEFAULT_RULES = ['Visitors allowed in common areas only', 'Keep quiet hours after 10:00 PM', 'One month deposit + one month advance', 'Keep shared spaces clean'];

/** Straight-line distance from the campus hub, in km (haversine). */
function distKm([lat, lng], from = CAMPUS) {
  const r = Math.PI / 180, dLat = (lat - from[0]) * r, dLng = (lng - from[1]) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(from[0] * r) * Math.cos(lat * r) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

const KIND_COLOR = { 'Boarding house': '#10B981', 'Dormitory': '#3B82F6', 'Hostel': '#8B5CF6', 'Room rental': '#F59E0B' };

let listings = [], bookings = [], inquiries = [], tenancies = [], claims = [], verifications = [], studentChecks = [];
let session = null;   // { id, email, name, role }

/** Return the data of a Supabase reply, or throw its error. */
const unwrap = ({ data, error }) => {
  if (!error) return data;
  // Supabase can return a plain object: turn it into a real Error so the reason is readable
  const reason = typeof error.message === 'string' && error.message !== '{}' ? error.message : JSON.stringify(error);
  throw new Error(/failed to fetch|load failed|networkerror/i.test(reason) ? 'Could not reach the database. Check your internet, or open the site in a normal browser tab.' : reason);
};

const toListing = r => ({
  id: r.id, ownerId: r.owner_id, name: r.name, barangay: r.barangay, kind: r.kind, coordinates: [r.lat, r.lng],
  distanceToCampus: Number(r.distance_km), monthlyRate: r.monthly_rate, availableSlots: r.available_slots,
  roomType: r.room_type, genderPolicy: r.gender_policy, curfew: r.curfew, utilities: r.utilities,
  amenities: r.amenities || [], rules: r.rules || [], landlordName: r.landlord_name, contactNumber: r.contact_number,
  mapsUrl: r.maps_url, photoCredit: r.photo_credit, verified: !!r.verified_at,
  images: r.photos?.length ? r.photos : imgs(KIND_COLOR[r.kind] || '#64748B', r.name),
  rooms: (r.rooms || []).sort((a, b) => a.id - b.id).map(x => ({ id: x.id, name: x.name, price: x.price, bath: x.bathroom, sink: x.has_sink, slots: x.slots }))
});
const roomRow = (listingId, r) => ({ listing_id: listingId, name: r.name, price: r.price, bathroom: r.bath, has_sink: r.sink, slots: r.slots });
/** A place with room types shows its lowest price and the total of open rooms. */
function syncFromRooms(l) {
  const r = l.rooms || [];
  if (!r.length) return;
  l.monthlyRate = Math.min(...r.map(x => x.price));
  const known = r.filter(x => x.slots != null);
  l.availableSlots = known.length ? known.reduce((a, x) => a + x.slots, 0) : null;
}
const methodName = id => METHODS.find(m => m.id === id)?.name || id;

/** Fetch listings, plus this account's own records when logged in. */
async function loadData() {
  const who = session?.id;
  const places = unwrap(await sb.from('listings').select('*, rooms(*)').order('id'));
  let res = [], inq = [], ten = [], clm = [], ver = [], stu = [], me = null;
  if (who) {
    [res, inq, ten, clm, ver, stu, me] = (await Promise.all([
      sb.from('reservations').select('*, listings(name)').order('id'),
      sb.from('inquiries').select('*, listings(name)').order('id'),
      sb.from('tenancies').select('*, listings(name), payments(*)').order('id'),
      sb.from('listing_claims').select('*'),
      sb.from('landlord_verifications').select('*').order('id'),
      sb.from('student_verifications').select('*').order('id'),
      sb.from('profiles').select('student_verified').eq('id', who).single()
    ])).map(unwrap);
  }
  if (who !== session?.id) return;   // logged in or out while loading
  listings = places.map(toListing);
  bookings = res.map(b => ({ id: b.id, ref: b.ref, listingId: b.listing_id, listingName: b.listings?.name, roomName: b.room_name,
    tenantId: b.tenant_id, tenantName: b.tenant_name, student: b.student_verified, landlordId: b.landlord_id, amount: b.amount, deposit: b.deposit, serviceFee: b.service_fee, commission: b.commission, methodName: methodName(b.method),
    moveIn: b.move_in, phone: b.phone, status: b.status, createdAt: Date.parse(b.created_at) }));
  inquiries = inq.map(q => ({ id: q.id, listingId: q.listing_id, listingName: q.listings?.name, name: q.name, reach: q.reach,
    date: q.view_date, msg: q.message, student: q.student_verified, status: q.status, createdAt: Date.parse(q.created_at) }));
  tenancies = ten.map(t => ({ id: t.id, listingId: t.listing_id, listingName: t.listings?.name, roomName: t.room_name,
    landlordId: t.landlord_id, tenantId: t.tenant_id, tenantName: t.tenant_name, phone: t.phone, rent: t.rent, dueDay: t.due_day,
    startMonth: t.start_month.slice(0, 7), status: t.status, depositPaid: t.deposit_paid,
    payments: (t.payments || []).map(p => ({ month: p.month.slice(0, 7), paidAt: p.paid_at && Date.parse(p.paid_at), amount: p.amount })) }));
  claims = clm; verifications = ver; studentChecks = stu;
  if (me) session.studentVerified = me.student_verified;
}

/** Reload from the database and redraw whatever is on screen. */
async function sync() {
  try { await loadData(); } catch (err) { console.error(err); toast('Could not load the latest data. Check your connection.'); return false; }
  markers.forEach(m => markerLayer.removeLayer(m)); markers.clear();
  refresh();
  if (document.body.classList.contains('owner-mode')) renderOwner();
  if (!$('#accountModal').hidden) renderAccount();
  return true;
}

/** Run a database write; show its error message if it fails. */
async function attempt(fn) {
  try { await fn(); return true; }
  catch (err) { console.error(err); toast(err.message || 'Something went wrong. Please try again.'); return false; }
}

/** Shrink an uploaded image to a small JPEG data URL (keeps pages light). */
function fileToDataUrl(file, max = 800) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = reject;
    fr.onload = () => {
      const img = new Image();
      img.onerror = reject;
      img.onload = () => {
        const k = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL('image/jpeg', 0.75));
      };
      img.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
const readPhotos = files => Promise.all([...files].slice(0, 3).map(f => fileToDataUrl(f)));

/** Upload shrunk copies to the landlord's own folder and return their public URLs. */
async function uploadPhotos(files) {
  const bucket = sb.storage.from('listing-photos'), urls = [];
  for (const dataUrl of await readPhotos(files)) {
    const blob = await (await fetch(dataUrl)).blob();
    const path = `${session.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
    unwrap(await bucket.upload(path, blob, { contentType: 'image/jpeg' }));
    urls.push(bucket.getPublicUrl(path).data.publicUrl);
  }
  return urls;
}

/** If a hosted photo fails to load, swap in the placeholder for that place. */
document.addEventListener('error', e => {
  const img = e.target;
  if (img.tagName !== 'IMG' || !img.dataset.fb || img.dataset.done) return;
  img.dataset.done = '1';
  const l = listings.find(x => x.id === Number(img.dataset.fb));
  if (l) img.src = placeholder(KIND_COLOR[l.kind] || '#64748B', l.name);
}, true);

/* ---------- 2. State ---------- */
const state = {
  filters: { search: '', maxBudget: 6000, roomType: '', gender: '', noCurfew: false, availOnly: false },
  activeId: null
};
const markers = new Map();   // listing id -> Leaflet marker
let map, markerLayer;

/* ---------- 3. Helpers ---------- */
const $ = (sel, root = document) => root.querySelector(sel);
const peso = n => '₱' + Number(n).toLocaleString('en-PH');
const ask = v => (v == null || v === '') ? 'Ask landlord' : esc(v);
const today = () => new Date().toLocaleDateString('en-CA');   // local YYYY-MM-DD
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isDesktop = () => window.matchMedia('(min-width: 900px)').matches;

/** Availability -> badge label + css class */
function availability(l) {
  if (l.availableSlots == null) return { label: 'Not updated', cls: 'unk' };
  if (l.availableSlots === 0) return { label: 'Full', cls: 'full' };
  if (l.availableSlots <= 2) return { label: 'Few Slots Left', cls: 'few' };
  return { label: 'Available', cls: 'ok' };
}

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

/** Plain-language room status, e.g. "3 rooms available". */
function availText(l) {
  const n = l.availableSlots;
  if (n == null) return 'Availability not updated';
  if (n === 0) return 'No rooms available';
  if (n <= 2) return `Only ${n} room${n > 1 ? 's' : ''} left`;
  return `${n} rooms available`;
}
const availLine = l => `<p class="avail ${availability(l).cls}">${availText(l)}</p>`;

function priceHTML(l) {
  if (l.monthlyRate == null) return '<small>Rate: ask landlord</small>';
  const multi = new Set((l.rooms || []).map(r => r.price)).size > 1;
  return `${multi ? '<small>From</small> ' : ''}${peso(l.monthlyRate)} <small>/ month</small>`;
}

/* ---------- 4. Map ---------- */
/**
 * Basemap tiles. Esri's maps need no API key and no Referer, so they work in
 * previews. (OpenStreetMap's own servers block pages without a Referer, and
 * CARTO now needs a key, so neither is offered.) maxNativeZoom stops Esri from
 * serving "map data not available" tiles when zoomed in: Leaflet enlarges the
 * last real tile instead.
 */
function addBaseLayer(m, withSwitcher = false) {
  const esri = (path, native) => L.tileLayer(`https://server.arcgisonline.com/ArcGIS/rest/services/${path}/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 19, maxNativeZoom: native, attribution: 'Tiles &copy; Esri' });
  const streets = esri('World_Street_Map', 18).addTo(m);
  if (!withSwitcher) return;
  L.control.layers({ Streets: streets, Satellite: esri('World_Imagery', 17), Topographic: esri('World_Topo_Map', 17) }, null, { position: 'topright' }).addTo(m);
}


function initMap() {
  if (typeof L === 'undefined') { $('#map').innerHTML = '<p class="empty" style="margin:16px">The map could not load. Check your internet connection and reload.</p>'; return; }
  map = L.map('map').setView(CAMPUS, 14);
  addBaseLayer(map, true);
  markerLayer = L.layerGroup().addTo(map);
  L.marker(CAMPUS, { icon: L.divIcon({ className: 'pin-wrap', html: '<div class="campus-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }), keyboard: false })
    .addTo(map).bindTooltip('Campus hub');
}

function pinIcon(l, active) {
  const a = availability(l).cls;
  const price = l.availableSlots === 0 ? 'Full' : l.monthlyRate == null ? 'Ask' : l.monthlyRate >= 1000 ? '₱' + (l.monthlyRate / 1000).toFixed(l.monthlyRate % 1000 ? 1 : 0) + 'k' : peso(l.monthlyRate);
  return L.divIcon({
    className: 'pin-wrap',
    html: `<div class="pin ${a}${active ? ' active' : ''}">${price}</div>`,
    iconSize: [0, 0]
  });
}

/** Add/remove markers so the map matches the filtered list. */
function syncMarkers(visible) {
  if (!map) return;
  const ids = new Set(visible.map(l => l.id));
  markers.forEach((m, id) => { if (!ids.has(id)) { markerLayer.removeLayer(m); markers.delete(id); } });
  visible.forEach(l => {
    if (markers.has(l.id)) { markers.get(l.id).setIcon(pinIcon(l, l.id === state.activeId)); return; }
    const m = L.marker(l.coordinates, { icon: pinIcon(l, false), title: l.name }).addTo(markerLayer);
    m.bindPopup(`<strong>${esc(l.name)}</strong><br>${l.monthlyRate == null ? 'Ask for rate' : peso(l.monthlyRate) + '/mo'}<br><button class="popup-btn" data-open="${l.id}">View details</button>`);
    m.on('click', () => selectListing(l.id, { fromMap: true }));
    markers.set(l.id, m);
  });
}

/* ---------- 5. Cards & selection ---------- */
function cardHTML(l) {
  const a = availability(l);
  return `
  <article class="card" data-id="${l.id}" tabindex="0" aria-label="${esc(l.name)}">
    <div class="card-img"><img src="${esc(l.images[0])}" alt="" width="104" height="104" loading="lazy" decoding="async" referrerpolicy="no-referrer" data-fb="${l.id}"></div>
    <div class="card-body">
      <h3>${esc(l.name)}</h3>
      <p class="sub">${esc(l.barangay)} · ${l.distanceToCampus} km to campus</p>
      <p>${placeTag(l)}</p>
      ${availLine(l)}
      <p class="price">${priceHTML(l)}</p>
      <div class="tags">${[l.kind, (l.rooms || []).length ? `${l.rooms.length} room type${l.rooms.length > 1 ? 's' : ''}` : l.roomType, l.genderPolicy, l.curfew && 'Curfew: ' + l.curfew, l.utilities].filter(Boolean).slice(0, 3).map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>
    </div>
  </article>`;
}

function renderCards(visible) {
  const open = visible.filter(l => l.availableSlots > 0).length;
  $('#count').textContent = `${visible.length} of ${listings.length} places · ${open} with rooms`;
  $('#cards').innerHTML = visible.length
    ? visible.map(cardHTML).join('')
    : '<div class="empty">No places match these filters. Raise your budget or press Reset.</div>';
  if (state.activeId) $(`.card[data-id="${state.activeId}"]`)?.classList.add('active');
}

/** Highlight a listing in both card list and map. */
function selectListing(id, { fromMap = false, pan = true } = {}) {
  state.activeId = id;
  document.querySelectorAll('.card').forEach(c => c.classList.toggle('active', Number(c.dataset.id) === id));
  markers.forEach((m, mid) => { const l = listings.find(x => x.id === mid); m.setIcon(pinIcon(l, mid === id)); });
  const l = listings.find(x => x.id === id);
  if (fromMap) {
    $(`.card[data-id="${id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else if (pan && l && map && $('.map-pane').offsetWidth > 0) {
    map.panTo(l.coordinates, { animate: true });
  }
}

/* ---------- 6. Filters ---------- */
function getVisible() {
  const f = state.filters, q = f.search.trim().toLowerCase();
  return listings.filter(l =>
    (!q || l.name.toLowerCase().includes(q) || l.barangay.toLowerCase().includes(q)) &&
    (l.monthlyRate == null || l.monthlyRate <= f.maxBudget) &&
    (!f.roomType || l.roomType === f.roomType) &&
    (!f.gender || l.genderPolicy === f.gender) &&
    (!f.noCurfew || l.curfew === 'No Curfew') &&
    (!f.availOnly || l.availableSlots > 0));
}

function refresh({ fit = false } = {}) {
  ['fRoom', 'fGender'].forEach(id => $('#' + id).classList.toggle('on', !!$('#' + id).value));
  $('#fCurfew').parentElement.classList.toggle('on', state.filters.noCurfew);
  $('#fAvail').parentElement.classList.toggle('on', state.filters.availOnly);
  const visible = getVisible();
  renderCards(visible);
  syncMarkers(visible);
  if (fit && map && visible.length && $('.map-pane').offsetWidth > 0) {
    map.fitBounds(L.latLngBounds(visible.map(l => l.coordinates)).pad(0.25), { maxZoom: 16 });
  }
}

function bindFilters() {
  const f = state.filters;
  $('#fSearch').addEventListener('input', e => { f.search = e.target.value; refresh({ fit: true }); });
  $('#fBudget').addEventListener('input', e => { f.maxBudget = Number(e.target.value); $('#fBudgetVal').textContent = peso(f.maxBudget); refresh(); });
  $('#fRoom').addEventListener('change', e => { f.roomType = e.target.value; refresh({ fit: true }); });
  $('#fGender').addEventListener('change', e => { f.gender = e.target.value; refresh({ fit: true }); });
  $('#fCurfew').addEventListener('change', e => { f.noCurfew = e.target.checked; refresh({ fit: true }); });
  $('#fAvail').addEventListener('change', e => { f.availOnly = e.target.checked; refresh({ fit: true }); });
  $('#fReset').addEventListener('click', () => {
    Object.assign(f, { search: '', maxBudget: 6000, roomType: '', gender: '', noCurfew: false, availOnly: false });
    $('#fSearch').value = ''; $('#fBudget').value = 6000; $('#fBudgetVal').textContent = peso(6000);
    $('#fRoom').value = ''; $('#fGender').value = ''; $('#fCurfew').checked = false; $('#fAvail').checked = false;
    refresh(); map?.setView(CAMPUS, 14);
  });
}

/* ---------- 7. Details modal ---------- */
function openModal(el) { el.hidden = false; document.body.style.overflow = 'hidden'; el.querySelector('input,button:not([data-close])')?.focus(); }
function closeModals() { document.querySelectorAll('.modal').forEach(m => m.hidden = true); document.body.style.overflow = ''; stopCam(); }

function openDetails(id) {
  const l = listings.find(x => x.id === id), a = availability(l);
  const utilityText = l.utilities == null ? 'Not provided. Ask the landlord what is included in the rent.'
    : l.utilities === 'All-In' ? 'Water, electricity and Wi-Fi are included in the monthly rate.'
    : 'Water is a flat share. Electricity is billed by sub-meter reading each month. Wi-Fi is charged separately if offered.';
  $('#detailBody').innerHTML = `
    <h2 id="dTitle">${esc(l.name)}</h2>
    <p class="sub">${esc(l.barangay)}, Puerto Princesa · about ${l.distanceToCampus} km from campus</p>
    ${placeBanner(l)}
    ${isOwner(l) ? verifyStatus(l) : ''}
    ${l.mapsUrl ? `<p><a href="${esc(l.mapsUrl)}" target="_blank" rel="noopener">Open in Google Maps ↗</a></p>` : ''}
    <div class="gallery${l.images.length < 3 ? ' few' : ''}">${l.images.map(src => `<img src="${esc(src)}" alt="Photo of ${esc(l.name)}" referrerpolicy="no-referrer" data-fb="${l.id}">`).join('')}</div>
    ${l.photoCredit ? `<p class="hint">Photo: ${esc(l.photoCredit)} · via Google Maps</p>` : ''}
    ${isOwner(l) ? `<label class="btn btn-ghost add-photo">Add photos<input type="file" id="photoInput" data-id="${l.id}" accept="image/*" multiple></label>` : ''}
    <div class="tags"><span class="badge ${a.cls}" style="position:static">${a.label}</span></div>
    <div class="avail-box">
      <div><strong>Room availability</strong><p class="sub">${availText(l)}</p></div>
      ${isOwner(l) && !(l.rooms || []).length ? `<div class="stepper" data-id="${l.id}">
        <button type="button" data-avail="dec" aria-label="One less room">−</button>
        <output>${l.availableSlots ?? '–'}</output>
        <button type="button" data-avail="inc" aria-label="One more room">+</button>
        <button type="button" class="btn btn-ghost" data-avail="full">Mark full</button>
      </div>` : ''}
    </div>
    ${roomsHTML(l)}
    ${actionHTML(l)}
    <div class="detail-grid">
      <div><b>Type</b>${ask(l.kind)}</div>
      <div><b>Monthly rate</b>${l.monthlyRate == null ? 'Ask landlord' : ((l.rooms || []).length > 1 ? 'From ' : '') + peso(l.monthlyRate)}</div>
      <div><b>Room type</b>${ask(l.roomType)}</div>
      <div><b>Gender policy</b>${ask(l.genderPolicy)}</div>
      <div><b>Curfew</b>${ask(l.curfew)}</div>
      <div><b>Landlord</b>${ask(l.landlordName)}</div>
      <div><b>Contact</b>${l.contactNumber ? `<a href="tel:${esc(l.contactNumber.replace(/\s/g, ''))}">${esc(l.contactNumber)}</a>` : 'Not listed'}</div>
    </div>
    <h4>Amenities</h4>
    <div class="tags">${l.amenities.length ? l.amenities.map(x => `<span class="tag">${esc(x)}</span>`).join('') : '<span class="sub">None listed</span>'}</div>
    <h4>Utilities (${ask(l.utilities)})</h4><p class="sub">${utilityText}</p>
    <h4>House rules</h4>${l.rules.length ? `<ul class="rules">${l.rules.map(r => `<li>${esc(r)}</li>`).join('')}</ul>` : '<p class="sub">Not provided. Ask the landlord about house rules and curfew.</p>'}
    <form class="inquiry" id="inquiryForm" data-id="${l.id}">
      <h4>Schedule a viewing or send an inquiry</h4>
      ${SAFETY}
      <div class="form-grid">
        <label>Your name<input name="who" required maxlength="60"></label>
        <label>Phone or email<input name="reach" required minlength="3" maxlength="100"></label>
        <label class="full">Preferred viewing date<input name="date" type="date" required></label>
        <label class="full">Message<textarea name="msg" rows="2" maxlength="1000" placeholder="Ask about the room, deposit, or move-in date"></textarea></label>
        <button class="btn btn-primary full" type="submit" ${l.availableSlots === 0 ? 'disabled title="No slots left"' : ''}>Send inquiry</button>
      </div>
    </form>`;
  const dateInput = $('#inquiryForm input[type="date"]');
  dateInput.min = today();
  openModal($('#detailModal'));
}

/* ---------- 8. Add listing (landlord simulation) ---------- */
async function handleAddListing(e) {
  e.preventDefault();
  const form = e.target;
  if (!pick.ll) { toast('Tap the map to pin your property.'); $('#pickMap').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  const fd = new FormData(form), rooms = parseRooms(fd);
  if (!rooms.length) { toast('Add at least one room type with a price.'); return; }
  if (form.dataset.busy) return;
  form.dataset.busy = '1';
  let created = null, roomsSaved = false;
  await attempt(async () => {
    const txt = k => fd.get(k).trim();
    let photos = [];
    try { photos = await uploadPhotos(fd.getAll('photos').filter(f => f.size)); } catch (err) { console.error(err); toast('Photos could not be uploaded. You can add them later.'); }
    created = unwrap(await sb.from('listings').insert({
      owner_id: session.id, name: txt('name').slice(0, 60), barangay: txt('barangay').slice(0, 40),
      lat: pick.ll[0], lng: pick.ll[1], distance_km: Number(fd.get('distanceToCampus')),
      room_type: fd.get('roomType'), gender_policy: fd.get('genderPolicy'), curfew: txt('curfew') || 'No Curfew',
      utilities: fd.get('utilities'), amenities: fd.getAll('amenities'), rules: DEFAULT_RULES,
      landlord_name: txt('landlordName'), contact_number: txt('contactNumber'), photos
    }).select('id').single()).id;
    unwrap(await sb.from('rooms').insert(rooms.map(r => roomRow(created, r))));
    roomsSaved = true;
  });
  delete form.dataset.busy;
  if (!created) return;
  state.filters.maxBudget = 6000; $('#fBudget').value = 6000; $('#fBudgetVal').textContent = peso(6000);
  form.reset();
  resetPicker(); renderAddRooms();
  closeModals();
  await sync();
  const l = listings.find(x => x.id === created);
  if (!l) return;
  selectListing(l.id, { fromMap: true });
  if (map && $('.map-pane').offsetWidth > 0) map.setView(l.coordinates, 15);
  if (roomsSaved) toast(`"${l.name}" is listed. Verify it to take online reservations.`);
  else toast(`"${l.name}" was listed, but its rooms were not saved. Open it and edit the details.`);
}

/* ---------- 8b. Location picker (List Your Property) ---------- */
const pick = { map: null, marker: null, ll: null };

function initPicker() {
  const box = $('#pickMap');
  if (typeof L === 'undefined') { box.innerHTML = '<p class="hint" style="padding:16px">The map could not load. Check your connection and reopen this window.</p>'; return; }
  if (!pick.map) {
    pick.map = L.map(box).setView(CAMPUS, 15);
    addBaseLayer(pick.map);
    L.marker(CAMPUS, { interactive: false, icon: L.divIcon({ className: 'pin-wrap', html: '<div class="campus-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }) }).addTo(pick.map);
    pick.map.on('click', e => setPick(e.latlng));
  }
  setTimeout(() => pick.map.invalidateSize(), 80);   // the window was hidden when the map was built
}

function setPick(ll) {
  pick.ll = [ll.lat, ll.lng];
  if (!pick.marker) {
    pick.marker = L.marker(ll, { draggable: true, icon: L.divIcon({ className: 'pin-wrap', html: '<div class="pin">Your property</div>', iconSize: [0, 0] }) }).addTo(pick.map);
    pick.marker.on('dragend', () => setPick(pick.marker.getLatLng()));
  } else pick.marker.setLatLng(ll);
  $('#pickCoords').textContent = `Pinned: ${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
  $('#addForm').distanceToCampus.value = Math.max(0.1, distKm(pick.ll)).toFixed(1);   // auto-fill, still editable
}

function resetPicker() {
  pick.ll = null;
  pick.marker?.remove(); pick.marker = null;
  $('#pickCoords').textContent = 'Tap the map to drop a pin. Drag it to adjust.';
  pick.map?.setView(CAMPUS, 15);
}

function locateMe() {
  if (!navigator.geolocation) return toast('Location is not available on this device. Tap the map instead.');
  navigator.geolocation.getCurrentPosition(
    p => { const ll = { lat: p.coords.latitude, lng: p.coords.longitude }; setPick(ll); pick.map.setView(ll, 17); },
    () => toast("Couldn't get your location. Tap the map instead."), { timeout: 8000 });
}

/* ---------- 10. Accounts & payments (payments are still a demo) ---------- */
const authState = { mode: 'login', role: 'tenant', email: '', error: '', then: null };
const payState = { id: null, method: 'gcash', moveIn: '', phone: '' };
const METHODS = [
  { id: 'gcash', name: 'GCash', note: 'Pay with your GCash wallet', phone: true },
  { id: 'maya', name: 'Maya', note: 'Pay with your Maya wallet', phone: true },
  { id: 'card', name: 'Credit / debit card', note: 'Card details go on the secure checkout page' },
  { id: 'bank', name: 'Bank transfer (InstaPay)', note: 'Get a reference and send from your bank app' }
];
// Booking fees. The database (reserve_room) charges these; keep both in step.
const DEPOSIT = 500, SERVICE_FEE = 49, COMMISSION_RATE = 0.05;
function feesFor(price) {
  const deposit = Math.min(DEPOSIT, price), commission = Math.round(deposit * COMMISSION_RATE);
  return { deposit, total: deposit + SERVICE_FEE, commission, landlordNet: deposit - commission, balance: price - deposit };
}
/** What is still owed for one month: the deposit counts toward the first. */
const dueFor = (t, month) => t.rent - (month === t.startMonth ? t.depositPaid : 0);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ownerOf = l => l.ownerId || null;
const isOwner = l => !!session && session.role === 'landlord' && ownerOf(l) === session.id;

function updateHeader() {
  const land = session?.role === 'landlord';
  document.body.classList.toggle('is-landlord', land);
  $('#openDash').hidden = !land;
  $('#openAdmin').hidden = !session?.isAdmin;
  document.body.classList.toggle('is-admin', !!session?.isAdmin);
  const b = $('#openAuth');
  b.textContent = session ? session.name.split(' ')[0] : 'Log in';
  b.setAttribute('aria-label', session ? `Account: ${session.name} (${session.role})` : 'Log in or sign up');
}

/** Run `then` once the visitor is logged in with the right role. */
function requireAuth(role, then) {
  if (session && session.role === role) return then();
  Object.assign(authState, { role, then, error: session ? `You're logged in as a ${session.role}. Use a ${role} account for this.` : '' });
  if (session) authState.mode = 'login';
  renderAuth(); closeModals(); openModal($('#authModal'));
}

function renderAuth() {
  const s = authState, su = s.mode === 'signup', seg = (r, label) => `<button type="button" class="${s.role === r ? 'on' : ''}" data-auth-role="${r}">${label}</button>`;
  $('#authBody').innerHTML = `
    <h2 id="authTitle">${su ? 'Create your account' : 'Welcome back'}</h2>
    <p class="sub">${s.role === 'landlord' ? 'List properties, manage rooms and receive reservations.' : 'Reserve a room and pay online in a few taps.'}</p>
    <div class="seg" role="group" aria-label="Account type">${seg('tenant', 'Find a room')}${seg('landlord', "I'm a landlord")}</div>
    ${s.error ? `<p class="form-error" role="alert">${esc(s.error)}</p>` : ''}
    <form id="authForm" class="stack">
      ${su ? '<label>Full name<input name="name" autocomplete="name" required maxlength="60"></label>' : ''}
      <label>Email<input name="email" type="email" autocomplete="email" required value="${esc(s.email)}"></label>
      <label>Password<input name="password" type="password" autocomplete="${su ? 'new-password' : 'current-password'}" minlength="6" required></label>
      <button class="btn btn-primary btn-block" type="submit">${su ? 'Sign up' : 'Log in'}</button>
    </form>
    <p class="sub center">${su ? 'Already have an account?' : 'New to Nook?'} <button type="button" class="link" data-auth-mode="${su ? 'login' : 'signup'}">${su ? 'Log in' : 'Sign up'}</button></p>`;
}

async function logout() {
  await sb.auth.signOut();
  clearSession(); toast('You are logged out.');
}

function clearSession() {
  session = null; bookings = []; inquiries = []; tenancies = []; claims = []; verifications = []; studentChecks = []; admin.data = null; admin.seen.clear();
  $('#adminBody').innerHTML = ''; $('#docsBody').innerHTML = ''; $('#verifyBody').innerHTML = '';
  setMode('finder'); updateHeader(); closeModals(); refresh();
}

/** Turn a Supabase auth user into the app's session, using the saved profile. */
async function loadSession(user) {
  const p = unwrap(await sb.from('profiles').select('full_name, role, student_verified').eq('id', user.id).single());
  const isAdmin = unwrap(await sb.from('admins').select('user_id').eq('user_id', user.id)).length > 0;
  return { id: user.id, email: user.email, name: p.full_name, role: p.role, studentVerified: p.student_verified, isAdmin };
}

async function submitAuth(f) {
  const fd = new FormData(f), email = fd.get('email').trim().toLowerCase(), password = fd.get('password'), s = authState;
  s.email = email; s.error = '';
  const fail = msg => { s.error = msg; renderAuth(); };
  try {
    let user;
    if (s.mode === 'signup') {
      const data = unwrap(await sb.auth.signUp({ email, password, options: {
        data: { full_name: fd.get('name').trim(), role: s.role },
        emailRedirectTo: location.protocol.startsWith('http') ? location.origin + location.pathname : undefined } }));
      // Supabase answers a repeat sign-up with a user that has no identities, and sends no email
      if (data.user?.identities?.length === 0) { s.mode = 'login'; return fail('That email already has an account. Log in with its original password; signing up again does not change it.'); }
      if (!data.session) { s.mode = 'login'; return fail('Check your email to confirm your account, then log in.'); }
      user = data.user;
    } else {
      user = unwrap(await sb.auth.signInWithPassword({ email, password })).user;
    }
    const a = await loadSession(user);
    if (a.role !== s.role) { await sb.auth.signOut(); return fail(`This email is registered as a ${a.role}. Switch the account type above.`); }
    session = a;
  } catch (err) { console.error(err); return fail(err.message || 'Could not log in. Please try again.'); }
  updateHeader(); closeModals();
  await sync();
  toast(`Welcome, ${session.name.split(' ')[0]}!`);
  const next = s.then; s.then = null;
  if (next) next(); else if (session.role === 'landlord') setMode('owner');
}

async function claimListing(id) {
  const l = listings.find(x => x.id === id);
  if (ownerOf(l)) return toast('This place already has a landlord.');
  if (claims.some(c => c.listing_id === id)) return toast('You already sent a claim for this place.');
  if (!await attempt(async () => unwrap(await sb.from('listing_claims').insert({ listing_id: id })))) return;
  await sync(); openDetails(id);
  toast('Claim sent. You can manage the place once it is approved.');
}

/** Landlord tools or the reserve button, shown in the details window. */
function reserveIssue(l, room) {
  if (!ownerOf(l)) return "This place hasn't been claimed by its landlord on Nook yet, so online payment isn't available. Call the landlord to reserve.";
  if (!l.verified) return 'Pending Verification — Visit in Person Only. Online payment is off until Nook checks this landlord.';
  const price = room ? room.price : l.monthlyRate, slots = room ? room.slots : l.availableSlots;
  if (price == null) return "The landlord hasn't set a monthly rate yet.";
  if (slots == null) return "The landlord hasn't confirmed open rooms yet.";
  if (slots === 0) return room ? 'This room type is full.' : 'No rooms are available right now.';
  return '';
}
const opts = (list, cur) => '<option value="">Not set</option>' + list.map(o => `<option${o === cur ? ' selected' : ''}>${o}</option>`).join('');

function actionHTML(l) {
  if (isOwner(l)) return `
    <p class="hint">You manage this listing. Update rooms with − / + and tap Edit to set rate and rules. Nook keeps ${COMMISSION_RATE * 100}% of the reservation deposit on each booking you accept.</p>
    <details class="manage"><summary>Edit listing details</summary>
      <form id="manageForm" class="form-grid" data-id="${l.id}">
        <div class="full">${roomEditorHTML((l.rooms || []).length ? l.rooms : legacyRoom(l))}</div>
        <label>Room type<select name="roomType">${opts(['Bedspacer', 'Solo Room', 'Shared Room'], l.roomType)}</select></label>
        <label>Gender policy<select name="genderPolicy">${opts(['All-Female', 'All-Male', 'Co-Ed'], l.genderPolicy)}</select></label>
        <label>Curfew<input name="curfew" value="${esc(l.curfew ?? '')}" placeholder="10:00 PM or No Curfew"></label>
        <label>Utilities<select name="utilities">${opts(['All-In', 'Sub-metered'], l.utilities)}</select></label>
        <label>Landlord name<input name="landlordName" value="${esc(l.landlordName ?? '')}"></label>
        <label>Contact number<input name="contactNumber" type="tel" value="${esc(l.contactNumber ?? '')}"></label>
        <button class="btn btn-primary full" type="submit">Save changes</button>
      </form>
    </details>`;
  const sent = claims.find(c => c.listing_id === l.id);
  const claim = ownerOf(l) || (session && session.role !== 'landlord') ? ''
    : sent ? `<p class="hint reserve-note">${sent.status === 'rejected' ? 'Your claim for this place was not approved.' : 'Claim sent. Waiting for approval.'}</p>`
    : `<button type="button" class="btn btn-ghost btn-block" data-claim="${l.id}">Own this place? Claim it</button>`;
  if ((l.rooms || []).length) return claim;   // each room type has its own Reserve button
  const issue = reserveIssue(l);
  if (session?.role === 'landlord') return claim;
  return (issue
    ? `<p class="hint reserve-note">${esc(issue)}</p>`
    : `<button type="button" class="btn btn-primary btn-block" data-reserve="${l.id}">Reserve for ${peso(feesFor(l.monthlyRate).total)}</button>
       <p class="hint center">${peso(feesFor(l.monthlyRate).deposit)} deposit toward your first month + ${peso(SERVICE_FEE)} Nook fee. Demo checkout: no real money moves.</p>`) + claim;
}

/* ----- Room types ----- */
const legacyRoom = l => l.monthlyRate == null ? [{}] : [{ name: 'Standard', price: l.monthlyRate, bath: 'Common CR', sink: false, slots: l.availableSlots }];
const roomRowHTML = (r = {}) => `<div class="room-row">
  <input type="hidden" name="ri" value="${r.id ?? ''}">
  <label>Room name<input name="rn" value="${esc(r.name ?? '')}" placeholder="e.g. Standard" maxlength="30"></label>
  <label>Price / month (₱)<input name="rp" type="number" min="500" step="50" required value="${r.price ?? ''}"></label>
  <label>Comfort room<select name="rb"><option${r.bath === 'Common CR' ? ' selected' : ''}>Common CR</option><option${r.bath === 'Own CR' ? ' selected' : ''}>Own CR</option></select></label>
  <label>Sink<select name="rk"><option value="no">No sink</option><option value="yes"${r.sink ? ' selected' : ''}>With sink</option></select></label>
  <label>Rooms open<input name="rs" type="number" min="0" max="99" value="${r.slots ?? ''}" placeholder="–"></label>
  <button type="button" class="btn btn-ghost" data-del-room>Remove</button>
</div>`;
const roomEditorHTML = rooms => `<div class="room-editor"><span class="pick-label">Room types and prices</span>
  <div class="room-rows">${rooms.map(roomRowHTML).join('')}</div>
  <button type="button" class="btn btn-ghost" data-add-room>+ Add room type</button></div>`;
const renderAddRooms = () => { $('#addRooms').innerHTML = roomEditorHTML([
  { name: 'Standard', price: 2500, bath: 'Common CR', sink: false, slots: 1 },
  { name: 'Private', price: 5000, bath: 'Own CR', sink: true, slots: 1 }]); };
function parseRooms(fd) {
  const ids = fd.getAll('ri'), n = fd.getAll('rn'), p = fd.getAll('rp'), b = fd.getAll('rb'), k = fd.getAll('rk'), s = fd.getAll('rs');
  return p.map((_, i) => ({ id: ids[i] ? Number(ids[i]) : null, name: n[i].trim() || 'Room', price: Number(p[i]), bath: b[i], sink: k[i] === 'yes', slots: s[i] === '' ? null : Number(s[i]) })).filter(r => r.price > 0);
}
function roomsHTML(l) {
  const rooms = l.rooms || [];
  if (!rooms.length) return '';
  const feeNote = !isOwner(l) && session?.role !== 'landlord' && rooms.some(r => !reserveIssue(l, r))
    ? `<p class="hint">Reserving costs a ${peso(DEPOSIT)} deposit toward your first month + a ${peso(SERVICE_FEE)} Nook fee.</p>` : '';
  return `<h4>Room types</h4>${feeNote}<ul class="rooms">${rooms.map((r, i) => {
    const st = { availableSlots: r.slots }, can = !reserveIssue(l, r);
    return `<li class="room"><div class="room-info"><b>${esc(r.name)}</b>
      <div class="tags"><span class="tag">${esc(r.bath)}</span>${r.sink ? '<span class="tag">With sink</span>' : '<span class="tag">No sink</span>'}</div>
      <p class="avail ${availability(st).cls}">${availText(st)}</p></div>
      <div class="room-side"><div class="room-price">${peso(r.price)}<small>/mo</small></div>
      ${isOwner(l)
        ? `<div class="stepper" data-id="${l.id}" data-idx="${i}"><button type="button" data-rstep="dec" aria-label="One less room">−</button><output>${r.slots ?? '–'}</output><button type="button" data-rstep="inc" aria-label="One more room">+</button></div>`
        : can ? `<button type="button" class="btn btn-primary" data-reserve="${l.id}" data-room="${i}">Reserve</button>` : ''}
      </div></li>`;
  }).join('')}</ul>`;
}

/* ----- Payment ----- */
function openPay(id, room = null) {
  Object.assign(payState, { id, room, tenancy: null, method: 'gcash', moveIn: '', phone: '' });
  renderPay(); closeModals(); openModal($('#payModal'));
}

function renderPay(step = 'form', bk) {
  const l = listings.find(x => x.id === payState.id), box = $('#payBody');
  if (step === 'processing') {
    box.innerHTML = '<div class="pay-state"><div class="spinner" aria-hidden="true"></div><h2 id="payTitle">Processing payment…</h2><p class="sub">Please keep this window open.</p></div>';
    return;
  }
  if (step === 'done') {
    box.innerHTML = `<div class="pay-state"><div class="check" aria-hidden="true">✓</div>
      <h2 id="payTitle">${bk.kind === 'rent' ? 'Rent paid!' : 'Room reserved!'}</h2>
      <p class="sub">Your payment to ${esc(l.landlordName || 'the landlord')} went through (demo).</p>
      <dl class="receipt">
        <div><dt>Reference</dt><dd>${esc(bk.ref)}</dd></div><div><dt>Property</dt><dd>${esc(l.name)}</dd></div>
        <div><dt>Amount paid</dt><dd>${peso(bk.amount)}</dd></div>${bk.balance ? `<div><dt>Cash on move-in</dt><dd>${peso(bk.balance)}</dd></div>` : ''}<div><dt>Method</dt><dd>${esc(bk.methodName)}</dd></div>${bk.roomName ? `<div><dt>Room</dt><dd>${esc(bk.roomName)}</dd></div>` : ''}
        <div><dt>${bk.kind === 'rent' ? 'For month' : 'Move-in'}</dt><dd>${esc(bk.moveIn)}</dd></div>
      </dl>
      <p class="sub">${bk.kind === 'rent' ? 'Your landlord can see this payment on their dashboard.' : `Next: contact ${esc(l.landlordName || 'the landlord')}${l.contactNumber ? ' at ' + esc(l.contactNumber) : ''} to confirm your move-in.`}</p>
      <button type="button" class="btn btn-primary btn-block" data-account>View my reservations</button></div>`;
    return;
  }
  const ten = payState.tenancy ? tenancies.find(x => x.id === payState.tenancy) : null, tst = ten && tenantStatus(ten), tmonth = ten && (tst.overdue[0] || tst.next)?.m;
  const room = payState.room != null ? l.rooms[payState.room] : null, price = ten ? ten.rent : room ? room.price : l.monthlyRate;
  const fee = feesFor(price), payNow = ten ? dueFor(ten, tmonth) : fee.total;
  const m = METHODS.find(x => x.id === payState.method), minDate = today();
  box.innerHTML = `
    <h2 id="payTitle">${ten ? 'Pay rent' : 'Reserve &amp; pay'}</h2>
    <p class="demo-banner">Demo checkout. No real money is charged.</p>
    ${SAFETY}
    <dl class="receipt">
      <div><dt>Property</dt><dd>${esc(l.name)}</dd></div>
      ${room ? `<div><dt>Room</dt><dd>${esc(room.name)} · ${esc(room.bath)}${room.sink ? ' · sink' : ''}</dd></div>` : ''}
      <div><dt>Monthly rent</dt><dd>${peso(price)}</dd></div>
      ${ten ? '' : `<div><dt>Reservation deposit</dt><dd>${peso(fee.deposit)}</dd></div>
      <div><dt>Nook reservation fee</dt><dd>${peso(SERVICE_FEE)}</dd></div>`}
      <div><dt>${ten ? 'Due now · ' + monthLabel(tmonth) : 'Pay now'}</dt><dd><strong>${peso(payNow)}</strong></dd></div>
      ${ten ? '' : `<div><dt>Cash to landlord on move-in</dt><dd>${peso(fee.balance)}</dd></div>`}
    </dl>
    ${ten ? '' : '<p class="hint">If the landlord declines, you get the full amount back.</p>'}
    <form id="payForm" class="stack">
      ${ten ? '' : `<label>Planned move-in date<input name="movein" type="date" min="${minDate}" required value="${esc(payState.moveIn)}"></label>`}
      <fieldset class="methods"><legend>Payment method</legend>
        ${METHODS.map(x => `<label class="method${x.id === m.id ? ' on' : ''}"><input type="radio" name="method" value="${x.id}"${x.id === m.id ? ' checked' : ''}><span><b>${x.name}</b><small>${x.note}</small></span></label>`).join('')}
      </fieldset>
      ${m.phone ? `<label>${m.name} mobile number<input name="phone" type="tel" inputmode="numeric" pattern="09[0-9]{9}" title="11 digits starting with 09" placeholder="09123456789" required value="${esc(payState.phone)}"></label>` : ''}
      <button class="btn btn-primary btn-block" type="submit">Pay ${peso(payNow)}</button>
    </form>`;
}

/* ----- Account / dashboard ----- */
/** Tenant's summary of what a reservation cost. */
function bookingMoney(b) {
  if (!b.deposit) return peso(b.amount);            // made before booking fees
  const paid = peso(b.deposit + b.serviceFee);
  if (b.status === 'declined') return `${paid} to be refunded`;
  return `${paid} paid · ${peso(b.amount - b.deposit)} cash on move-in`;
}
function openAccount() { renderAccount(); closeModals(); openModal($('#accountModal')); }
function renderAccount() {
  if (!session) return;
  const land = session.role === 'landlord';
  const head = `<h2 id="accountTitle">Hi, ${esc(session.name.split(' ')[0])}</h2><p class="sub">${esc(session.email)} · ${land ? 'Landlord' : 'Tenant'}</p>`;
  if (land) {
    $('#accountBody').innerHTML = head + `<button type="button" class="btn btn-primary btn-block" data-act="opendash">Open owner dashboard</button>
      ${session.isAdmin ? '<button type="button" class="btn btn-ghost btn-block" data-openadmin>Open admin panel</button>' : ''}
      <button type="button" class="btn btn-ghost btn-block" data-logout>Log out</button>`;
    return;
  }
  const status = { pending: ['Awaiting landlord', 'unk'], accepted: ['Confirmed', 'ok'], declined: ['Declined', 'full'] };
  const mineB = bookings.filter(b => b.tenantId === session.id).reverse();
  const mineT = tenancies.filter(t => t.tenantId === session.id && t.status === 'active');
  $('#accountBody').innerHTML = head + `
    ${session.isAdmin ? '<button type="button" class="btn btn-primary btn-block" data-openadmin>Open admin panel</button>' : ''}
    ${studentHTML()}
    ${SAFETY}
    ${mineT.length ? `<h4>My rent</h4><ul class="rows">${mineT.map(t => {
      const s = tenantStatus(t);
      return `<li class="row"><div><b>${esc(t.listingName)}${t.roomName ? ' · ' + esc(t.roomName) : ''}</b><p class="sub">${peso(t.rent)}/mo · ${statusLabel(s)}${t.depositPaid && !t.payments.some(p => p.month === t.startMonth) ? ` · first month ${peso(dueFor(t, t.startMonth))} after deposit` : ''}</p></div><button type="button" class="btn btn-primary" data-act="payrent" data-id="${t.id}">Pay rent</button></li>`;
    }).join('')}</ul>` : ''}
    <h4>My reservations</h4>
    ${mineB.length ? `<ul class="rows">${mineB.map(b => { const [lbl, cls] = status[b.status || 'pending']; return `<li class="row"><div><b>${esc(b.listingName)}</b><p class="sub">${b.roomName ? esc(b.roomName) + ' · ' : ''}${bookingMoney(b)} · ${esc(b.methodName)} · ${esc(b.ref)}</p></div><span class="badge ${cls}">${lbl}</span></li>`; }).join('')}</ul>` : '<p class="sub">You have not reserved a room yet.</p>'}
    <button type="button" class="btn btn-ghost btn-block" data-logout>Log out</button>`;
}

function bindAccounts() {
  /* Sandboxed previews (like the artifact viewer) block native form submission,
     so the submit event never fires. Handle submit buttons ourselves: validate,
     then fire the form's submit event by hand. Works everywhere, Enter key included. */
  document.addEventListener('click', e => {
    const btn = e.target.closest('button[type="submit"]'), form = btn?.form;
    if (!form) return;
    e.preventDefault();
    if (!form.checkValidity()) {
      const bad = form.querySelector(':invalid');
      bad?.focus(); bad?.reportValidity?.();
      return toast('Please complete the highlighted field.');
    }
    form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
  });

  $('#openDash').addEventListener('click', () => { const open = !document.body.classList.contains('owner-mode'); setMode(open ? 'owner' : 'finder'); if (open) sync(); });
  $('#openAuth').addEventListener('click', () => session ? (openAccount(), sync()) : requireAuth(authState.role, () => {}));

  document.addEventListener('click', e => {
    const t = e.target.closest('[data-auth-role],[data-auth-mode],[data-reserve],[data-claim],[data-logout],[data-account],[data-goto],[data-rstep],[data-add-room],[data-del-room],[data-act]');
    if (!t) return;
    const d = t.dataset;
    if (d.authRole) { authState.role = d.authRole; authState.error = ''; renderAuth(); }
    else if (d.authMode) { authState.mode = d.authMode; authState.error = ''; renderAuth(); }
    else if (d.reserve) { const id = Number(d.reserve), room = d.room !== undefined ? Number(d.room) : null; requireAuth('tenant', () => openPay(id, room)); }
    else if (d.addRoom !== undefined) t.previousElementSibling.insertAdjacentHTML('beforeend', roomRowHTML());
    else if (d.delRoom !== undefined) t.closest('.room-row').remove();
    else if (d.rstep) {
      const st = t.closest('[data-idx]'), id = Number(st.dataset.id), l = listings.find(x => x.id === id);
      if (!isOwner(l)) return;
      const r = l.rooms[Number(st.dataset.idx)];
      r.slots = d.rstep === 'inc' ? (r.slots ?? 0) + 1 : Math.max(0, (r.slots ?? 1) - 1);
      syncFromRooms(l); refresh(); redrawDetails(id);
      saveQuietly(sb.from('rooms').update({ slots: r.slots }).eq('id', r.id).select('id'), id);
    }
    else if (d.claim) { const id = Number(d.claim); requireAuth('landlord', () => claimListing(id)); }
    else if (d.goto) { closeModals(); openDetails(Number(d.goto)); }
    else if (d.act) ownerAction(d);
    else if (d.logout !== undefined) logout();
    else if (d.account !== undefined) openAccount();
  });

  // Choosing a payment method re-renders the form (keeps what was typed)
  document.addEventListener('change', e => {
    if (e.target.name !== 'method') return;
    const f = e.target.form;
    payState.moveIn = f.movein?.value || ''; payState.phone = f.phone?.value || ''; payState.method = e.target.value;
    renderPay();
  });

  document.addEventListener('submit', async e => {
    const f = e.target, handler = { authForm: submitAuth, payForm: submitPay, tenantForm: submitTenant, manageForm: submitManage, verifyForm: submitVerification, studentForm: submitStudent }[f.id];
    if (!handler) return;
    e.preventDefault();
    if (f.dataset.busy) return;     // ignore double taps while saving
    f.dataset.busy = '1';
    try { await handler(f); } finally { delete f.dataset.busy; }
  });
}

function redrawDetails(id) {
  const box = $('#detailModal .modal-box'), top = box.scrollTop;
  openDetails(id); box.scrollTop = top;
}

/** Save a change already shown on screen; reload the real values if it fails. */
async function saveQuietly(query, id) {
  const ok = await attempt(async () => { if (!unwrap(await query).length) throw new Error('That change was not saved.'); });
  if (!ok) { await sync(); if (!$('#detailModal').hidden) redrawDetails(id); }
}

async function submitPay(f) {
  const fd = new FormData(f), l = listings.find(x => x.id === payState.id), m = METHODS.find(x => x.id === payState.method);
  payState.phone = fd.get('phone') || '';
  let receipt;
  if (payState.tenancy) {   // paying monthly rent instead of reserving
    renderPay('processing'); await sleep(1400);
    const ok = await attempt(async () => {
      const p = unwrap(await sb.rpc('pay_rent_demo', { p_tenancy: payState.tenancy, p_method: m.id }));
      receipt = { kind: 'rent', ref: p.ref, amount: p.amount, methodName: m.name, moveIn: monthLabel(p.month.slice(0, 7)) };
    });
    if (!ok) return renderPay();
  } else {
    const room = payState.room != null ? l.rooms[payState.room] : null;
    if (reserveIssue(l, room)) { closeModals(); return toast(reserveIssue(l, room)); }
    payState.moveIn = fd.get('movein');
    renderPay('processing'); await sleep(1600);
    const ok = await attempt(async () => {
      const b = unwrap(await sb.rpc('reserve_room', { p_listing: l.id, p_room: room?.id ?? null, p_move_in: payState.moveIn, p_method: m.id, p_phone: payState.phone || null }));
      receipt = { ref: b.ref, amount: b.deposit + b.service_fee, balance: b.amount - b.deposit, roomName: b.room_name, methodName: m.name, moveIn: b.move_in };
    });
    if (!ok) { closeModals(); return sync(); }
  }
  renderPay('done', receipt);
  await loadData().then(() => refresh()).catch(console.error);
}

async function submitTenant(f) {
  const fd = new FormData(f), l = listings.find(x => x.id === Number(fd.get('listing')));
  if (!isOwner(l)) return;
  const rent = Number(fd.get('rent')), start = fd.get('movein').slice(0, 7), through = fd.get('through'), months = [];
  if (through && through >= start) {
    let [y, mo] = start.split('-').map(Number);
    while (`${y}-${String(mo).padStart(2, '0')}` <= through) { months.push(`${y}-${String(mo).padStart(2, '0')}`); if (++mo > 12) { mo = 1; y++; } }
  }
  let id = null;
  await attempt(async () => {
    id = unwrap(await sb.from('tenancies').insert({ listing_id: l.id, room_name: fd.get('room').trim() || null, tenant_name: fd.get('name').trim(),
      phone: fd.get('phone').trim() || null, rent, due_day: Number(fd.get('dueDay')), start_month: start + '-01' }).select('id').single()).id;
    if (months.length) unwrap(await sb.from('payments').insert(months.map(m => ({ tenancy_id: id, month: m + '-01', amount: rent, method: 'Recorded', paid_at: null }))));
  });
  if (!id) return;
  closeModals(); ownerState.tab = 'tenants'; await sync(); toast('Tenant added.');
}

async function submitManage(f) {
  const fd = new FormData(f), id = Number(f.dataset.id), l = listings.find(x => x.id === id);
  if (!isOwner(l)) return;
  const txt = k => fd.get(k).trim() || null, rooms = parseRooms(fd);
  const ok = await attempt(async () => {
    const patch = { room_type: txt('roomType'), gender_policy: txt('genderPolicy'), curfew: txt('curfew'), utilities: txt('utilities'),
      landlord_name: txt('landlordName'), contact_number: txt('contactNumber') };
    unwrap(await sb.from('listings').update(patch).eq('id', id));
    const kept = new Set(rooms.map(r => r.id)), removed = l.rooms.filter(r => !kept.has(r.id)).map(r => r.id);
    for (const r of rooms) {
      if (r.id) unwrap(await sb.from('rooms').update(roomRow(id, r)).eq('id', r.id));
      else unwrap(await sb.from('rooms').insert(roomRow(id, r)));
    }
    if (removed.length) unwrap(await sb.from('rooms').delete().in('id', removed));
    if (!rooms.length) unwrap(await sb.from('listings').update({ monthly_rate: null, available_slots: null }).eq('id', id));
  });
  await sync(); openDetails(id);
  if (ok) toast('Listing updated.');
}

/* ---------- 11. Owner dashboard ---------- */
const ownerState = { tab: 'requests', filter: 'all' };
const ym = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const monthLabel = m => new Date(m + '-01T00:00:00').toLocaleDateString('en-PH', { month: 'long', year: 'numeric' });
const monthShort = m => new Date(m + '-01T00:00:00').toLocaleDateString('en-PH', { month: 'short', year: 'numeric' });
const shortDate = d => new Date(d).toLocaleDateString('en-PH', { month: 'short', day: 'numeric' });
const ord = n => n + ((n % 100 >= 11 && n % 100 <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));

/** Which months are unpaid and past due, and what is due next. */
function tenantStatus(t) {
  const paid = new Set(t.payments.map(p => p.month)), today = new Date(); today.setHours(0, 0, 0, 0);
  const overdue = []; let next = null, [y, mo] = t.startMonth.split('-').map(Number);
  for (let i = 0; i < 240; i++) {
    const m = `${y}-${String(mo).padStart(2, '0')}`;
    if (!paid.has(m)) {
      const due = new Date(y, mo - 1, t.dueDay);
      if (due < today) overdue.push({ m, due }); else { next = { m, due }; break; }
    }
    if (++mo > 12) { mo = 1; y++; }
  }
  const days = next ? Math.round((next.due - today) / 864e5) : null;
  const late = overdue.length ? Math.round((today - overdue[0].due) / 864e5) : 0;
  return { overdue, next, days, late, owed: overdue.reduce((a, x) => a + dueFor(t, x.m), 0), state: overdue.length ? 'overdue' : (days !== null && days <= 7 ? 'soon' : 'ok') };
}
function statusLabel(s) {
  if (s.state === 'overdue') return `Overdue · ${s.overdue.length} month${s.overdue.length > 1 ? 's' : ''} · ${peso(s.owed)}`;
  if (s.state === 'soon') return s.days === 0 ? 'Due today' : `Due in ${s.days} day${s.days > 1 ? 's' : ''}`;
  return 'Paid up';
}

function setMode(mode) {
  const owner = mode === 'owner' && session?.role === 'landlord', adm = mode === 'admin' && !!session?.isAdmin;
  document.body.classList.toggle('owner-mode', owner);
  document.body.classList.toggle('admin-mode', adm);
  $('#ownerView').hidden = !owner;
  $('#adminView').hidden = !adm;
  $('#openDash').textContent = owner ? 'Find rooms' : 'Dashboard';
  $('#openAdmin').textContent = adm ? 'Find rooms' : 'Admin';
  if (owner) renderOwner();
  if (adm) { renderAdmin(); loadAdmin(); }
  if (owner || adm) window.scrollTo(0, 0); else setTimeout(() => map?.invalidateSize(), 80);
}

function renderOwner() {
  if (session?.role !== 'landlord') return;
  const mine = listings.filter(l => ownerOf(l) === session.id), ids = new Set(mine.map(l => l.id));
  const pendingB = bookings.filter(b => b.landlordId === session.id && b.status === 'pending');
  const openQ = inquiries.filter(q => ids.has(q.listingId) && q.status !== 'closed');
  const myTen = tenancies.filter(t => t.landlordId === session.id && t.status === 'active').map(t => ({ t, s: tenantStatus(t) }));
  const overdue = myTen.filter(x => x.s.state === 'overdue');
  const owed = overdue.reduce((a, x) => a + x.s.owed, 0);
  const thisMonth = ym(new Date());
  const collected = tenancies.filter(t => t.landlordId === session.id).flatMap(t => t.payments)
    .filter(p => p.paidAt && ym(new Date(p.paidAt)) === thisMonth).reduce((a, p) => a + (p.amount || 0), 0);
  const openRooms = mine.reduce((a, l) => a + (l.availableSlots > 0 ? l.availableSlots : 0), 0);
  const newCount = pendingB.length + openQ.filter(q => q.status === 'new').length;
  const tab = ownerState.tab;
  const stat = (n, label, cls = '') => `<div class="stat ${cls}"><b>${n}</b><span>${label}</span></div>`;
  const tabBtn = (id, label, n) => `<button type="button" class="${tab === id ? 'on' : ''}" data-act="otab" data-v="${id}">${label}${n ? ` <i>${n}</i>` : ''}</button>`;

  let panel = '';
  if (tab === 'requests') {
    const items = [...pendingB.map(b => ({ ts: b.createdAt, b })), ...openQ.map(q => ({ ts: q.createdAt, q }))].sort((x, y) => y.ts - x.ts);
    panel = items.length ? `<ul class="olist">${items.map(({ b, q }) => b ? `
      <li class="oc"><div class="oc-main"><div class="oc-top"><b>${esc(b.tenantName)}${studentBadge(b.student)}</b><span class="badge ok">${b.deposit ? 'Deposit paid' : 'Reserved &amp; paid'}</span></div>
        <p class="sub">${esc(b.listingName)}${b.roomName ? ' · ' + esc(b.roomName) : ''}</p>
        <p class="sub">Rent ${peso(b.amount)}/mo · via ${esc(b.methodName)} · Ref ${esc(b.ref)} · Move-in ${esc(b.moveIn)}${b.phone ? ' · ' + esc(b.phone) : ''}</p>
        ${b.deposit ? `<p class="sub">Deposit ${peso(b.deposit)} − Nook commission ${peso(b.commission)} = <b>you receive ${peso(b.deposit - b.commission)}</b>. Collect ${peso(b.amount - b.deposit)} cash on move-in.</p>` : ''}</div>
        <div class="oc-actions"><button type="button" class="btn btn-primary" data-act="accept" data-id="${b.id}" ${b.deposit && !listings.find(x => x.id === b.listingId)?.verified ? 'disabled title="Verify this property first"' : ''}>Accept</button><button type="button" class="btn btn-ghost" data-act="decline" data-id="${b.id}">Decline</button></div></li>` : `
      <li class="oc"><div class="oc-main"><div class="oc-top"><b>${esc(q.name)}${studentBadge(q.student)}</b><span class="badge ${q.status === 'new' ? 'few' : 'unk'}">${q.status === 'new' ? 'Wants to view' : 'Contacted'}</span></div>
        <p class="sub">${esc(q.listingName)} · ${shortDate(q.createdAt)}${q.date ? ' · wants to visit ' + esc(q.date) : ''}</p>
        <p class="sub">Contact: ${esc(q.reach)}</p>${q.msg ? `<p class="sub quote">“${esc(q.msg)}”</p>` : ''}</div>
        <div class="oc-actions">${q.status === 'new' ? `<button type="button" class="btn btn-primary" data-act="contacted" data-id="${q.id}">Mark contacted</button>` : ''}<button type="button" class="btn btn-ghost" data-act="dismiss" data-id="${q.id}">Dismiss</button></div></li>`).join('')}</ul>`
      : '<p class="empty">No requests yet. When someone reserves a room or asks to view one of your places, it shows up here.</p>';
  } else if (tab === 'tenants') {
    const f = ownerState.filter, order = { overdue: 0, soon: 1, ok: 2 };
    const list = myTen.filter(x => f === 'all' || x.s.state === f).sort((a, b) => order[a.s.state] - order[b.s.state]);
    const chip = (v, label) => `<button type="button" class="fchip ${f === v ? 'on' : ''}" data-act="tfilter" data-v="${v}">${label}</button>`;
    panel = `<div class="fchips">${chip('all', `All (${myTen.length})`)}${chip('overdue', `Not paid (${overdue.length})`)}${chip('soon', 'Due soon')}${chip('ok', 'Paid up')}</div>` +
      (list.length ? `<ul class="olist">${list.map(({ t, s }) => {
        const target = s.overdue[0] || s.next;
        return `<li class="oc"><div class="oc-main"><div class="oc-top"><b>${esc(t.tenantName)}</b><span class="status ${s.state}">${statusLabel(s)}</span></div>
          <p class="sub">${esc(t.listingName)}${t.roomName ? ' · ' + esc(t.roomName) : ''} · ${peso(t.rent)}/mo · due every ${ord(t.dueDay)}</p>
          ${s.state === 'overdue' ? `<p class="sub late">${s.late} day${s.late === 1 ? '' : 's'} late, since ${shortDate(s.overdue[0].due)}</p>` : ''}
          ${t.phone ? `<p class="sub">${esc(t.phone)}</p>` : ''}</div>
          <div class="oc-actions">${target ? `<button type="button" class="btn btn-primary" data-act="markpaid" data-id="${t.id}">Mark ${monthShort(target.m)} paid</button>` : ''}
          ${s.state !== 'ok' ? `<button type="button" class="btn btn-ghost" data-act="remind" data-id="${t.id}">Copy reminder</button>` : ''}
          <button type="button" class="btn btn-ghost" data-act="endtenancy" data-id="${t.id}">Move out</button></div></li>`;
      }).join('')}</ul>` : `<p class="empty">${myTen.length ? 'No tenants match this filter.' : 'No tenants yet. Accept a reservation, or tap Add tenant for someone who already rents from you.'}</p>`);
  } else {
    panel = mine.length ? `<ul class="olist">${mine.map(l => `<li class="oc"><div class="oc-main"><div class="oc-top"><b>${esc(l.name)}</b><span class="badge ${availability(l).cls}">${availability(l).label}</span></div>
      <p class="sub">${esc(l.barangay)} · ${availText(l)}${(l.rooms || []).length ? ' · ' + l.rooms.length + ' room type' + (l.rooms.length > 1 ? 's' : '') : ''}</p></div>
      <div class="oc-actions">${l.verified ? placeTag(l) : verifications.some(v => v.listing_id === l.id && v.status === 'pending') ? '<span class="vtag">In review</span>' : `<button type="button" class="btn btn-primary" data-verify="${l.id}">Verify</button>`}<button type="button" class="btn btn-ghost" data-goto="${l.id}">Manage</button></div></li>`).join('')}</ul>`
      : '<p class="empty">You have no properties yet.</p>';
    panel += '<button type="button" class="btn btn-primary" data-act="listprop">List a new property</button>';
  }

  $('#ownerBody').innerHTML = `
    ${SAFETY}
    <div class="owner-head"><div><h1>Owner dashboard</h1><p class="sub">${esc(session.name)} · ${mine.length} propert${mine.length === 1 ? 'y' : 'ies'}</p></div>
      <button type="button" class="btn btn-primary" data-act="addtenant">Add tenant</button></div>
    <div class="stats">${stat(newCount, 'New requests', newCount ? 'hot' : '')}${stat(overdue.length, overdue.length ? `Not paid · ${peso(owed)}` : 'Not paid', overdue.length ? 'bad' : '')}${stat(openRooms, 'Open rooms')}${stat(peso(collected), 'Collected this month')}</div>
    <div class="tabs" role="tablist">${tabBtn('requests', 'Rental requests', newCount)}${tabBtn('tenants', 'Tenants &amp; rent', overdue.length)}${tabBtn('props', 'My properties', 0)}</div>
    ${panel}`;
}

function openTenantForm() {
  const mine = listings.filter(l => ownerOf(l) === session.id);
  if (!mine.length) return toast('List or claim a property first.');
  $('#tenantBody').innerHTML = `<h2 id="tenantTitle">Add a current tenant</h2><p class="sub">Track rent for someone already renting from you.</p>
    <form id="tenantForm" class="stack">
      <label>Property<select name="listing">${mine.map(l => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></label>
      <label>Room (optional)<input name="room" maxlength="30" placeholder="e.g. Room 3"></label>
      <label>Tenant name<input name="name" required maxlength="60"></label>
      <label>Mobile number<input name="phone" type="tel" placeholder="09123456789"></label>
      <label>Monthly rent (₱)<input name="rent" type="number" min="500" step="50" required></label>
      <label>Rent is due on day (1–28)<input name="dueDay" type="number" min="1" max="28" value="1" required></label>
      <label>Move-in date<input name="movein" type="date" required></label>
      <label>Rent paid through (optional)<input name="through" type="month"></label>
      <button class="btn btn-primary btn-block" type="submit">Add tenant</button>
    </form>`;
  openModal($('#tenantModal'));
}

function openRentPay(tid) {
  const t = tenancies.find(x => x.id === tid);
  Object.assign(payState, { id: t.listingId, room: null, tenancy: tid, method: 'gcash', moveIn: '', phone: '' });
  renderPay(); closeModals(); openModal($('#payModal'));
}

async function ownerAction(d) {
  const A = d.act, id = Number(d.id);
  if (A === 'otab') { ownerState.tab = d.v; return renderOwner(); }
  if (A === 'tfilter') { ownerState.filter = d.v; return renderOwner(); }
  if (A === 'opendash') { closeModals(); setMode('owner'); return sync(); }
  if (A === 'payrent') return session?.role === 'tenant' ? openRentPay(id) : toast('Log in as a tenant to pay rent.');
  if (session?.role !== 'landlord') return;
  if (A === 'addtenant') return openTenantForm();
  if (A === 'listprop') return $('#openAdd').click();

  if (A === 'accept' || A === 'decline') {
    const b = bookings.find(x => x.id === id);
    if (!b || b.landlordId !== session.id) return;
    const ok = await attempt(async () => unwrap(await sb.rpc('respond_reservation', { p_reservation: id, p_accept: A === 'accept' })));
    if (ok && A === 'accept') ownerState.tab = 'tenants';
    await sync();
    if (ok) toast(A === 'accept'
      ? (b.deposit && b.deposit < b.amount ? `${b.tenantName} is now a tenant. Collect ${peso(b.amount - b.deposit)} on move-in, then mark the month paid.` : `${b.tenantName} is now a tenant. First month is paid.`)
      : (b.deposit ? `Declined. ${b.tenantName} is due a ${peso(b.deposit + b.serviceFee)} refund.` : `Declined. Please refund ${peso(b.amount)} to ${b.tenantName} directly.`));
    return;
  }
  if (A === 'contacted' || A === 'dismiss') {
    await attempt(async () => unwrap(await sb.from('inquiries').update({ status: A === 'contacted' ? 'contacted' : 'closed' }).eq('id', id)));
    return sync();
  }
  const t = tenancies.find(x => x.id === id);
  if (!t || t.landlordId !== session.id) return;
  const s = tenantStatus(t);
  if (A === 'markpaid') {
    const target = s.overdue[0] || s.next;
    if (!target) return;
    const ok = await attempt(async () => unwrap(await sb.from('payments').insert({ tenancy_id: id, month: target.m + '-01', amount: Math.max(1, dueFor(t, target.m)), method: 'Marked by landlord' })));
    await sync();
    if (ok) toast(`${monthLabel(target.m)} marked paid for ${t.tenantName}.`);
  } else if (A === 'remind') {
    const text = s.state === 'overdue'
      ? `Hi ${t.tenantName}, a friendly reminder that your rent at ${t.listingName} is overdue (${s.overdue.length} month${s.overdue.length > 1 ? 's' : ''}, ${peso(s.owed)}). Please pay as soon as you can. Thank you!`
      : `Hi ${t.tenantName}, a reminder that your rent of ${peso(dueFor(t, s.next.m))} at ${t.listingName} is due on ${shortDate(s.next.due)}. Thank you!`;
    (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(() => toast('Reminder copied. Paste it into SMS or Messenger.')).catch(() => toast(text));
  } else if (A === 'endtenancy') {
    const ok = await attempt(async () => unwrap(await sb.from('tenancies').update({ status: 'ended' }).eq('id', id)));
    await sync();
    if (ok) toast(`${t.tenantName} moved out. Remember to update your open rooms.`);
  }
}

/* ---------- 12. Trust & safety: verification, student badge, admin ---------- */
const SAFETY = '<p class="safety" role="note"><b>Stay safe.</b> Never send GCash deposits outside Nook before inspecting the room in person. Nook will never ask for your OTP.</p>';
const AUTHORITY = { permit: "Barangay Business Clearance or Mayor's Permit", utility_bill: 'Electric or water bill for this address', authorization_letter: 'Signed authorization letter (caretaker)' };
const studentBadge = yes => yes ? ' <span class="vtag ok">✓ Verified Student</span>' : '';
const placeTag = l => l.verified ? '<span class="vtag ok">✓ Verified Nook</span>' : '<span class="vtag">Pending verification</span>';
const placeBanner = l => l.verified ? `<p>${placeTag(l)}</p>`
  : '<p class="unverified" role="status"><b>Pending Verification — Visit in Person Only</b><br>Nook has not checked this landlord yet. Do not send any payment before you see the room.</p>';

/** Where this landlord's property stands, with a button to submit documents. */
function verifyStatus(l) {
  if (l.verified) return '<p class="hint">✓ Verified. Students can reserve online.</p>';
  const v = verifications.filter(x => x.listing_id === l.id).at(-1);
  if (v?.status === 'pending') return '<p class="hint reserve-note">Documents sent. Waiting for Nook to review them.</p>';
  const why = v && (v.status === 'rejected' || v.status === 'revoked') ? `<p class="form-error">Verification ${v.status === 'revoked' ? 'was removed' : 'was not approved'}${v.note ? ': ' + esc(v.note) : '.'}</p>` : '';
  return `${why}<button type="button" class="btn btn-primary btn-block" data-verify="${l.id}">Verify this property</button>
    <p class="hint">Online reservations stay off until it passes review.</p>`;
}

/* ----- Camera and documents ----- */
const cam = { stream: null }, shots = {};
function stopCam() {
  cam.stream?.getTracks().forEach(t => t.stop()); cam.stream = null;
  document.querySelectorAll('.cam video').forEach(v => { v.hidden = true; v.srcObject = null; });
  document.querySelectorAll('[data-snap]').forEach(b => b.hidden = true);
}

async function startCam(kind) {
  stopCam();
  if (!navigator.mediaDevices?.getUserMedia) return toast('The camera needs a secure (https) page. Open Nook on your phone over https.');
  try {
    cam.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: kind === 'selfie' ? 'user' : 'environment', width: { ideal: 1280 } }, audio: false });
    if ($('#verifyModal').hidden) return stopCam();
    const box = $(`.cam[data-kind="${kind}"]`), video = box.querySelector('video');
    video.srcObject = cam.stream; video.hidden = false; box.querySelector('img').hidden = true;
    await video.play();
    box.querySelector('[data-snap]').hidden = false;
  } catch (err) { console.error(err); toast('Allow camera access to take this photo.'); }
}

/** Burn a repeated watermark into a document so a leaked copy is of little use. */
function watermarkedJpeg(source, width, height) {
  const k = Math.min(1, 1600 / Math.max(width, height)), c = document.createElement('canvas');
  c.width = Math.round(width * k); c.height = Math.round(height * k);
  const g = c.getContext('2d');
  g.drawImage(source, 0, 0, c.width, c.height);
  const text = `NOOK VERIFICATION ONLY · ${today()}`, size = Math.max(14, Math.round(c.width / 28)), diag = Math.hypot(c.width, c.height);
  g.translate(c.width / 2, c.height / 2); g.rotate(-Math.PI / 6);
  g.font = `bold ${size}px sans-serif`; g.textAlign = 'center';
  g.fillStyle = 'rgba(255,255,255,.4)'; g.strokeStyle = 'rgba(0,0,0,.3)'; g.lineWidth = 1;
  const stepX = g.measureText(text).width + size * 2;
  for (let y = -diag / 2; y < diag / 2; y += size * 5)
    for (let x = -diag / 2; x < diag / 2 + stepX; x += stepX) { g.fillText(text, x, y); g.strokeText(text, x, y); }
  return new Promise((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error('Could not process that photo.')), 'image/jpeg', 0.8));
}
async function fileToDoc(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error('Use a JPG or PNG photo of the document.'); }
  return watermarkedJpeg(bmp, bmp.width, bmp.height);
}
async function uploadDoc(blob, label) {
  const path = `${session.id}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}-${label}.jpg`;
  unwrap(await sb.storage.from('verification-docs').upload(path, blob, { contentType: 'image/jpeg' }));
  return path;
}

const getPosition = () => new Promise((ok, no) => {
  if (!navigator.geolocation) return no(new Error('Location is not available on this device.'));
  navigator.geolocation.getCurrentPosition(ok, () => no(new Error('Turn on location and allow it, then retake the photo.')), { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
});

async function snap(kind) {
  const box = $(`.cam[data-kind="${kind}"]`), video = box.querySelector('video'), btn = box.querySelector('[data-snap]');
  if (!video.videoWidth) return toast('The camera is still starting.');
  btn.disabled = true;
  await attempt(async () => {
    let where = {};
    if (kind === 'live') {
      toast('Checking your location…');
      const { coords } = await getPosition(), l = listings.find(x => x.id === Number($('#verifyForm').dataset.id));
      const metres = Math.round(distKm([coords.latitude, coords.longitude], l.coordinates) * 1000), accuracy = Math.round(coords.accuracy);
      if (accuracy > 200) throw new Error('GPS is not precise enough. Step near a window and try again.');
      if (metres > 150 + Math.min(accuracy, 100)) throw new Error(`You are ${metres} m from the map pin. Take this photo at the property.`);
      where = { lat: coords.latitude, lng: coords.longitude, accuracy };
    }
    if (!cam.stream) return;
    const blob = await watermarkedJpeg(video, video.videoWidth, video.videoHeight);
    shots[kind] = { blob, ...where };
    stopCam();
    const img = box.querySelector('img'); img.src = URL.createObjectURL(blob); img.hidden = false;
    box.querySelector('[data-cam]').textContent = 'Retake';
  });
  btn.disabled = false;
}

const camHTML = (kind, label, help) => `<div class="cam" data-kind="${kind}"><b>${label}</b><p class="hint">${help}</p>
  <video playsinline muted hidden></video><img alt="${label} preview" hidden>
  <div class="oc-actions"><button type="button" class="btn btn-ghost" data-cam="${kind}">Open camera</button><button type="button" class="btn btn-primary" data-snap="${kind}" hidden>Capture</button></div></div>`;

function openVerify(id) {
  const l = listings.find(x => x.id === id);
  if (!l || !isOwner(l)) return;
  delete shots.selfie; delete shots.live;
  $('#verifyBody').innerHTML = `<h2 id="verifyTitle">Verify ${esc(l.name)}</h2>
    <p class="sub">Only Nook admins can see these. Tenants never do.</p>
    <form id="verifyForm" class="stack" data-id="${l.id}">
      <label>1. Valid government ID<input name="gov" type="file" accept="image/*" required></label>
      ${camHTML('selfie', '2. Selfie holding that ID', 'Your face and the ID must both be clear.')}
      <label>3. Proof of property authority<select name="type">${Object.entries(AUTHORITY).map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select></label>
      <label>Photo of that document<input name="proof" type="file" accept="image/*" required></label>
      ${camHTML('live', '4. Live photo inside the property', 'Take this while you are at the property. Your GPS location is recorded.')}
      <label class="chk"><input type="checkbox" required><span>I agree that Nook may keep and review these documents and my location to verify this property.</span></label>
      <button class="btn btn-primary btn-block" type="submit">Send for review</button>
    </form>`;
  closeModals(); openModal($('#verifyModal'));
}

async function submitVerification(f) {
  if (!shots.selfie) return toast('Take your selfie with the ID.');
  if (!shots.live) return toast('Take the live photo at the property.');
  const fd = new FormData(f), id = Number(f.dataset.id);
  toast('Uploading documents…');
  const ok = await attempt(async () => {
    const gov = await fileToDoc(fd.get('gov')), proof = await fileToDoc(fd.get('proof'));
    unwrap(await sb.rpc('submit_verification', { p_listing: id, p_id_path: await uploadDoc(gov, 'id'),
      p_selfie_path: await uploadDoc(shots.selfie.blob, 'selfie'), p_authority_path: await uploadDoc(proof, 'authority'),
      p_authority_type: fd.get('type'), p_live_path: await uploadDoc(shots.live.blob, 'live'),
      p_lat: shots.live.lat, p_lng: shots.live.lng, p_accuracy: shots.live.accuracy }));
  });
  if (!ok) return;
  closeModals(); await sync(); toast('Sent. You will see the result here after review.');
}

/* ----- Student badge ----- */
function studentHTML() {
  if (session.studentVerified) return `<p>${studentBadge(true)}</p>`;
  const v = studentChecks.at(-1);
  if (v?.status === 'pending') return '<p class="hint reserve-note">Your school ID is waiting for review.</p>';
  return `<h4>Get the Verified Student badge</h4>
    ${v?.status === 'rejected' ? `<p class="form-error">Your ID was not approved${v.note ? ': ' + esc(v.note) : '.'}</p>` : ''}
    <p class="hint">Upload your school ID, or sign up with a .edu.ph email and confirm it. Only Nook admins can see the ID.</p>
    <form id="studentForm" class="stack"><label>School ID photo<input name="sid" type="file" accept="image/*" required></label>
      <button class="btn btn-ghost btn-block" type="submit">Send school ID</button></form>`;
}
async function submitStudent(f) {
  const ok = await attempt(async () => {
    const path = await uploadDoc(await fileToDoc(new FormData(f).get('sid')), 'school-id');
    unwrap(await sb.rpc('submit_student_id', { p_id_path: path }));
  });
  if (!ok) return;
  await sync(); toast('School ID sent for review.');
}

/* ----- Admin panel ----- */
const admin = { tab: 'landlords', data: null, seen: new Set() };
async function loadAdmin() {
  await attempt(async () => { admin.data = unwrap(await sb.rpc('admin_dashboard')); });
  renderAdmin();
}
function renderAdmin() {
  if (!session?.isAdmin) return;
  const d = admin.data, box = $('#adminBody');
  if (!d) { box.innerHTML = '<p class="empty">Loading…</p>'; return; }
  const total = d.earnings.reduce((a, e) => a + Number(e.total_before_gateway_fees), 0);
  const demo = d.earnings.some(e => e.is_demo);
  const stat = (n, label, hot) => `<div class="stat ${hot ? 'hot' : ''}"><b>${n}</b><span>${label}</span></div>`;
  const tab = (id, label, n) => `<button type="button" class="${admin.tab === id ? 'on' : ''}" data-admin="tab" data-v="${id}">${label}${n ? ` <i>${n}</i>` : ''}</button>`;
  const when = s => new Date(s).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' });
  const map = (lat, lng, text) => `<a href="https://www.google.com/maps?q=${Number(lat)},${Number(lng)}" target="_blank" rel="noopener">${text} ↗</a>`;
  const review = (kind, id) => {
    const seen = admin.seen.has(kind + id);
    return `<label class="note-field">Reason if rejecting<input id="note-${kind}${id}" maxlength="300"></label>
      <div class="oc-actions"><button type="button" class="btn btn-ghost" data-admin="docs" data-kind="${kind}" data-id="${id}">View documents</button>
      <button type="button" class="btn btn-primary" data-admin="approve" data-kind="${kind}" data-id="${id}" ${seen ? '' : 'disabled title="View the documents first"'}>Approve</button>
      <button type="button" class="btn btn-ghost" data-admin="reject" data-kind="${kind}" data-id="${id}">Reject</button></div>`;
  };
  const list = (rows, empty) => rows.length ? `<ul class="olist">${rows.join('')}</ul>` : `<p class="empty">${empty}</p>`;
  const panels = {
    landlords: () => list(d.landlords.map(v => `<li class="oc"><div class="oc-main"><div class="oc-top"><b>${esc(v.listing)}</b><span class="sub">${when(v.created_at)}</span></div>
      <p class="sub">${esc(v.full_name)} · ${esc(v.email)} · ${esc(v.barangay)}</p>
      <p class="sub">Proof: ${esc(AUTHORITY[v.authority_type])}</p>
      <p class="sub">Live photo ${v.distance_m} m from the pin (GPS ±${v.accuracy_m} m) · ${map(v.lat, v.lng, 'Pin')} · ${map(v.live_lat, v.live_lng, 'Photo location')}</p></div>
      ${review('landlord', v.id)}</li>`), 'No landlord documents waiting.'),
    students: () => list(d.students.map(v => `<li class="oc"><div class="oc-main"><div class="oc-top"><b>${esc(v.full_name)}</b><span class="sub">${when(v.created_at)}</span></div>
      <p class="sub">${esc(v.email)}</p></div>${review('student', v.id)}</li>`), 'No school IDs waiting.'),
    claims: () => list(d.claims.map(c => `<li class="oc"><div class="oc-main"><div class="oc-top"><b>${esc(c.listing)}</b><span class="sub">${when(c.created_at)}</span></div>
      <p class="sub">Claimed by ${esc(c.full_name)} · ${esc(c.email)}</p>
      <p class="sub">${esc(c.barangay)} · ${c.contact_number ? 'Call the listed number to confirm: ' + esc(c.contact_number) : 'No listed number'}</p></div>
      <div class="oc-actions"><button type="button" class="btn btn-primary" data-admin="claim-yes" data-id="${c.id}">Approve</button><button type="button" class="btn btn-ghost" data-admin="claim-no" data-id="${c.id}">Reject</button></div></li>`), 'No claims waiting.'),
    listings: () => list(d.listings.map(l => `<li class="oc"><div class="oc-main"><div class="oc-top"><b>${esc(l.name)}</b>${placeTag({ verified: !!l.verified_at })}</div>
      <p class="sub">${esc(l.full_name)} · ${esc(l.email)} · ${esc(l.barangay)}</p></div>
      ${l.verified_at ? `<div class="oc-actions"><button type="button" class="btn btn-ghost" data-admin="revoke" data-id="${l.id}">Remove verification</button></div>` : ''}</li>`), 'No listing has an owner yet.'),
    earnings: () => list(d.earnings.map(e => `<li class="oc"><div class="oc-main"><div class="oc-top"><b>${monthLabel(e.month.slice(0, 7))}${e.is_demo ? ' (demo)' : ''}</b><b>${peso(e.total_before_gateway_fees)}</b></div>
      <p class="sub">${e.bookings} booking${e.bookings > 1 ? 's' : ''} · student fees ${peso(e.student_fees)} · commission ${peso(e.landlord_commission)} · before gateway fees</p></div></li>`), 'No earnings yet. They appear when a landlord accepts a booking.')
  };
  box.innerHTML = `<div class="owner-head"><div><h1>Admin panel</h1><p class="sub">Review before anyone can take payments.</p></div>
      <button type="button" class="btn btn-ghost" data-admin="reload">Refresh</button></div>
    <div class="stats">${stat(d.landlords.length, 'Landlords to review', d.landlords.length)}${stat(d.students.length, 'School IDs to review', d.students.length)}${stat(d.claims.length, 'Claims to review', d.claims.length)}${stat(peso(total), demo ? 'Demo earnings' : 'Earnings')}</div>
    <div class="tabs" role="tablist">${tab('landlords', 'Landlords', d.landlords.length)}${tab('students', 'Students', d.students.length)}${tab('claims', 'Claims', d.claims.length)}${tab('listings', 'Listings')}${tab('earnings', 'Earnings')}</div>
    ${panels[admin.tab]()}`;
}

async function viewDocs(kind, id) {
  const v = admin.data[kind + 's'].find(x => x.id === id);
  const docs = kind === 'student' ? [['School ID', v.id_path]]
    : [['Government ID', v.id_path], ['Selfie holding the ID', v.selfie_path], [AUTHORITY[v.authority_type], v.authority_path], ['Live photo at the property', v.live_path]];
  await attempt(async () => {
    const urls = [];
    for (const [, path] of docs) urls.push(unwrap(await sb.storage.from('verification-docs').createSignedUrl(path, 120)).signedUrl);
    $('#docsBody').innerHTML = `<h2 id="docsTitle">${esc(v.listing || v.full_name)}</h2><p class="sub">Private. Do not save or share these.</p>
      ${docs.map(([label], i) => `<h4>${esc(label)}</h4><img class="doc" src="${esc(urls[i])}" alt="${esc(label)}">`).join('')}`;
    openModal($('#docsModal'));
    admin.seen.add(kind + id);
    const note = $(`#note-${kind}${id}`).value; renderAdmin(); $(`#note-${kind}${id}`).value = note;
  });
}

async function adminAction(btn) {
  const { admin: act, kind, v } = btn.dataset, id = Number(btn.dataset.id);
  if (!session?.isAdmin) return;
  if (act === 'tab') { admin.tab = v; return renderAdmin(); }
  if (act === 'reload') return loadAdmin();
  if (act === 'docs') return viewDocs(kind, id);
  if (act === 'revoke' && !btn.dataset.sure) { btn.dataset.sure = '1'; btn.textContent = 'Tap again to remove'; return; }
  btn.disabled = true;
  const note = (kind && $(`#note-${kind}${id}`)?.value.trim()) || null, yes = act === 'approve' || act === 'claim-yes';
  const [fn, args] = act === 'revoke' ? ['admin_revoke_listing', { p_listing: id }]
    : act.startsWith('claim') ? ['admin_review_claim', { p_claim: id, p_approve: yes }]
    : [kind === 'student' ? 'admin_review_student' : 'admin_review_verification', { p_id: id, p_approve: yes, p_note: note }];
  const ok = await attempt(async () => unwrap(await sb.rpc(fn, args)));
  await loadAdmin(); await sync();
  if (ok) toast(act === 'revoke' ? 'Verification removed.' : yes ? 'Approved.' : 'Rejected.');
}

function bindTrust() {
  document.addEventListener('click', e => {
    const t = e.target.closest('[data-verify],[data-cam],[data-snap],[data-admin],[data-openadmin]');
    if (!t) return;
    const d = t.dataset;
    if (d.verify) openVerify(Number(d.verify));
    else if (d.cam) startCam(d.cam);
    else if (d.snap) snap(d.snap);
    else if (d.openadmin !== undefined) { closeModals(); setMode('admin'); }
    else adminAction(t);
  });
  $('#openAdmin').addEventListener('click', () => setMode(document.body.classList.contains('admin-mode') ? 'finder' : 'admin'));
}

/* ---------- 9. Init & global events ---------- */
function setView(view) {
  document.body.classList.toggle('view-map', view === 'map');
  document.body.classList.toggle('view-list', view === 'list');
  document.querySelectorAll('.view-toggle button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'map') setTimeout(() => map?.invalidateSize(), 50);
}

/** Keep the split view exactly as tall as the space below the sticky bars. */
function measureBars() {
  document.documentElement.style.setProperty('--filters-raw', $('.filters').offsetHeight + 'px');
  map?.invalidateSize();
}

/** Hide the filter bar while scrolling down, bring it back on scroll up. */
function initAutoHideFilters() {
  const bar = $('.filters'), fab = $('#showFilters'), pane = $('.list-pane');
  let last = 0, lockUntil = 0, hidden = false;
  const set = h => {
    if (h === hidden) return;
    hidden = h;
    lockUntil = Date.now() + 400;           // ignore scroll jitter caused by the layout change
    bar.classList.toggle('collapsed', h);
    document.body.classList.toggle('filters-hidden', h);
    fab.hidden = !h;
    setTimeout(() => map?.invalidateSize(), 320);
  };
  const onScroll = y => {
    if (Date.now() < lockUntil) { last = y; return; }
    if (y <= 10) set(false);
    else if (y - last > 8 && y > 90) set(true);
    else if (last - y > 8) set(false);
    last = y;
  };
  window.addEventListener('scroll', () => onScroll(window.scrollY), { passive: true });   // phones
  pane.addEventListener('scroll', () => onScroll(pane.scrollTop), { passive: true });     // desktop split view
  fab.addEventListener('click', () => set(false));
  bar.addEventListener('focusin', () => set(false));
}

document.addEventListener('DOMContentLoaded', async () => {
  initMap();
  bindFilters();
  refresh();
  measureBars();
  window.addEventListener('resize', measureBars);
  initAutoHideFilters();
  bindAccounts();
  bindTrust();
  $('#pickLocate').addEventListener('click', locateMe);
  updateHeader();

  // Card click/hover -> select + pan map; click also opens details
  const cards = $('#cards');
  cards.addEventListener('click', e => { const c = e.target.closest('.card'); if (c) { const id = Number(c.dataset.id); selectListing(id); openDetails(id); } });
  cards.addEventListener('keydown', e => { if (e.key === 'Enter') e.target.closest('.card')?.click(); });
  cards.addEventListener('mouseover', e => {
    const c = e.target.closest('.card');
    if (c && isDesktop() && Number(c.dataset.id) !== state.activeId) selectListing(Number(c.dataset.id));
  });

  // Popup "View details" button (rendered by Leaflet, so delegate from document)
  document.addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) openDetails(Number(b.dataset.open)); });

  // Mobile list/map toggle
  document.querySelectorAll('.view-toggle button').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));

  // Modals
  $('#openAdd').addEventListener('click', () => requireAuth('landlord', () => {
    const f = $('#addForm'); if (!f.landlordName.value) f.landlordName.value = session.name;
    openModal($('#addModal'));
    initPicker();
    if (!$('#addRooms').children.length) renderAddRooms();
  }));
  document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m || e.target.hasAttribute('data-close')) closeModals(); }));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeModals(); });
  $('#addForm').addEventListener('submit', handleAddListing);
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-avail]');
    if (!b) return;
    const id = Number(b.closest('[data-id]').dataset.id), l = listings.find(x => x.id === id);
    if (!isOwner(l)) return;
    const cur = l.availableSlots;
    if (b.dataset.avail === 'inc') l.availableSlots = (cur ?? 0) + 1;
    if (b.dataset.avail === 'dec') l.availableSlots = Math.max(0, (cur ?? 1) - 1);
    if (b.dataset.avail === 'full') l.availableSlots = 0;
    refresh(); redrawDetails(id);
    saveQuietly(sb.from('listings').update({ available_slots: l.availableSlots }).eq('id', id).select('id'), id);
    toast(l.availableSlots === 0 ? `${l.name} marked full.` : `${l.name}: ${availText(l).toLowerCase()}.`);
  });
  document.addEventListener('change', async e => {
    if (e.target.id !== 'photoInput' || !e.target.files.length) return;
    const id = Number(e.target.dataset.id), l = listings.find(x => x.id === id);
    if (!isOwner(l)) return;
    toast('Uploading photos…');
    const ok = await attempt(async () => {
      const photos = await uploadPhotos(e.target.files);
      unwrap(await sb.from('listings').update({ photos, photo_credit: null }).eq('id', id));
    });
    if (!ok) return;
    await sync(); openDetails(id);
    toast('Photos added to ' + l.name);
  });
  document.addEventListener('submit', async e => {
    const f = e.target;
    if (f.id !== 'inquiryForm') return;
    e.preventDefault();
    if (f.dataset.busy) return;
    f.dataset.busy = '1';
    const l = listings.find(x => x.id === Number(f.dataset.id)), q = new FormData(f);
    const ok = await attempt(async () => unwrap(await sb.from('inquiries').insert({ listing_id: l.id, name: q.get('who').trim(),
      reach: q.get('reach').trim(), view_date: q.get('date') || null, message: (q.get('msg') || '').trim() || null })));
    delete f.dataset.busy;
    if (!ok) return;
    closeModals();
    toast(ownerOf(l) ? `Inquiry sent to ${l.landlordName || 'the landlord'}. Expect a reply soon.` : `Saved. This landlord isn't on Nook yet, so please also call ${l.contactNumber || 'them'}.`);
  });

  // Load from the database, restoring a saved login if there is one
  if (!sb) { $('#count').textContent = ''; $('#cards').innerHTML = '<div class="empty">Could not connect. Check your internet connection and reload.</div>'; return; }
  $('#count').textContent = 'Loading places…';
  $('#cards').innerHTML = '';
  try {
    const saved = unwrap(await sb.auth.getSession()).session;
    if (saved) { session = await loadSession(saved.user); updateHeader(); }
  } catch (err) { console.error(err); }
  sb.auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT' && session) setTimeout(clearSession, 0); });
  if (!await sync()) { $('#count').textContent = ''; $('#cards').innerHTML = '<div class="empty">Could not load places. Check your internet connection and reload.</div>'; }
});
