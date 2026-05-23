// ─── Formato ─────────────────────────────────────────────────────────────────
const MXN = new Intl.NumberFormat("es-MX", { style:"currency", currency:"MXN", minimumFractionDigits:2 });
const fmtM = v => MXN.format(v ?? 0);
const fmtP = v => `${(v ?? 0).toFixed(2)}%`;
const fmtN = v => (v ?? 0).toLocaleString("es-MX");

const CAT_LABELS = { normal:"Mov. <6m", lento:"Lento 6-12m", obsoleto:"Obsoleto >12m" };
const CAT_COLORS = { normal:"#059669", lento:"#d97706", obsoleto:"#dc2626" };
const CAT_BG     = { normal:"#d1fae5", lento:"#fef3c7", obsoleto:"#fee2e2" };

const ALM_GENERAL    = new Set([1]);
const ALM_MAQUINARIA = new Set([200, 368, 378]);

function _esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
}

// ─── Estado global ────────────────────────────────────────────────────────────
let semanas         = [];
let ccsActivos      = [];       // para el modal nueva semana
let semanaActual    = null;     // objeto semana en vista detalle
let detalleData     = null;     // respuesta /api/semanas/<sid>
let detalleAlmSel   = null;     // almacen seleccionado en filtros detalle
let detalleCCSel    = null;     // CC seleccionado en filtros detalle
let detalleTipoSel  = "general";// tipo (general/maquinaria/obras)
let detalleCatSel   = null;     // null=todas las categorías
let detalleChart    = null;
let top20Chart      = null;
let eliminarSemanaId = null;
let insumosFiltrados = [];   // para exportar Excel
let insumoBusqueda   = "";
let insumoOrden      = { campo: null, dir: 1 };

// ─── Utils ────────────────────────────────────────────────────────────────────
function toast(msg, tipo = "success") {
  const el = document.getElementById("toastMsg");
  el.className = `toast text-white border-0 bg-${tipo==="error"?"danger":tipo==="warn"?"warning":"success"}`;
  document.getElementById("toastBody").textContent = msg;
  bootstrap.Toast.getOrCreateInstance(el, { delay: 4000 }).show();
}

async function api(url, opts = {}) {
  const r = await fetch(url, { headers:{"Content-Type":"application/json"}, ...opts });
  let d;
  try { d = await r.json(); }
  catch { throw new Error(`Error del servidor (${r.status})`); }
  if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
  return d;
}

function spinner(id, show) {
  const el = document.getElementById(id);
  if (el) el.style.display = show ? "flex" : "none";
}

function esSemanaEditable(s) {
  const hoy = new Date().toISOString().slice(0, 10);
  return hoy <= s.fecha_fin;
}

// ─── Init ─────────────────────────────────────────────────────────────────────
document.addEventListener("DOMContentLoaded", async () => {
  actualizarLabelCache();
  inicializarFechasSemana();
  await cargarSemanas();
});

function inicializarFechasSemana() {
  const hoy    = new Date();
  const lunes  = new Date(hoy); lunes.setDate(hoy.getDate() - ((hoy.getDay()+6)%7));
  const dom    = new Date(lunes); dom.setDate(lunes.getDate()+6);
  const numSem = Math.ceil(((hoy - new Date(hoy.getFullYear(),0,1))/86400000
                 + new Date(hoy.getFullYear(),0,1).getDay()+1)/7);
  document.getElementById("inpNumSemana").value = numSem;
  document.getElementById("inpFechaIni").value  = lunes.toISOString().slice(0,10);
  document.getElementById("inpFechaFin").value  = dom.toISOString().slice(0,10);
}

// ─── Cache label ──────────────────────────────────────────────────────────────
async function actualizarLabelCache() {
  try {
    const info = await api("/api/cache/info");
    const ts   = info["inventario_general"] || info["ccs_activos"];
    document.getElementById("lblCache").textContent = ts ? `EK: ${ts}` : "Sin datos de EK";
  } catch {}
}

// ─── Refrescar datos ─────────────────────────────────────────────────────────
async function refrescarDatos() {
  const btn = document.getElementById("btnRefrescar");
  spinner("overlayRefrescar", true);
  btn.disabled = true;
  try {
    const r = await api("/api/cache/refrescar", { method:"POST" });
    toast(r.mensaje);
    await actualizarLabelCache();
    // Recargar obras del modal si está abierto
    ccsActivos = await api("/api/almacenes/activos");
    renderObrasModal();
  } catch (e) {
    toast(e.message, "error");
  } finally {
    spinner("overlayRefrescar", false);
    btn.disabled = false;
  }
}

// ─── Lista de Semanas ─────────────────────────────────────────────────────────
async function cargarSemanas() {
  try {
    semanas = await api("/api/semanas");
    renderListaSemanas();
  } catch (e) {
    document.getElementById("listaSemanas").innerHTML =
      `<div class="alert alert-warning small">${e.message}</div>`;
  }
}

// ── Helpers de semana (usados en lista y en modal resumen) ────────────────────
const _pS  = (v, t) => t > 0 ? `${(v / t * 100).toFixed(1)}%` : "—";
const _kpi = (label, value, pct = null, pctCls = "text-muted", extra = "") => `
  <div class="eks-kpi">
    <div class="eks-kpi-label">${label}</div>
    <div class="eks-kpi-value">${fmtM(value)}</div>
    ${pct !== null ? `<div class="eks-kpi-pct ${pctCls}">${pct}</div>` : ""}
    ${extra}
  </div>`;
const _sec = (colorVar, icono, titulo, cuerpo, pie = "") => `
  <div class="eks-sec" style="--sec-color:${colorVar}">
    <div class="eks-sec-titulo"><i class="bi ${icono} me-1"></i>${titulo}</div>
    <div class="eks-sec-kpis">${cuerpo}</div>
    ${pie ? `<div class="eks-sec-pie">${pie}</div>` : ""}
  </div>`;

function buildSemSecciones(s) {
  const secciones = [];
  if (s.general) {
    const g = s.general, t = g.total || 0;
    secciones.push(_sec("#2563eb", "bi-building", "Almacén General",
      _kpi("MOV. &lt;6M",      g.mov_normal, _pS(g.mov_normal, t), "text-success") +
      _kpi("LENTO 6-12M",      g.lento,      _pS(g.lento, t),      "text-warning") +
      _kpi("OBSOLETO &gt;12M", g.obsoleto,   _pS(g.obsoleto, t),   "text-danger") +
      (g.sobrante ? _kpi("SOBRANTE OBRA", g.sobrante, null, "", `<div class="eks-kpi-badge">EK</div>`) : ""),
      `Total inventario: <strong>${fmtM(t)}</strong>`));
  }
  if (s.maquinaria) {
    const m = s.maquinaria, t = m.total || 0;
    secciones.push(_sec("#059669", "bi-gear", "Maquinaria / Refacciones",
      _kpi("MOV. &lt;6M",      m.mov_normal, _pS(m.mov_normal, t), "text-success") +
      _kpi("LENTO 6-12M",      m.lento,      _pS(m.lento, t),      "text-warning") +
      _kpi("OBSOLETO &gt;12M", m.obsoleto,   _pS(m.obsoleto, t),   "text-danger"),
      `Total inventario: <strong>${fmtM(t)}</strong>`));
  }
  if (s.obras_resumen) {
    const ob  = s.obras_resumen;
    const ekt = ob.ek_total    || 0;
    const eka = ob.ek_auditado || 0;
    const fis = ob.fisico      || 0;
    const dif = fis - eka;
    const pctMonto = eka > 0 ? (fis / eka * 100).toFixed(1) : "0.0";
    const pctDif   = eka > 0 ? (Math.abs(dif) / eka * 100).toFixed(1) : "0.0";
    const difCls   = dif < 0 ? "text-danger" : dif > 0 ? "text-success" : "text-muted";
    const _cnt = (lbl, val, sub = "") => `
      <div class="eks-kpi">
        <div class="eks-kpi-label">${lbl}</div>
        <div class="eks-kpi-value" style="font-size:1.2rem;font-weight:700">${val}</div>
        ${sub ? `<div class="eks-kpi-pct text-muted">${sub}</div>` : ""}
      </div>`;
    const kpis =
      _cnt("N° TOTAL ALM",   ob.n_alm) +
      _cnt("AUDITADOS",      `${ob.n_auditados}`, `${ob.pct_alm}%`) +
      _kpi("$ EK TOTAL",     ekt, null) +
      _kpi("$ EK AUDITADO",  eka, null) +
      _kpi("$ INV. FÍSICO",  fis, `${pctMonto}% cob.`) +
      `<div class="eks-kpi">
        <div class="eks-kpi-label">$ DIFERENCIA</div>
        <div class="eks-kpi-value ${difCls}">${fmtM(Math.abs(dif))}</div>
        <div class="eks-kpi-pct ${difCls}">${dif < 0 ? "−" : dif > 0 ? "+" : ""}${pctDif}%${dif < 0 ? " ⚠" : ""}</div>
      </div>`;
    secciones.push(_sec("#d97706", "bi-hammer", "Obras", kpis));
  }
  return secciones;
}

function renderListaSemanas() {
  const el = document.getElementById("listaSemanas");
  if (!semanas.length) {
    el.innerHTML = `
      <div class="text-center py-5 text-muted">
        <i class="bi bi-calendar-x display-6 d-block mb-2"></i>
        <p>No hay semanas registradas.</p>
        <button class="btn btn-success btn-sm" onclick="abrirModalNuevaSemana()">
          <i class="bi bi-plus-circle me-1"></i>Crear primera semana
        </button>
      </div>`;
    return;
  }

  const cards = semanas.map(s => {
    const movNormal   = (s.general?.mov_normal || 0) + (s.maquinaria?.mov_normal || 0) + (s.obras_resumen?.mov_normal || 0);
    const lento       = (s.general?.lento      || 0) + (s.maquinaria?.lento      || 0) + (s.obras_resumen?.lento      || 0);
    const obsoleto    = (s.general?.obsoleto   || 0) + (s.maquinaria?.obsoleto   || 0) + (s.obras_resumen?.obsoleto   || 0);
    const totalGlobal = (s.general?.total      || 0) + (s.maquinaria?.total      || 0) + (s.obras_resumen?.ek_total   || 0);
    const hayAgr      = s.general || s.maquinaria || s.obras_resumen;

    const aggHtml = hayAgr ? `
      <div class="d-flex gap-3 flex-wrap align-items-start">
        <div class="eks-agg-item" style="padding-right:12px;border-right:1px solid #dee2e6">
          <div class="eks-agg-label">Total inventario</div>
          <div class="eks-agg-val" style="font-size:.9rem">${fmtM(totalGlobal)}</div>
        </div>
        <div class="eks-agg-item">
          <div class="eks-agg-label">Mov. &lt;6m</div>
          <div class="eks-agg-val text-success">${fmtM(movNormal)}</div>
        </div>
        <div class="eks-agg-item">
          <div class="eks-agg-label">Lento 6-12m</div>
          <div class="eks-agg-val text-warning">${fmtM(lento)}</div>
        </div>
        <div class="eks-agg-item">
          <div class="eks-agg-label">Obsoleto &gt;12m</div>
          <div class="eks-agg-val text-danger">${fmtM(obsoleto)}</div>
        </div>
      </div>` : "";

    return `
      <div class="eks-card eks-card--row" onclick="abrirResumenSemana(${s.id})">
        <div class="eks-card-header">
          <div class="eks-card-id">
            <div class="eks-semana-num">Semana ${s.numero_semana}</div>
            <div class="eks-semana-per">${s.fecha_inicio} — ${s.fecha_fin}</div>
          </div>
          ${aggHtml}
          <div class="eks-card-meta ms-auto">
            <i class="bi bi-person me-1 opacity-50"></i>${s.usuario}
            <span class="opacity-50 mx-1">·</span>
            <i class="bi bi-clock me-1 opacity-50"></i>${(s.fecha_apertura||"").slice(0,10)}
          </div>
          <div class="d-flex gap-1" onclick="event.stopPropagation()">
            ${esSemanaEditable(s) ? `
            <button class="btn btn-outline-primary btn-sm" title="Modificar almacenes"
                    onclick="abrirModalModificarSemana(${s.id})">
              <i class="bi bi-pencil"></i>
            </button>` : ""}
            <button class="btn btn-outline-danger btn-sm"
                    onclick="pedirEliminarSemana(${s.id},'Semana ${s.numero_semana}')">
              <i class="bi bi-trash3"></i>
            </button>
          </div>
          <i class="bi bi-chevron-right text-muted" style="font-size:.85rem;flex-shrink:0"></i>
        </div>
      </div>`;
  }).join("");

  el.innerHTML = `<div class="d-flex flex-column gap-2">${cards}</div>`;
}

function abrirResumenSemana(sid) {
  const s = semanas.find(x => x.id === sid);
  if (!s) return;

  document.getElementById("resumenSemTitulo").textContent  = `Semana ${s.numero_semana}`;
  document.getElementById("resumenSemPeriodo").textContent = `${s.fecha_inicio} — ${s.fecha_fin}  ·  ${s.usuario}`;

  const secciones = buildSemSecciones(s);
  document.getElementById("resumenSemBody").innerHTML = secciones.length
    ? `<div class="eks-secciones">${secciones.join("")}</div>`
    : `<p class="text-muted text-center py-4">Sin datos de inventario.</p>`;

  document.getElementById("btnResumenDetalle").onclick = () => {
    bootstrap.Modal.getInstance(document.getElementById("modalResumenSemana"))?.hide();
    abrirDetalleSemana(sid);
  };

  new bootstrap.Modal(document.getElementById("modalResumenSemana")).show();
}

// ─── Modal Nueva Semana ───────────────────────────────────────────────────────
async function abrirModalNuevaSemana() {
  document.getElementById("errModalNuevaSemana").style.display = "none";
  inicializarFechasSemana();
  try {
    ccsActivos = await api("/api/almacenes/activos");
    renderObrasModal();
  } catch {
    renderObrasModal();
  }
  new bootstrap.Modal(document.getElementById("modalNuevaSemana")).show();
}

function renderObrasModal() {
  const el = document.getElementById("listaObrasModal");
  // Deduplicar por almacen, excluir General y Maquinaria
  const visto = {};
  for (const item of ccsActivos) {
    const a = item.almacen;
    if (!ALM_GENERAL.has(a) && !ALM_MAQUINARIA.has(a) && !visto[a]) {
      visto[a] = item;
    }
  }
  const alms = Object.values(visto).sort((a,b) =>
    a.alm_desc.localeCompare(b.alm_desc, "es"));

  if (!alms.length) {
    el.innerHTML = `<div class="text-muted small text-center py-3">
      <i class="bi bi-info-circle me-1"></i>Actualiza datos de EK para ver obras disponibles.</div>`;
    return;
  }

  const regClase = r => r === 1 ? "badge-region-1" : r === 2 ? "badge-region-2" : "badge-region-0";
  el.innerHTML = alms.map(a => `
    <div class="form-check obra-modal-item">
      <input class="form-check-input chk-sel-alm chk-obra" type="checkbox"
             id="chkObra_${a.almacen}" value="${a.almacen}">
      <label class="form-check-label small" for="chkObra_${a.almacen}" style="white-space:nowrap">
        [${a.almacen}] ${_esc(a.alm_desc)}
        <span class="badge ${regClase(a.num_region)} ms-1" style="font-size:.6rem">${a.region}</span>
      </label>
    </div>`).join("");
}

function filtrarObrasModal(q) {
  const lq = q.toLowerCase();
  document.querySelectorAll("#listaObrasModal .obra-modal-item").forEach(el => {
    el.style.display = el.textContent.toLowerCase().includes(lq) ? "" : "none";
  });
  document.getElementById("chkObrasAll").indeterminate = true;
}

function toggleObrasAll(checked) {
  document.querySelectorAll("#listaObrasModal .chk-obra").forEach(cb => {
    if (cb.closest(".obra-modal-item").style.display !== "none") cb.checked = checked;
  });
}

async function confirmarNuevaSemana() {
  const num  = document.getElementById("inpNumSemana").value;
  const ini  = document.getElementById("inpFechaIni").value;
  const fin  = document.getElementById("inpFechaFin").value;
  const user = document.getElementById("inpUsuario").value;
  const errEl = document.getElementById("errModalNuevaSemana");
  errEl.style.display = "none";

  if (!num || !ini || !fin) {
    errEl.textContent = "Completa semana, inicio y fin.";
    errEl.style.display = ""; return;
  }

  const alms = [...document.querySelectorAll(".chk-sel-alm:checked")].map(cb => +cb.value);
  if (!alms.length) {
    errEl.textContent = "Selecciona al menos un almacén.";
    errEl.style.display = ""; return;
  }

  const btn = document.getElementById("btnCrearSemana");
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>Capturando…`;
  spinner("overlayCaptura", true);

  try {
    const r = await api("/api/semanas", {
      method: "POST",
      body: JSON.stringify({
        numero_semana: +num, fecha_inicio: ini, fecha_fin: fin,
        usuario: user, almacenes_sel: alms,
      }),
    });
    bootstrap.Modal.getInstance(document.getElementById("modalNuevaSemana")).hide();
    toast(`Semana ${num} creada · ${r.n_insumos.toLocaleString()} insumos capturados`);
    await cargarSemanas();
  } catch (e) {
    errEl.textContent = e.message;
    errEl.style.display = "";
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="bi bi-cloud-download me-1"></i>Capturar y crear semana`;
    spinner("overlayCaptura", false);
  }
}

// ─── Detalle de Semana ────────────────────────────────────────────────────────
async function abrirDetalleSemana(sid) {
  semanaActual = semanas.find(s => s.id === sid);
  if (!semanaActual) return;

  document.getElementById("secLista").style.display = "none";
  document.getElementById("secDetalle").style.display = "";

  document.getElementById("tituloDetalle").textContent =
    `Semana ${semanaActual.numero_semana}`;
  document.getElementById("periodoDetalle").textContent =
    `${semanaActual.fecha_inicio} — ${semanaActual.fecha_fin}`;
  document.getElementById("btnEliminarDetalle").onclick = () =>
    pedirEliminarSemana(sid, `Semana ${semanaActual.numero_semana}`);

  const btnMod = document.getElementById("btnModificarDetalle");
  if (esSemanaEditable(semanaActual)) {
    btnMod.style.display = "";
    btnMod.onclick = () => abrirModalModificarSemana(sid);
  } else {
    btnMod.style.display = "none";
  }

  // Limpiar estado
  detalleAlmSel  = null;
  detalleCCSel   = null;
  detalleTipoSel = "general";
  detalleCatSel  = null;
  if (detalleChart) { detalleChart.destroy(); detalleChart = null; }
  document.getElementById("cardsResumenDetalle").innerHTML =
    `<div class="col-12 text-center text-muted py-2"><div class="spinner-border spinner-border-sm me-2"></div>Cargando...</div>`;
  document.getElementById("tablaDetalleInsumos").innerHTML =
    `<div class="text-center text-muted py-5"><div class="spinner-border spinner-border-sm me-2"></div></div>`;

  try {
    detalleData = await api(`/api/semanas/${sid}`);
    inicializarFiltrosDetalle();
  } catch (e) {
    document.getElementById("cardsResumenDetalle").innerHTML =
      `<div class="col-12"><div class="alert alert-danger small">${e.message}</div></div>`;
  }
}

function volverALista() {
  document.getElementById("secLista").style.display = "";
  document.getElementById("secDetalle").style.display = "none";
  semanaActual = null; detalleData = null;
  if (detalleChart) { detalleChart.destroy(); detalleChart = null; }
}

function inicializarFiltrosDetalle() {
  if (!detalleData) return;
  const alms = (detalleData.config?.almacenes || []);

  // Determinar tipos disponibles
  const tiposDisp = [];
  if (alms.some(a => ALM_GENERAL.has(a)))    tiposDisp.push({v:"general",    label:"General"});
  if (alms.some(a => ALM_MAQUINARIA.has(a))) tiposDisp.push({v:"maquinaria", label:"Maquinaria"});
  if (alms.some(a => !ALM_GENERAL.has(a) && !ALM_MAQUINARIA.has(a)))
                                              tiposDisp.push({v:"obras",      label:"Obras"});
  if (!tiposDisp.length) tiposDisp.push({v:"general", label:"General"});
  if (tiposDisp.length > 1) tiposDisp.unshift({v:"todos", label:"Todos"});

  detalleTipoSel = tiposDisp[0].v;

  // Render selector de tipo
  document.getElementById("filtDetalleTipo").innerHTML = `
    <select class="form-select form-select-sm" onchange="onDetalleTipoChange(this.value)">
      ${tiposDisp.map(t => `<option value="${t.v}">${t.label}</option>`).join("")}
    </select>`;

  // Render selector categoría
  document.getElementById("filtDetalleCat").innerHTML = `
    <select class="form-select form-select-sm" onchange="detalleCatSel=this.value||null">
      <option value="">Todas</option>
      <option value="normal">Movimiento &lt;6m</option>
      <option value="lento">Lento 6-12m</option>
      <option value="obsoleto">Obsoleto &gt;12m</option>
    </select>`;

  // Cards vacías hasta que el usuario presione Mostrar
  document.getElementById("cardsResumenDetalle").innerHTML = "";
  document.getElementById("tablaDetalleInsumos").innerHTML =
    `<p class="text-muted text-center py-5">
      <i class="bi bi-funnel me-1"></i>Selecciona filtros y da clic en <strong>Mostrar</strong>.
    </p>`;
  if (detalleChart) { detalleChart.destroy(); detalleChart = null; }
  document.getElementById("legendaDetalle").innerHTML = "";

  // Cargar almacenes del tipo inicial
  onDetalleTipoChange(detalleTipoSel, true);
}

async function onDetalleTipoChange(tipo, skipLoad = false) {
  detalleTipoSel = tipo;
  detalleAlmSel  = null;
  detalleCCSel   = null;

  document.getElementById("filtDetalleCCCol").style.display = "none";
  document.getElementById("filtDetalleCC").innerHTML = "";

  // "Todos": sin filtros de almacén/CC — devuelve todo el semana de golpe
  if (tipo === "todos") {
    document.getElementById("filtDetalleAlmCol").style.display = "none";
    if (!skipLoad) {
      document.getElementById("secAuditoriaObras").style.display = "none";
      document.getElementById("tablaDetalleInsumos").innerHTML =
        `<p class="text-muted text-center py-5"><i class="bi bi-funnel me-1"></i>Da clic en <strong>Mostrar</strong> para cargar.</p>`;
    }
    return;
  }

  const alms = (detalleData?.config?.almacenes || []).map(Number);
  let almsTipo;
  if      (tipo === "general")    almsTipo = alms.filter(a => ALM_GENERAL.has(a));
  else if (tipo === "maquinaria") almsTipo = alms.filter(a => ALM_MAQUINARIA.has(a));
  else                            almsTipo = alms.filter(a => !ALM_GENERAL.has(a) && !ALM_MAQUINARIA.has(a));

  if (!detalleData?.tiene_insumos) {
    // Sin insumos: mostrar datos de semana_almacen / semana_obras
    renderFiltroAlmDetalle(almsTipo, []);
    return;
  }

  // Con insumos: cargar almacenes desde semana_insumos
  try {
    const almsDetalle = detalleData.almacenes_detalle || [];
    const almsFiltered = almsDetalle.filter(a => almsTipo.includes(a.almacen));
    renderFiltroAlmDetalle(almsTipo, almsFiltered);
    // Auto-seleccionar si solo hay uno
    if (almsFiltered.length === 1) {
      detalleAlmSel = almsFiltered[0].almacen;
      await cargarCCsDetalle(detalleAlmSel);
      setAlmacenSelect(detalleAlmSel);
    }
  } catch(e) {
    renderFiltroAlmDetalle(almsTipo, []);
  }

  if (!skipLoad) {
    document.getElementById("secAuditoriaObras").style.display = "none";
    document.getElementById("tablaDetalleInsumos").innerHTML =
      `<p class="text-muted text-center py-5">Da clic en Mostrar para cargar.</p>`;
  }
}

function renderFiltroAlmDetalle(almIds, almsDetalle) {
  const colAlm = document.getElementById("filtDetalleAlmCol");
  const el     = document.getElementById("filtDetalleAlm");
  if (!almIds.length) {
    colAlm.style.display = "none"; return;
  }
  colAlm.style.display = "";

  const opciones = almsDetalle.length
    ? almsDetalle.map(a => `<option value="${a.almacen}">[${a.almacen}] ${_esc(a.descripcion||"")}</option>`)
    : almIds.map(a => `<option value="${a}">[${a}]</option>`);

  el.innerHTML = `
    <select class="form-select form-select-sm" id="selDetalleAlm"
            onchange="onDetalleAlmChange(+this.value)">
      ${almsDetalle.length > 1 ? `<option value="">— Todos —</option>` : ""}
      ${opciones.join("")}
    </select>`;

  // Auto-seleccionar el primero si hay uno solo
  if (almsDetalle.length === 1) {
    el.querySelector("select").value = String(almsDetalle[0].almacen);
    onDetalleAlmChange(almsDetalle[0].almacen, true);
  }
}

function setAlmacenSelect(almId) {
  const sel = document.getElementById("selDetalleAlm");
  if (sel) sel.value = String(almId);
}

async function onDetalleAlmChange(almId, silent = false) {
  detalleAlmSel = almId || null;
  detalleCCSel  = null;
  document.getElementById("filtDetalleCCCol").style.display = "none";

  if (detalleAlmSel && detalleData?.tiene_insumos) {
    await cargarCCsDetalle(detalleAlmSel);
  }

}

async function cargarCCsDetalle(almId) {
  try {
    const ccs = await api(`/api/semanas/${semanaActual.id}/ccs?almacen=${almId}`);
    const col  = document.getElementById("filtDetalleCCCol");
    const el   = document.getElementById("filtDetalleCC");
    if (ccs.length <= 1) {
      col.style.display = "none";
      detalleCCSel = ccs.length === 1 ? ccs[0].cc : null;
      return;
    }
    col.style.display = "";
    el.innerHTML = `
      <select class="form-select form-select-sm" onchange="detalleCCSel=this.value||null">
        <option value="">— Todos —</option>
        ${ccs.map(c => `<option value="${_esc(c.cc)}">${_esc(c.cc)}${c.cc_nombre?" — "+_esc(c.cc_nombre):""}</option>`).join("")}
      </select>`;
  } catch {}
}

async function cargarDetalleActual() {
  if (!semanaActual || !detalleData) return;
  const sid = semanaActual.id;

  if (!detalleData.tiene_insumos) {
    renderDetalleViejo();
    return;
  }

  const tablaEl = document.getElementById("tablaDetalleInsumos");
  tablaEl.innerHTML = `<div class="text-center text-muted py-5">
    <div class="spinner-border spinner-border-sm me-2"></div>Cargando insumos…</div>`;

  const params = new URLSearchParams();
  if (detalleAlmSel) {
    params.set("almacen", detalleAlmSel);
  } else if (detalleTipoSel && detalleTipoSel !== "todos") {
    // Sin almacén específico: filtrar por los almacenes del tipo seleccionado
    const alms = (detalleData?.config?.almacenes || []);
    let almsTipo;
    if      (detalleTipoSel === "general")    almsTipo = alms.filter(a => ALM_GENERAL.has(a));
    else if (detalleTipoSel === "maquinaria") almsTipo = alms.filter(a => ALM_MAQUINARIA.has(a));
    else                                       almsTipo = alms.filter(a => !ALM_GENERAL.has(a) && !ALM_MAQUINARIA.has(a));
    if (almsTipo.length) params.set("almacenes", almsTipo.join(","));
  }
  if (detalleCCSel)  params.set("cc", detalleCCSel);
  if (detalleCatSel) params.set("categoria", detalleCatSel);

  try {
    const { insumos, resumen } = await api(`/api/semanas/${sid}/insumos?${params}`);
    insumosFiltrados = insumos;
    renderCardsResumen(resumen);
    renderChart(resumen);
    renderTablaInsumos(insumos, resumen);
    if (detalleTipoSel === "obras") renderAuditoriaObras();
  } catch (e) {
    tablaEl.innerHTML = `<div class="alert alert-danger small m-2">${e.message}</div>`;
  }
}

// ─── Cards resumen ────────────────────────────────────────────────────────────
function renderCardsResumen(resumen) {
  const el = document.getElementById("cardsResumenDetalle");
  if (!resumen) { el.innerHTML = ""; return; }

  const total = resumen.total || 0;
  const pct = v => total > 0 ? `<span class="text-muted" style="font-size:.78rem">${(v/total*100).toFixed(1)}%</span>` : "";

  const cards = [
    { label:"Total Inventario", val: fmtM(total),              pct: null,                    cls:"primary", ico:"bi-layers" },
    { label:"Movimiento <6m",   val: fmtM(resumen.mov_normal), pct: pct(resumen.mov_normal), cls:"success", ico:"bi-check-circle" },
    { label:"Lento 6-12m",      val: fmtM(resumen.lento),      pct: pct(resumen.lento),      cls:"warning", ico:"bi-clock-history" },
    { label:"Obsoleto >12m",    val: fmtM(resumen.obsoleto),   pct: pct(resumen.obsoleto),   cls:"danger",  ico:"bi-exclamation-triangle" },
  ];

  // Sobrante de Obra: solo para almacén General
  if (detalleTipoSel === "general" && detalleData?.general) {
    const sobrante = detalleData.general.sobrante || 0;
    cards.push({ label:"Sobrante de Obra", val: fmtM(sobrante), pct: null, cls:"info", ico:"bi-arrow-left-right" });
  }

  // Total Auditado (suma de $ Físico): solo para Obras
  if (detalleTipoSel === "obras") {
    const fisMap = {};
    for (const o of (detalleData?.obras || [])) {
      if (o.valor_fisico) fisMap[o.almacen] = o.valor_fisico;
    }
    const totalFisico = detalleAlmSel
      ? (fisMap[detalleAlmSel] || 0)
      : Object.values(fisMap).reduce((s, v) => s + v, 0);
    cards.splice(1, 0, { label:"Total Auditado", val: fmtM(totalFisico), pct: null, cls:"info", ico:"bi-clipboard-check" });
  }
  // Card Movimientos (siempre al final, clickable)
  const movCard = `
    <div class="col-6 col-md-3">
      <div class="card border-secondary h-100" onclick="abrirModalMovimientos()" style="cursor:pointer" title="Ver movimientos por tipo y mes">
        <div class="card-body py-2 px-3">
          <div class="d-flex align-items-center gap-2">
            <i class="bi bi-bar-chart-steps text-secondary fs-5"></i>
            <div>
              <div class="small text-muted">Movimientos</div>
              <div class="fw-bold text-secondary">Ver detalle <i class="bi bi-arrow-right-short"></i></div>
            </div>
          </div>
        </div>
      </div>
    </div>`;

  el.innerHTML = cards.map(c => `
    <div class="col-6 col-md-3">
      <div class="card border-${c.cls} h-100">
        <div class="card-body py-2 px-3">
          <div class="d-flex align-items-center gap-2">
            <i class="bi ${c.ico} text-${c.cls} fs-5"></i>
            <div>
              <div class="small text-muted">${c.label}</div>
              <div class="fw-bold">${c.val} ${c.pct ?? ""}</div>
            </div>
          </div>
        </div>
      </div>
    </div>`).join("") + movCard;
}

// ─── Chart donut ──────────────────────────────────────────────────────────────
function renderChart(resumen) {
  if (detalleChart) { detalleChart.destroy(); detalleChart = null; }
  const ctx = document.getElementById("chartDetalle");
  if (!ctx) return;

  const n = resumen.mov_normal || 0;
  const l = resumen.lento     || 0;
  const o = resumen.obsoleto  || 0;
  const s = (detalleTipoSel === "general" && detalleData?.general?.sobrante) ? detalleData.general.sobrante : 0;
  const t = (n + l + o + s) || 1;

  const labels = ["Movimiento <6m", "Lento 6-12m", "Obsoleto >12m"];
  const datos  = [n, l, o];
  const colores = [CAT_COLORS.normal, CAT_COLORS.lento, CAT_COLORS.obsoleto];
  if (s > 0) { labels.push("Sobrante de Obra"); datos.push(s); colores.push("#0dcaf0"); }

  detalleChart = new Chart(ctx, {
    type: "doughnut",
    data: {
      labels,
      datasets: [{ data: datos, backgroundColor: colores, borderWidth: 2 }]
    },
    options: {
      responsive: true, maintainAspectRatio: true,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: c => `${c.label}: ${fmtM(c.raw)} (${(c.raw/t*100).toFixed(1)}%)` } }
      }
    }
  });

  const leyenda = [
    { label:"Movimiento <6m",   val:n, color:CAT_COLORS.normal  },
    { label:"Lento 6-12m",      val:l, color:CAT_COLORS.lento   },
    { label:"Obsoleto >12m",    val:o, color:CAT_COLORS.obsoleto},
  ];
  if (s > 0) leyenda.push({ label:"Sobrante de Obra", val:s, color:"#0dcaf0" });

  document.getElementById("legendaDetalle").innerHTML = leyenda.map(x => `
    <div class="d-flex justify-content-between align-items-center small py-1">
      <span><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${x.color}" class="me-1"></span>${x.label}</span>
      <span class="fw-semibold">${fmtM(x.val)} <span class="text-muted">(${t>0?(x.val/t*100).toFixed(1):0}%)</span></span>
    </div>`).join("");
}

// ─── Tabla de insumos ─────────────────────────────────────────────────────────
function renderTablaInsumos(insumos, resumen) {
  const el = document.getElementById("tablaDetalleInsumos");
  if (!insumos.length) {
    el.innerHTML = `<p class="text-muted text-center py-5">Sin insumos para los filtros seleccionados.</p>`;
    return;
  }

  insumoBusqueda = "";
  insumoOrden    = { campo: null, dir: 1 };

  const cols = [
    { campo:"insumo",            label:"Clave",       cls:""          },
    { campo:"descripcion",       label:"Descripción", cls:""          },
    { campo:"cantidad",          label:"Cantidad",    cls:"text-end"  },
    { campo:"unidad",            label:"Unidad",      cls:"", nosort:true },
    { campo:"costo_promedio",    label:"Costo Prom.", cls:"text-end"  },
    { campo:"valor",             label:"Valor",       cls:"text-end"  },
    { campo:"categoria",         label:"Categoría",   cls:"", nosort:true },
    { campo:"ultimo_movimiento", label:"Último Mov.", cls:""          },
  ];

  const ths = cols.map(c => c.nosort
    ? `<th class="${c.cls}">${c.label}</th>`
    : `<th class="th-sort ${c.cls}" onclick="ordenarTablaInsumos('${c.campo}')">
         ${c.label}&nbsp;<i class="bi bi-arrow-down-up" id="ico-${c.campo}" style="font-size:.68em;opacity:.4"></i>
       </th>`
  ).join("");

  el.innerHTML = `
    <div class="d-flex align-items-center justify-content-between px-2 py-1 bg-light border-bottom gap-2 flex-wrap">
      <small class="text-muted" id="lblConteoInsumos">${resumen.n_insumos.toLocaleString()} insumos · ${fmtM(resumen.total)}</small>
      <div class="d-flex align-items-center gap-2">
        <div class="position-relative" style="width:210px">
          <i class="bi bi-search position-absolute text-muted"
             style="left:8px;top:50%;transform:translateY(-50%);font-size:.75rem;pointer-events:none"></i>
          <input type="search" class="form-control form-control-sm ps-4"
                 id="inpBuscarInsumo" placeholder="Clave o descripción…"
                 oninput="filtrarTablaInsumos(this.value)">
        </div>
        <button class="btn btn-outline-success btn-sm py-0 px-2" onclick="exportarExcel()" title="Exportar a Excel">
          <i class="bi bi-file-earmark-excel me-1"></i>Excel
        </button>
      </div>
    </div>
    <div style="max-height:420px;overflow-y:auto">
      <table class="table table-sm table-hover small mb-0">
        <thead class="table-dark sticky-top"><tr>${ths}</tr></thead>
        <tbody id="tbodyInsumos">${_tbodyInsumos(insumos)}</tbody>
      </table>
    </div>`;
}

function _tbodyInsumos(data) {
  const LIMITE  = 500;
  const filas   = data.slice(0, LIMITE);
  const hayMas  = data.length > LIMITE;
  const badgeCat = cat => `<span class="badge" style="background:${CAT_COLORS[cat]}">${CAT_LABELS[cat]||cat}</span>`;
  return filas.map(i => `<tr>
    <td class="text-secondary">${_esc(i.insumo)}</td>
    <td>${_esc(i.descripcion)}</td>
    <td class="text-end">${fmtN(i.cantidad)}</td>
    <td class="text-muted">${_esc(i.unidad)}</td>
    <td class="text-end">${fmtM(i.cantidad > 0 ? i.valor / i.cantidad : 0)}</td>
    <td class="text-end fw-semibold">${fmtM(i.valor)}</td>
    <td>${badgeCat(i.categoria)}</td>
    <td class="${!i.ultimo_movimiento?"text-danger":""}">${i.ultimo_movimiento||"Sin movimiento"}</td>
  </tr>`).join("") +
  (hayMas ? `<tr><td colspan="8" class="text-center text-warning py-2 small">
    <i class="bi bi-exclamation-triangle me-1"></i>Mostrando ${LIMITE.toLocaleString()} de ${data.length.toLocaleString()} resultados
  </td></tr>` : "");
}

function _refreshTablaInsumos() {
  let data = [...insumosFiltrados];

  if (insumoBusqueda) {
    const q = insumoBusqueda;
    data = data.filter(i =>
      String(i.insumo      ?? "").toLowerCase().includes(q) ||
      String(i.descripcion ?? "").toLowerCase().includes(q)
    );
  }

  if (insumoOrden.campo) {
    const { campo, dir } = insumoOrden;
    data.sort((a, b) => {
      const va = a[campo] ?? "";
      const vb = b[campo] ?? "";
      if (!va && vb) return 1;
      if (va && !vb) return -1;
      if (typeof va === "number" && typeof vb === "number") return (va - vb) * dir;
      return String(va).localeCompare(String(vb), "es", { numeric: true }) * dir;
    });
  }

  const tbody = document.getElementById("tbodyInsumos");
  if (tbody) tbody.innerHTML = _tbodyInsumos(data);

  const lbl = document.getElementById("lblConteoInsumos");
  if (lbl) {
    const total = data.reduce((s, i) => s + (i.valor || 0), 0);
    lbl.textContent = insumoBusqueda
      ? `${data.length.toLocaleString()} de ${insumosFiltrados.length.toLocaleString()} insumos · ${fmtM(total)}`
      : `${data.length.toLocaleString()} insumos · ${fmtM(total)}`;
  }
}

function filtrarTablaInsumos(q) {
  insumoBusqueda = q.toLowerCase().trim();
  _refreshTablaInsumos();
}

function ordenarTablaInsumos(campo) {
  insumoOrden.dir   = insumoOrden.campo === campo ? insumoOrden.dir * -1 : 1;
  insumoOrden.campo = campo;
  _refreshTablaInsumos();

  document.querySelectorAll("[id^='ico-']").forEach(el => {
    el.className = "bi bi-arrow-down-up";
    el.style.opacity = ".4";
  });
  const ico = document.getElementById(`ico-${campo}`);
  if (ico) {
    ico.className = `bi ${insumoOrden.dir === 1 ? "bi-sort-up-alt" : "bi-sort-down-alt"}`;
    ico.style.opacity = "1";
  }
}

// ─── Exportar Excel (CSV con BOM para Excel) ──────────────────────────────────
function exportarExcel() {
  if (!insumosFiltrados.length) { toast("Sin datos para exportar", "warn"); return; }

  const CAT_ES = { normal:"Mov. <6m", lento:"Lento 6-12m", obsoleto:"Obsoleto >12m" };
  const sem    = semanaActual ? `Sem${semanaActual.numero_semana}` : "semana";

  const fila = arr => arr.map(c => `"${String(c ?? "").replace(/"/g, '""')}"`).join(",");

  const headers = ["Almacén","CC","Nombre CC","Clave","Descripción",
                   "Cantidad","Unidad","Costo Prom.","Valor","Categoría","Último Movimiento"];
  const lineas = [
    fila(headers),
    ...insumosFiltrados.map(i => fila([
      i.almacen, i.cc||"", i.cc_nombre||"", i.insumo, i.descripcion,
      i.cantidad, i.unidad, (i.cantidad > 0 ? (i.valor / i.cantidad).toFixed(6) : 0), i.valor,
      CAT_ES[i.categoria] || i.categoria,
      i.ultimo_movimiento || "Sin movimiento",
    ])),
  ].join("\r\n");

  const blob = new Blob(["﻿" + lineas], { type: "text/csv;charset=utf-8" });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement("a");
  a.href     = url;
  a.download = `Inventario_${sem}_${new Date().toISOString().slice(0,10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  toast(`Descargando ${insumosFiltrados.length.toLocaleString()} insumos…`);
}

// ─── Detalle semana antigua (sin insumos) ─────────────────────────────────────
function renderDetalleViejo() {
  const d   = detalleData;
  let snap  = detalleTipoSel === "maquinaria" ? d.maquinaria : d.general;
  if (!snap) {
    document.getElementById("tablaDetalleInsumos").innerHTML =
      `<p class="text-muted text-center py-5">Sin datos para este tipo en esta semana.</p>`;
    return;
  }

  const fmt = (v, pct) => `${fmtM(v)} <small class="text-muted">(${fmtP(pct)})</small>`;
  document.getElementById("tablaDetalleInsumos").innerHTML = `
    <div class="alert alert-warning small m-2">
      <i class="bi bi-info-circle me-1"></i>Esta semana fue creada con el flujo anterior y no tiene detalle por insumo.
    </div>
    <table class="table table-sm small m-2">
      <tr><th>Movimiento &lt;6m</th><td>${fmt(snap.mov_normal, snap.pct_normal)}</td></tr>
      <tr><th>Lento 6-12m</th><td>${fmt(snap.lento, snap.pct_lento)}</td></tr>
      <tr><th>Obsoleto &gt;12m</th><td>${fmt(snap.obsoleto, snap.pct_obsoleto)}</td></tr>
      <tr><th class="fw-bold">Total</th><td class="fw-bold">${fmtM(snap.total)}</td></tr>
    </table>`;

  renderChart(snap);
}

// ─── Auditoría obras ──────────────────────────────────────────────────────────
function renderAuditoriaObras() {
  const sec = document.getElementById("secAuditoriaObras");
  const el  = document.getElementById("tablaAuditoriaObras");

  if (detalleTipoSel !== "obras" || !detalleData) {
    sec.style.display = "none"; return;
  }
  sec.style.display = "";

  // Mapa de descripciones de almacén desde almacenes_detalle
  const almMap = {};
  for (const a of (detalleData.almacenes_detalle || [])) {
    almMap[a.almacen] = a.descripcion;
  }

  // Agrupar obras por almacén (un registro físico por almacén)
  const byAlm = {};
  for (const o of (detalleData.obras || [])) {
    const alm = o.almacen;
    if (!byAlm[alm]) {
      byAlm[alm] = {
        almacen:           alm,
        descripcion:       almMap[alm] || `Almacén ${alm}`,
        valor_ek:          0,
        valor_ek_auditado: o.valor_ek_auditado || 0,
        valor_fisico:      o.valor_fisico || 0,
        estatus:           o.estatus || "pendiente",
        evidencia:         o.evidencia || null,
      };
    }
    byAlm[alm].valor_ek += o.valor_ek || 0;
    if (o.valor_ek_auditado) byAlm[alm].valor_ek_auditado = o.valor_ek_auditado;
    if (o.valor_fisico)      byAlm[alm].valor_fisico      = o.valor_fisico;
    if (o.estatus && o.estatus !== "pendiente") byAlm[alm].estatus = o.estatus;
    if (o.evidencia)         byAlm[alm].evidencia         = o.evidencia;
  }

  let rows = Object.values(byAlm).sort((a, b) =>
    a.descripcion.localeCompare(b.descripcion, "es"));

  // Filtrar por almacén seleccionado
  if (detalleAlmSel) rows = rows.filter(r => r.almacen === detalleAlmSel);

  if (!rows.length) {
    el.innerHTML = `<p class="text-muted small py-3 px-3">Sin datos de auditoría para obras.</p>`;
    return;
  }

  const sid = semanaActual.id;
  const filas = rows.map(o => {
    const fis = o.valor_fisico || 0;
    const dif = fis - o.valor_ek;
    const est = o.estatus || "pendiente";
    const difCls = dif < 0 ? "text-danger fw-bold" : dif > 0 ? "text-success" : "text-muted";
    const archivosEv = _parseEvidencias(o.evidencia);
    const evBtns = archivosEv.map((nombre, idx) => `
      <div class="btn-group btn-group-sm" role="group">
        <a href="/api/evidencias/${nombre}" target="_blank"
           class="btn btn-outline-success py-0 px-1" title="${nombre}">
          <i class="bi ${_evIcon(nombre)}"></i><span style="font-size:.65rem"> ${idx+1}</span>
        </a>
        <button class="btn btn-outline-danger py-0 px-1"
                onclick="eliminarEvidenciaObra(${sid},${o.almacen},'${nombre}')" title="Eliminar ${nombre}">
          <i class="bi bi-x"></i>
        </button>
      </div>`).join("");
    return `
      <tr data-alm="${o.almacen}" data-sid="${sid}" data-ek="${o.valor_ek}">
        <td class="small fw-semibold">[${o.almacen}] ${_esc(o.descripcion)}</td>
        <td class="text-end">${fmtM(o.valor_ek)}</td>
        <td class="text-end editable" contenteditable="true" data-campo="valor_fisico"
            onfocus="auditCeldaFocus(this)" onblur="guardarAuditoriaAlm(this)"
            onkeydown="if(event.key==='Enter'){event.preventDefault();this.blur()}">${fis ? fmtM(fis) : ""}</td>
        <td class="text-end ${difCls}">${dif !== 0 ? fmtM(dif) : "—"}</td>
        <td>
          <select class="form-select form-select-sm py-0" data-campo="estatus"
                  onchange="guardarAuditoriaAlm(this)">
            <option value="pendiente" ${est==="pendiente" ?"selected":""}>Pendiente</option>
            <option value="auditado"  ${est==="auditado"  ?"selected":""}>Auditado</option>
          </select>
        </td>
        <td class="text-center">
          <input type="file" id="filEv_${sid}_${o.almacen}" accept=".pdf,.jpg,.jpeg,.png" multiple
                 style="display:none" onchange="subirEvidenciaObra(${sid},${o.almacen},this)">
          <div class="d-flex gap-1 justify-content-center flex-wrap">
            ${evBtns}
            <button class="btn btn-outline-secondary btn-sm py-0 px-1"
                    onclick="document.getElementById('filEv_${sid}_${o.almacen}').click()"
                    title="Agregar archivos">
              <i class="bi bi-upload"></i>
            </button>
          </div>
        </td>
      </tr>`;
  }).join("");

  el.innerHTML = `
    <div style="overflow-x:auto">
      <table class="table table-sm table-hover small mb-0">
        <thead class="table-dark">
          <tr>
            <th>Almacén</th>
            <th class="text-end">$ EK</th>
            <th class="text-end">$ Físico</th>
            <th class="text-end">$ Diferencia (Físico − EK)</th>
            <th>Estatus</th>
            <th class="text-center">Evidencia</th>
          </tr>
        </thead>
        <tbody>${filas}</tbody>
      </table>
    </div>
    <div class="px-3 py-1 small text-muted border-top">
      <i class="bi bi-pencil me-1"></i>Celdas con fondo amarillo son editables. Cambia el estatus a <em>Auditado</em> para registrar la revisión.
    </div>`;
}

// ─── Auditoría obras: foco y guardado ────────────────────────────────────────
function auditCeldaFocus(el) {
  const num = parseFloat(el.textContent.replace(/[$,\s]/g, "")) || 0;
  el.textContent = num > 0 ? num.toFixed(2) : "";
  // Seleccionar todo el texto para que el usuario pueda escribir encima
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

async function guardarAuditoriaAlm(el) {
  const tr    = el.closest("tr");
  const alm   = +tr.dataset.alm;
  const sid   = +tr.dataset.sid;
  const campo = el.dataset.campo;
  const valor = el.tagName === "SELECT"
    ? el.value
    : parseFloat(el.textContent.trim().replace(/[$,\s]/g, "")) || 0;

  // Formatear celda inmediatamente (antes de la petición para respuesta visual rápida)
  if (el.tagName !== "SELECT") {
    el.textContent = valor > 0 ? fmtM(valor) : "";
  }

  try {
    await api(`/api/semanas/${sid}/obras/almacen/${alm}`, {
      method: "PUT",
      body: JSON.stringify({ [campo]: valor }),
    });
    // Recalcular diferencia en la fila sin re-render
    if (campo !== "estatus") {
      const fisEl = tr.querySelector("[data-campo='valor_fisico']");
      const difEl = tr.cells[3];
      const ek    = parseFloat(tr.dataset.ek) || 0;
      if (fisEl && difEl) {
        const f = parseFloat(fisEl.textContent.replace(/[$,\s]/g, "")) || 0;
        const d = f - ek;
        difEl.textContent = d !== 0 ? fmtM(d) : "—";
        difEl.className = `text-end ${d < 0 ? "text-danger fw-bold" : d > 0 ? "text-success" : "text-muted"}`;
      }
    }
    toast("Guardado");
  } catch (e) {
    toast(e.message, "error");
  }
}

function _parseEvidencias(val) {
  if (!val) return [];
  const s = String(val).trim();
  if (s.startsWith("[")) { try { return JSON.parse(s).filter(Boolean); } catch {} }
  return s ? [s] : [];
}

function _evIcon(nombre) {
  const ext = (nombre || "").split(".").pop().toLowerCase();
  return ext === "pdf" ? "bi-file-earmark-pdf text-danger" : "bi-file-earmark-image text-success";
}

async function subirEvidenciaObra(sid, almacen, input) {
  if (!input.files.length) return;
  const fd = new FormData();
  for (const f of input.files) fd.append("archivos", f);
  try {
    const r = await fetch(`/api/semanas/${sid}/obras/${almacen}/evidencia`, { method: "POST", body: fd });
    let d;
    try { d = await r.json(); } catch { throw new Error(`Error del servidor (${r.status})`); }
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    toast(input.files.length > 1 ? `${input.files.length} archivos guardados` : "Evidencia guardada");
    detalleData = await api(`/api/semanas/${sid}`);
    renderAuditoriaObras();
  } catch (e) {
    toast(e.message, "error");
  } finally {
    input.value = "";
  }
}

async function eliminarEvidenciaObra(sid, almacen, nombre) {
  if (!confirm(`¿Eliminar ${nombre}?`)) return;
  try {
    const r = await fetch(`/api/semanas/${sid}/obras/${almacen}/evidencia/${nombre}`, { method: "DELETE" });
    let d;
    try { d = await r.json(); } catch { throw new Error(`Error del servidor (${r.status})`); }
    if (!r.ok) throw new Error(d.error || `HTTP ${r.status}`);
    toast("Evidencia eliminada");
    detalleData = await api(`/api/semanas/${sid}`);
    renderAuditoriaObras();
  } catch (e) {
    toast(e.message, "error");
  }
}

// ─── Tendencias ───────────────────────────────────────────────────────────────
let tendChart = null;
let tendSemanasSel = new Set();

const TEND_SERIES = [
  { id:"gen_total",  label:"Total",       grupo:"General",    color:"#2563eb", get: s => s.general?.total },
  { id:"gen_normal", label:"Mov. <6m",    grupo:"General",    color:"#059669", get: s => s.general?.mov_normal },
  { id:"gen_lento",  label:"Lento",       grupo:"General",    color:"#d97706", get: s => s.general?.lento },
  { id:"gen_obs",    label:"Obsoleto",    grupo:"General",    color:"#dc2626", get: s => s.general?.obsoleto },
  { id:"gen_sobr",   label:"Sobrante",    grupo:"General",    color:"#0ea5e9", get: s => s.general?.sobrante },
  { id:"maq_total",  label:"Total",       grupo:"Maquinaria", color:"#7c3aed", get: s => s.maquinaria?.total },
  { id:"maq_obs",    label:"Obsoleto",    grupo:"Maquinaria", color:"#be185d", get: s => s.maquinaria?.obsoleto },
  { id:"ob_ek",      label:"EK Total",    grupo:"Obras",      color:"#d97706", get: s => s.obras_resumen?.ek_total },
  { id:"ob_normal",  label:"Mov. <6m",   grupo:"Obras",      color:"#0891b2", get: s => s.obras_resumen?.mov_normal },
  { id:"ob_lento",   label:"Lento",      grupo:"Obras",      color:"#ea580c", get: s => s.obras_resumen?.lento },
  { id:"ob_obs",     label:"Obsoleto",   grupo:"Obras",      color:"#b91c1c", get: s => s.obras_resumen?.obsoleto },
  { id:"ob_fisico",  label:"$ Físico",   grupo:"Obras",      color:"#0d9488", get: s => s.obras_resumen?.fisico },
  { id:"ob_dif",     label:"Diferencia", grupo:"Obras",      color:"#dc2626", get: s => s.obras_resumen?.diferencia },
];
let tendSeriesActivas = new Set(TEND_SERIES.map(s => s.id));

function abrirModalTendencias() {
  if (!semanas.length) { toast("Sin semanas para comparar", "warn"); return; }
  // Orden cronológico
  const orden = [...semanas].sort((a, b) => a.numero_semana - b.numero_semana);
  tendSemanasSel = new Set(orden.map(s => s.id));

  // Chips de selección de semanas
  document.getElementById("tendSemanasSel").innerHTML = orden.map(s => `
    <span class="badge tend-sem-chip bg-primary" style="cursor:pointer"
          data-sid="${s.id}" onclick="tendToggleSem(${s.id}, this)">
      Sem ${s.numero_semana}
    </span>`).join("");

  // Botones de grupo para la gráfica
  renderTendGruposBtns();

  renderTendencias();
  new bootstrap.Modal(document.getElementById("modalTendencias")).show();
}

function tendToggleAll(on) {
  const orden = [...semanas].sort((a,b) => a.numero_semana - b.numero_semana);
  tendSemanasSel = on ? new Set(orden.map(s => s.id)) : new Set();
  document.querySelectorAll(".tend-sem-chip").forEach(el => {
    el.classList.toggle("bg-primary", on);
    el.classList.toggle("bg-secondary", !on);
  });
  renderTendencias();
}

function tendToggleSem(sid, el) {
  if (tendSemanasSel.has(sid)) { tendSemanasSel.delete(sid); el.classList.replace("bg-primary","bg-secondary"); }
  else                          { tendSemanasSel.add(sid);    el.classList.replace("bg-secondary","bg-primary"); }
  renderTendencias();
}

const TEND_GRUPO_META = {
  General:    { color:"#2563eb", ico:"bi-building2" },
  Maquinaria: { color:"#7c3aed", ico:"bi-gear-fill" },
  Obras:      { color:"#d97706", ico:"bi-hammer"    },
};

function renderTendGruposBtns() {
  document.getElementById("tendChartOpciones").innerHTML =
    `<div class="d-flex gap-2 align-items-center flex-wrap">
       <span class="small fw-semibold text-muted me-1">Mostrar en gráfica:</span>
       ${["General","Maquinaria","Obras"].map(g => {
         const meta   = TEND_GRUPO_META[g];
         const series = TEND_SERIES.filter(s => s.grupo === g);
         const allOn  = series.every(s => tendSeriesActivas.has(s.id));
         return `<button type="button" class="tend-grupo-btn btn"
                         data-grupo="${g}"
                         style="${allOn
                           ? `background:${meta.color};border-color:${meta.color};color:#fff`
                           : `background:#fff;border-color:${meta.color};color:${meta.color}`}"
                         onclick="tendToggleGrupo('${g}', this)">
                   <i class="bi ${meta.ico} me-1"></i>${g}
                 </button>`;
       }).join("")}
     </div>`;
}

function tendToggleGrupo(grupo, btn) {
  const meta   = TEND_GRUPO_META[grupo];
  const series = TEND_SERIES.filter(s => s.grupo === grupo);
  const allOn  = series.every(s => tendSeriesActivas.has(s.id));
  if (allOn) {
    series.forEach(s => tendSeriesActivas.delete(s.id));
    btn.style.background   = "#fff";
    btn.style.borderColor  = meta.color;
    btn.style.color        = meta.color;
  } else {
    series.forEach(s => tendSeriesActivas.add(s.id));
    btn.style.background   = meta.color;
    btn.style.borderColor  = meta.color;
    btn.style.color        = "#fff";
  }
  renderTendencias();
}

function renderTendencias() {
  const orden = [...semanas]
    .filter(s => tendSemanasSel.has(s.id))
    .sort((a, b) => a.numero_semana - b.numero_semana);

  if (!orden.length) {
    if (tendChart) { tendChart.destroy(); tendChart = null; }
    document.getElementById("tendTablaContenido").innerHTML =
      `<p class="text-muted text-center py-4">Selecciona al menos una semana.</p>`;
    return;
  }

  renderTendLeyenda();
  renderTendChart(orden);
  renderTendTabla(orden);
}

function renderTendLeyenda() {
  const el = document.getElementById("tendLeyenda");
  if (!el) return;
  const grupos = ["General","Maquinaria","Obras"];
  const html = grupos.map(g => {
    const series = TEND_SERIES.filter(s => s.grupo === g && tendSeriesActivas.has(s.id));
    if (!series.length) return "";
    const meta  = TEND_GRUPO_META[g];
    const items = series.map(sr =>
      `<span class="d-inline-flex align-items-center gap-1 me-3">
         <span style="display:inline-block;width:20px;height:3px;background:${sr.color};border-radius:2px;flex-shrink:0"></span>
         <span class="text-secondary">${_esc(sr.label)}</span>
       </span>`).join("");
    return `<div class="d-flex align-items-center flex-wrap">
      <span class="fw-bold me-2" style="color:${meta.color};min-width:88px">${g}</span>${items}
    </div>`;
  }).filter(Boolean).join("");
  el.innerHTML = html || `<span class="text-muted fst-italic">Sin series activas</span>`;
}

function renderTendChart(orden) {
  if (tendChart) { tendChart.destroy(); tendChart = null; }
  const ctx = document.getElementById("chartTendencias");
  if (!ctx) return;

  const labels = orden.map(s => `Sem ${s.numero_semana}\n${s.fecha_inicio}`);
  const datasets = TEND_SERIES
    .filter(sr => tendSeriesActivas.has(sr.id))
    .map(sr => ({
      label: sr.label,
      data:  orden.map(s => sr.get(s) ?? null),
      borderColor:     sr.color,
      backgroundColor: sr.color + "22",
      borderWidth: 2.5,
      pointRadius: 4,
      pointHoverRadius: 6,
      tension: 0.3,
      fill: false,
    }));

  tendChart = new Chart(ctx, {
    type: "line",
    data: { labels, datasets },
    options: {
      responsive: true, maintainAspectRatio: false,
      interaction: { mode: "index", intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: c => c.raw != null ? `${c.dataset.label}: ${fmtM(c.raw)}` : null,
          }
        }
      },
      scales: {
        y: {
          ticks: { callback: v => "$" + (v >= 1e6 ? (v/1e6).toFixed(1)+"M" : v >= 1e3 ? (v/1e3).toFixed(0)+"K" : v) },
          grid: { color: "#e9ecef" },
        },
        x: { grid: { display: false } },
      }
    }
  });
}

function renderTendTabla(orden) {
  const delta = (cur, prev) => {
    if (prev == null || prev === 0 || cur == null) return "";
    const p = (cur - prev) / Math.abs(prev) * 100;
    const cls = p > 0 ? "text-danger" : "text-success";
    const ico = p > 0 ? "↑" : "↓";
    return ` <span class="${cls}" style="font-size:.68rem">${ico}${Math.abs(p).toFixed(1)}%</span>`;
  };

  const grupos = [
    {
      titulo: "🏢 Almacén General", color: "#0d6efd",
      filas: [
        { label:"Total inventario",  get: s => s.general?.total,      malo: false },
        { label:"Mov. <6m",         get: s => s.general?.mov_normal,  malo: false },
        { label:"Lento 6-12m",      get: s => s.general?.lento,       malo: true  },
        { label:"Obsoleto >12m",    get: s => s.general?.obsoleto,    malo: true  },
        { label:"Sobrante de obra", get: s => s.general?.sobrante,    malo: false },
      ]
    },
    {
      titulo: "🔧 Maquinaria / Refacciones", color: "#198754",
      filas: [
        { label:"Total inventario", get: s => s.maquinaria?.total,      malo: false },
        { label:"Mov. <6m",        get: s => s.maquinaria?.mov_normal,  malo: false },
        { label:"Lento 6-12m",     get: s => s.maquinaria?.lento,       malo: true  },
        { label:"Obsoleto >12m",   get: s => s.maquinaria?.obsoleto,    malo: true  },
      ]
    },
    {
      titulo: "🔨 Obras", color: "#ffc107",
      filas: [
        { label:"EK Total",         get: s => s.obras_resumen?.ek_total,    malo: false },
        { label:"Mov. <6m",         get: s => s.obras_resumen?.mov_normal,  malo: false },
        { label:"Lento 6-12m",      get: s => s.obras_resumen?.lento,       malo: true  },
        { label:"Obsoleto >12m",    get: s => s.obras_resumen?.obsoleto,    malo: true  },
        { label:"Auditados",        get: s => s.obras_resumen ? `${s.obras_resumen.n_auditados}/${s.obras_resumen.n_alm}` : null, isTxt: true },
        { label:"Cobertura %",      get: s => s.obras_resumen?.pct_alm,     malo: false, isPct: true },
        { label:"$ EK Auditado",    get: s => s.obras_resumen?.ek_auditado, malo: false },
        { label:"$ Físico",         get: s => s.obras_resumen?.fisico,       malo: false },
        { label:"$ Diferencia",     get: s => s.obras_resumen?.diferencia,   malo: true  },
      ]
    },
  ];

  // Encabezado
  const ths = orden.map(s =>
    `<th class="text-center" style="min-width:110px">
       <div class="fw-bold">Sem ${s.numero_semana}</div>
       <div style="font-size:.68rem;font-weight:400;color:#6c757d">${s.fecha_inicio}<br>${s.fecha_fin}</div>
     </th>`).join("");

  let body = "";
  for (const g of grupos) {
    body += `<tr><td colspan="${orden.length + 1}" class="fw-bold small py-1 px-2"
               style="background:#f8f9fa;border-top:3px solid ${g.color}">${g.titulo}</td></tr>`;
    for (const f of g.filas) {
      const vals = orden.map(s => f.get(s));
      const celdas = vals.map((v, i) => {
        if (v == null) return `<td class="text-center text-muted small">—</td>`;
        if (f.isTxt) return `<td class="text-center small fw-semibold">${v}</td>`;
        const prev  = i > 0 ? vals[i - 1] : null;
        const d     = f.isPct ? "" : delta(v, prev);
        const disp  = f.isPct ? `${v}%` : fmtM(v);
        let cls = "";
        if (!f.isTxt && !f.isPct && i > 0 && prev != null && v != null) {
          const subio = v > prev;
          cls = f.malo ? (subio ? "text-danger" : "text-success") : (subio ? "text-success" : "text-danger");
        }
        return `<td class="text-end small ${cls}">${disp}${d}</td>`;
      }).join("");
      body += `<tr><td class="small text-muted ps-3" style="white-space:nowrap">${f.label}</td>${celdas}</tr>`;
    }
  }

  document.getElementById("tendTablaContenido").innerHTML = `
    <table class="table table-sm table-bordered small mb-0" style="font-size:.82rem">
      <thead class="table-dark">
        <tr><th style="min-width:140px">Métrica</th>${ths}</tr>
      </thead>
      <tbody>${body}</tbody>
    </table>
    <div class="small text-muted mt-2">
      <span class="text-success me-3">↓ Verde = mejora</span>
      <span class="text-danger">↑ Rojo = incremento desfavorable</span>
      <span class="text-muted ms-3">(Obsoleto y Diferencia negativos son desfavorables; Total y Mov.&lt;6m positivos son favorables)</span>
    </div>`;
}

// ─── Modificar semana ─────────────────────────────────────────────────────────
let modSemanaId = null;

async function abrirModalModificarSemana(sid) {
  const s = semanas.find(x => x.id === sid);
  if (!s) return;
  if (!esSemanaEditable(s)) { toast("La semana ya cerró y no puede modificarse", "warn"); return; }
  modSemanaId = sid;
  const sel = s.almacenes_sel || [];
  document.getElementById("modSemanaInfo").textContent =
    `Semana ${s.numero_semana} · ${s.fecha_inicio} — ${s.fecha_fin}`;
  document.getElementById("errModalModSemana").style.display = "none";
  document.getElementById("buscadorObrasModalMod").value = "";
  [1, 200, 368, 378].forEach(v => {
    const cb = document.getElementById(`chkModAlm${v}`);
    if (cb) cb.checked = sel.includes(v);
  });
  try {
    if (!ccsActivos.length) ccsActivos = await api("/api/almacenes/activos");
  } catch {}
  renderObrasModalMod(sel);
  new bootstrap.Modal(document.getElementById("modalModificarSemana")).show();
}

function renderObrasModalMod(selAlmacenes) {
  const el = document.getElementById("listaObrasModalMod");
  const visto = {};
  for (const item of ccsActivos) {
    const a = item.almacen;
    if (!ALM_GENERAL.has(a) && !ALM_MAQUINARIA.has(a) && !visto[a]) visto[a] = item;
  }
  const alms = Object.values(visto).sort((a,b) => a.alm_desc.localeCompare(b.alm_desc, "es"));
  if (!alms.length) {
    el.innerHTML = `<div class="text-muted small text-center py-3">
      <i class="bi bi-info-circle me-1"></i>Actualiza datos de EK para ver obras disponibles.</div>`;
    return;
  }
  const regClase = r => r === 1 ? "badge-region-1" : r === 2 ? "badge-region-2" : "badge-region-0";
  el.innerHTML = alms.map(a => `
    <div class="form-check obra-mod-item">
      <input class="form-check-input chk-mod-alm chk-obra-mod" type="checkbox"
             id="chkModObra_${a.almacen}" value="${a.almacen}"${selAlmacenes.includes(a.almacen) ? " checked" : ""}>
      <label class="form-check-label small" for="chkModObra_${a.almacen}" style="white-space:nowrap">
        [${a.almacen}] ${_esc(a.alm_desc)}
        <span class="badge ${regClase(a.num_region)} ms-1" style="font-size:.6rem">${a.region}</span>
      </label>
    </div>`).join("");
}

function filtrarObrasModalMod(q) {
  const lq = q.toLowerCase();
  document.querySelectorAll("#listaObrasModalMod .obra-mod-item").forEach(el => {
    el.style.display = el.textContent.toLowerCase().includes(lq) ? "" : "none";
  });
  document.getElementById("chkObrasAllMod").indeterminate = true;
}

function toggleObrasAllMod(checked) {
  document.querySelectorAll("#listaObrasModalMod .chk-obra-mod").forEach(cb => {
    if (cb.closest(".obra-mod-item").style.display !== "none") cb.checked = checked;
  });
}

async function confirmarModificarSemana() {
  const errEl = document.getElementById("errModalModSemana");
  errEl.style.display = "none";
  const alms = [...document.querySelectorAll("#modalModificarSemana .chk-mod-alm:checked")].map(cb => +cb.value);
  if (!alms.length) {
    errEl.textContent = "Selecciona al menos un almacén.";
    errEl.style.display = ""; return;
  }
  const btn = document.getElementById("btnRecalcularSemana");
  btn.disabled = true;
  btn.innerHTML = `<span class="spinner-border spinner-border-sm me-1"></span>Recalculando…`;
  spinner("overlayCaptura", true);
  try {
    const r = await api(`/api/semanas/${modSemanaId}/recalcular`, {
      method: "PUT",
      body: JSON.stringify({ almacenes_sel: alms }),
    });
    bootstrap.Modal.getInstance(document.getElementById("modalModificarSemana")).hide();
    toast(`Semana recalculada · ${r.n_insumos.toLocaleString()} insumos`);
    await cargarSemanas();
    if (semanaActual?.id === modSemanaId) await abrirDetalleSemana(modSemanaId);
  } catch (e) {
    errEl.textContent = e.message;
    errEl.style.display = "";
  } finally {
    btn.disabled = false;
    btn.innerHTML = `<i class="bi bi-arrow-clockwise me-1"></i>Recalcular semana`;
    spinner("overlayCaptura", false);
  }
}

// ─── Eliminar semana ──────────────────────────────────────────────────────────
function pedirEliminarSemana(sid, label) {
  eliminarSemanaId = sid;
  document.getElementById("eliminarMsg").textContent =
    `¿Eliminar ${label}? Esta acción no se puede deshacer.`;
  document.getElementById("inpEliminarPwd").value = "";
  document.getElementById("eliminarError").style.display = "none";
  new bootstrap.Modal(document.getElementById("modalEliminar")).show();
}

async function confirmarEliminar() {
  const pwd   = document.getElementById("inpEliminarPwd").value;
  const errEl = document.getElementById("eliminarError");
  const btn   = document.getElementById("btnConfirmarEliminar");
  errEl.style.display = "none";
  btn.disabled = true;
  try {
    await api(`/api/semanas/${eliminarSemanaId}`, {
      method:"DELETE", body: JSON.stringify({ password: pwd }),
    });
    bootstrap.Modal.getInstance(document.getElementById("modalEliminar")).hide();
    toast("Semana eliminada");
    await cargarSemanas();
    if (semanaActual?.id === eliminarSemanaId) volverALista();
  } catch(e) {
    errEl.textContent = e.message;
    errEl.style.display = "";
  } finally {
    btn.disabled = false;
  }
}

// ─── Modal Movimientos por Tipo ───────────────────────────────────────────────
const MESES_ES = ["","Enero","Febrero","Marzo","Abril","Mayo","Junio",
                  "Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];

function _almacenesMovimientos() {
  const alms = detalleData?.config?.almacenes || [];
  if (detalleAlmSel) return [detalleAlmSel];
  if (!detalleTipoSel || detalleTipoSel === "todos") return alms;
  if (detalleTipoSel === "general")    return alms.filter(a => ALM_GENERAL.has(a));
  if (detalleTipoSel === "maquinaria") return alms.filter(a => ALM_MAQUINARIA.has(a));
  return alms.filter(a => !ALM_GENERAL.has(a) && !ALM_MAQUINARIA.has(a));
}

function abrirModalMovimientos() {
  const hoy  = new Date();
  const ano  = hoy.getFullYear();
  const mesAct = hoy.getMonth() + 1;

  // Populate month selector
  const sel = document.getElementById("selMovMes");
  sel.innerHTML = "";
  for (let m = 1; m <= mesAct; m++) {
    const opt = document.createElement("option");
    opt.value = `${m}|${ano}`;
    opt.textContent = MESES_ES[m] + " " + ano;
    if (m === mesAct) opt.selected = true;
    sel.appendChild(opt);
  }

  // Label de almacenes
  const alms = _almacenesMovimientos();
  const lbl = detalleAlmSel
    ? `Almacén ${detalleAlmSel}`
    : detalleTipoSel === "todos" ? "Todos los almacenes"
    : detalleTipoSel === "general" ? "General"
    : detalleTipoSel === "maquinaria" ? "Maquinaria"
    : "Obras";
  document.getElementById("movAlmLabel").textContent = `— ${lbl}`;

  document.getElementById("movModalBody").innerHTML =
    `<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm"></div> Cargando…</div>`;

  new bootstrap.Modal(document.getElementById("modalMovimientos")).show();
  cargarMovimientos();
}

async function cargarMovimientos() {
  const body = document.getElementById("movModalBody");
  const sel  = document.getElementById("selMovMes");
  if (!sel?.value) return;

  const [mes, ano] = sel.value.split("|");
  const alms = _almacenesMovimientos();
  if (!alms.length) {
    body.innerHTML = `<div class="alert alert-warning small">No hay almacenes seleccionados.</div>`;
    return;
  }

  body.innerHTML = `<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm"></div> Consultando Enkontrol…</div>`;

  try {
    const data = await api(`/api/movimientos?almacenes=${alms.join(",")}&mes=${mes}&ano=${ano}`);
    const movs = data.movimientos || [];

    if (!movs.length) {
      body.innerHTML = `<div class="text-center text-muted py-4">Sin movimientos para ${MESES_ES[+mes]} ${ano}.</div>`;
      return;
    }

    const entradas = movs.filter(m => m.categoria === "Entrada");
    const salidas  = movs.filter(m => m.categoria === "Salida");
    const totEnt   = entradas.reduce((s, m) => s + (m.monto || 0), 0);
    const totSal   = salidas.reduce((s,  m) => s + (m.monto || 0), 0);
    const neto     = totEnt - totSal;

    const fila = m => `<tr onclick="verDetalleMovimiento(${m.tipo_mov},'${_esc(m.descripcion)}')" style="cursor:pointer" title="Ver detalle de movimientos">
      <td class="text-center text-muted" style="width:60px">${m.tipo_mov}</td>
      <td>${_esc(m.descripcion)} <i class="bi bi-chevron-right text-muted" style="font-size:.7rem"></i></td>
      <td class="text-end text-muted">${m.n_movs.toLocaleString()}</td>
      <td class="text-end fw-semibold">${fmtM(m.monto)}</td>
    </tr>`;

    const tabla = (titulo, cls, rows, tot) => rows.length === 0 ? "" : `
      <div class="mb-3">
        <div class="d-flex justify-content-between align-items-center px-2 py-1 rounded-top" style="background:#f8f9fa;border:1px solid #dee2e6;border-bottom:none">
          <span class="fw-bold small text-${cls}">${titulo}</span>
          <span class="fw-bold small">${fmtM(tot)}</span>
        </div>
        <table class="table table-sm table-hover small mb-0" style="border:1px solid #dee2e6">
          <thead class="table-light"><tr>
            <th class="text-center">Tipo</th><th>Descripción</th>
            <th class="text-end">Movs.</th><th class="text-end">Monto</th>
          </tr></thead>
          <tbody>${rows.map(fila).join("")}</tbody>
        </table>
      </div>`;

    body.innerHTML =
      tabla("ENTRADAS", "success", entradas, totEnt) +
      tabla("SALIDAS",  "danger",  salidas,  totSal) +
      `<div class="d-flex justify-content-around text-center py-2 border rounded bg-light">
        <div><div class="small text-muted">Total Entradas</div><div class="fw-bold text-success">${fmtM(totEnt)}</div></div>
        <div><div class="small text-muted">Total Salidas</div><div class="fw-bold text-danger">${fmtM(totSal)}</div></div>
        <div><div class="small text-muted">Neto</div><div class="fw-bold ${neto >= 0 ? "text-success" : "text-danger"}">${fmtM(neto)}</div></div>
      </div>`;
  } catch(e) {
    body.innerHTML = `<div class="alert alert-danger small">${e.message}</div>`;
  }
}

// ─── Detalle de movimientos individuales ─────────────────────────────────────
async function verDetalleMovimiento(tipoMov, desc) {
  const sel = document.getElementById("selMovMes");
  if (!sel?.value) return;
  const [mes, ano] = sel.value.split("|");
  const alms = _almacenesMovimientos();

  document.getElementById("movDetalleTitulo").textContent  = `TM ${tipoMov} — ${desc}`;
  document.getElementById("movDetalleSubtitulo").textContent = `${MESES_ES[+mes]} ${ano}`;
  document.getElementById("movDetalleBody").innerHTML =
    `<div class="text-center text-muted py-4"><div class="spinner-border spinner-border-sm"></div> Consultando…</div>`;

  new bootstrap.Modal(document.getElementById("modalMovDetalle")).show();

  try {
    const data = await api(`/api/movimientos/detalle?almacenes=${alms.join(",")}&mes=${mes}&ano=${ano}&tipo_mov=${tipoMov}`);
    const rows = data.detalle || [];

    if (!rows.length) {
      document.getElementById("movDetalleBody").innerHTML =
        `<div class="text-center text-muted py-4">Sin movimientos.</div>`;
      return;
    }

    const total = rows.reduce((s, r) => s + (r.total || 0), 0);

    document.getElementById("movDetalleBody").innerHTML = `
      <div style="max-height:520px;overflow-y:auto">
        <table class="table table-sm table-hover small mb-0">
          <thead class="table-dark sticky-top">
            <tr>
              <th style="width:110px">Número</th>
              <th style="width:95px">Fecha</th>
              <th>Almacén</th>
              <th class="text-end">Total</th>
            </tr>
          </thead>
          <tbody>
            ${rows.map(r => { const uid = `${r.numero}_${r.almacen}`; return `
              <tr onclick="toggleInsumosMov(${r.numero},${r.almacen},${tipoMov},this)" style="cursor:pointer" title="Ver insumos">
                <td class="text-secondary">
                  ${r.numero}
                  <i class="bi bi-chevron-down ms-1 text-muted" id="chevMov${uid}" style="font-size:.65rem"></i>
                </td>
                <td>${r.fecha}</td>
                <td><span class="text-muted me-1">${r.almacen}</span>${_esc(r.alm_desc)}</td>
                <td class="text-end fw-semibold">${fmtM(r.total)}</td>
              </tr>
              <tr id="insumosMovRow${uid}" style="display:none">
                <td colspan="4" class="p-0">
                  <div id="insumosMovContent${uid}" class="p-2 bg-light"></div>
                </td>
              </tr>`;}).join("")}
          </tbody>
          <tfoot class="table-light">
            <tr>
              <td colspan="3" class="text-end fw-bold">Total</td>
              <td class="text-end fw-bold">${fmtM(total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>`;
  } catch(e) {
    document.getElementById("movDetalleBody").innerHTML =
      `<div class="alert alert-danger small m-3">${e.message}</div>`;
  }
}

// ─── OTs Fracttal ─────────────────────────────────────────────────────────────
let otsData           = { total: 0, items: [] };
let otsPage           = 0;
let modalOTGen        = 0;
const OTS_LIM    = 50;
let otsModoRango = false;
let otsDisplayed = [];
let otsSortCol   = "";
let otsSortDir   = "asc";

function mostrarSeccion(sec) {
  document.getElementById("secLista").style.display   = sec === "lista" ? "" : "none";
  document.getElementById("secDetalle").style.display = "none";
  document.getElementById("secOTs").style.display     = sec === "ots"  ? "" : "none";
  if (sec === "ots" && !otsData.items.length) cargarOTs();
}

async function cargarOTs(forzar = false) {
  if (!forzar && otsData.items.length) { renderTablaOTs(); return; }
  document.getElementById("kpisOTs").innerHTML =
    `<div class="col-12 text-center text-muted py-3"><div class="spinner-border spinner-border-sm"></div></div>`;
  try {
    const res = await api("/api/fracttal/ots/resumen");
    renderKpisOTs(res.data);
  } catch(e) {
    document.getElementById("kpisOTs").innerHTML =
      `<div class="col-12"><div class="alert alert-danger small">${e.message}</div></div>`;
  }
  otsPage = 0;
  await cargarPaginaOTs();
}

function renderKpisOTs(d) {
  const total = (d.abiertas||0) + (d.en_proceso||0) + (d.cerradas||0) + (d.canceladas||0);
  const kpis = [
    { label:"Total",      val:total,         cls:"primary",   icon:"bi-list-ol" },
    { label:"Abiertas",   val:d.abiertas,    cls:"danger",    icon:"bi-exclamation-circle-fill" },
    { label:"En Proceso", val:d.en_proceso,  cls:"warning",   icon:"bi-clock-history" },
    { label:"Cerradas",   val:d.cerradas,    cls:"success",   icon:"bi-check-circle-fill" },
    { label:"Canceladas", val:d.canceladas,  cls:"secondary", icon:"bi-x-circle" },
  ];
  document.getElementById("kpisOTs").innerHTML = kpis.map(k => `
    <div class="col-6 col-md">
      <div class="card text-center py-2 px-1 border-${k.cls} border-2">
        <div class="small text-muted fw-semibold">
          <i class="bi ${k.icon} me-1 text-${k.cls}"></i>${k.label}
        </div>
        <div class="fw-bold fs-3 text-${k.cls}">${(k.val||0).toLocaleString("es-MX")}</div>
      </div>
    </div>`).join("");
}

async function cargarPaginaOTs() {
  const status = document.getElementById("filtOTEstatus")?.value || "0";
  document.getElementById("tablaOTs").innerHTML =
    `<div class="text-center text-muted py-5"><div class="spinner-border spinner-border-sm"></div></div>`;
  try {
    if (status === "0") {
      const start = otsPage * OTS_LIM;
      const [r1, r2] = await Promise.all([
        api(`/api/fracttal/ots/lista?id_status_work_order=1&limit=${OTS_LIM}&start=${start}`),
        api(`/api/fracttal/ots/lista?id_status_work_order=2&limit=${OTS_LIM}&start=${start}`)
      ]);
      const merged = [...(r1.data.items || []), ...(r2.data.items || [])];
      merged.sort((a, b) => new Date(b.event_date || 0) - new Date(a.event_date || 0));
      otsData = {
        total: (r1.data.total || 0) + (r2.data.total || 0),
        items: merged.slice(0, OTS_LIM)
      };
    } else {
      const res = await api(`/api/fracttal/ots/lista?id_status_work_order=${status}&limit=${OTS_LIM}&start=${otsPage * OTS_LIM}`);
      otsData = res.data;
    }
    renderTablaOTs();
    renderPagOTs();
  } catch(e) {
    document.getElementById("tablaOTs").innerHTML =
      `<div class="alert alert-danger small m-0">${e.message}</div>`;
  }
}

function sortearOTs(col) {
  otsSortDir = otsSortCol === col && otsSortDir === "asc" ? "desc" : "asc";
  otsSortCol = col;
  renderTablaOTs();
}

function _thSort(col, label, cls = "") {
  const active = otsSortCol === col;
  const icon   = active ? (otsSortDir === "asc" ? "bi-sort-up-alt" : "bi-sort-down-alt") : "bi-arrow-down-up";
  const op     = active ? "1" : "0.25";
  return `<th class="${cls}" style="cursor:pointer;user-select:none;white-space:nowrap"
              onclick="sortearOTs('${col}')">${label} <i class="bi ${icon}" style="opacity:${op}"></i></th>`;
}

function renderTablaOTs() {
  const busq   = (document.getElementById("buscOT")?.value || "").toLowerCase();
  const status = document.getElementById("filtOTEstatus")?.value || "1";
  const hoy    = new Date();
  let items    = otsData.items || [];

  if (otsModoRango && status !== "0") items = items.filter(o => String(o.id_status_work_order) === String(status));

  if (busq) items = items.filter(o =>
    (o.wo_folio              || "").toLowerCase().includes(busq) ||
    (o.items_log_description || "").toLowerCase().includes(busq) ||
    (o.personnel_description || "").toLowerCase().includes(busq) ||
    (o.description           || "").toLowerCase().includes(busq)
  );

  if (otsEKFiltro) items = items.filter(o => (o.salidaStatus || "sin_recursos") === otsEKFiltro);

  if (otsSortCol) {
    items = [...items].sort((a, b) => {
      let va, vb, r;
      switch (otsSortCol) {
        case "folio":  va = a.wo_folio || ""; vb = b.wo_folio || ""; r = va.localeCompare(vb, "es-MX", {numeric:true}); break;
        case "activo": va = a.items_log_description || a.description || ""; vb = b.items_log_description || b.description || ""; r = va.localeCompare(vb, "es-MX"); break;
        case "tipo":   va = a.tasks_log_task_type_main || ""; vb = b.tasks_log_task_type_main || ""; r = va.localeCompare(vb, "es-MX"); break;
        case "asig":   va = a.personnel_description || a.user_assigned || ""; vb = b.personnel_description || b.user_assigned || ""; r = va.localeCompare(vb, "es-MX"); break;
        case "fecha":  va = a.event_date || ""; vb = b.event_date || ""; r = va < vb ? -1 : va > vb ? 1 : 0; break;
        case "dias":   va = a.event_date ? new Date(a.event_date).getTime() : 0; vb = b.event_date ? new Date(b.event_date).getTime() : 0; r = vb - va; break;
        case "costo":  va = parseFloat(a.total_cost_task) || 0; vb = parseFloat(b.total_cost_task) || 0; r = va - vb; break;
        case "avance": va = a.completed_percentage ?? 0; vb = b.completed_percentage ?? 0; r = va - vb; break;
        default: r = 0;
      }
      return otsSortDir === "asc" ? r : -r;
    });
  }

  otsDisplayed = items;

  document.getElementById("lblOTsPag").textContent = otsModoRango
    ? `${items.length.toLocaleString("es-MX")} OTs${otsEKFiltro ? " (filtradas)" : ""} en rango`
    : `${(otsData.total||0).toLocaleString("es-MX")} OTs · pág. ${otsPage + 1}`;

  if (!items.length) {
    document.getElementById("tablaOTs").innerHTML =
      `<p class="text-muted text-center py-4">Sin resultados.</p>`;
    return;
  }

  const filas = items.map((o, i) => {
    const creada  = o.event_date ? new Date(o.event_date) : null;
    const dias    = creada ? Math.floor((hoy - creada) / 86400000) : null;
    const diasTxt = dias !== null ? dias : "—";
    const diasCls = dias > 30 ? "text-danger fw-bold" : dias > 7 ? "text-warning fw-semibold" : "text-muted";
    const pct     = o.completed_percentage ?? 0;
    const activo  = _esc(o.items_log_description || o.description || "—");
    const tipo    = _esc(o.tasks_log_task_type_main || "");
    const asig    = _esc(o.personnel_description || o.user_assigned || "—");
    const costo   = o.total_cost_task
      ? parseFloat(o.total_cost_task).toLocaleString("es-MX", {style:"currency", currency:"MXN", minimumFractionDigits:0})
      : "—";
    const salidaBadgeMap = {
      completo:        `<span class="badge bg-success ms-1" style="font-size:.6rem">Completa</span>`,
      parcial:         `<span class="badge bg-warning text-dark ms-1" style="font-size:.6rem">Parcial</span>`,
      sin_movimientos: `<span class="badge bg-danger ms-1" style="font-size:.6rem">Sin mov.</span>`,
    };
    const salidaBadge = o.salidaStatus ? (salidaBadgeMap[o.salidaStatus] || "") : "";
    return `<tr style="cursor:pointer" onclick="abrirModalOT(${i})">
      <td class="fw-semibold text-nowrap">${_esc(o.wo_folio || "")}${salidaBadge}</td>
      <td class="small">${activo}</td>
      <td class="small text-muted">${tipo}</td>
      <td class="small">${asig}</td>
      <td class="small text-nowrap text-muted">${creada ? creada.toLocaleDateString("es-MX") : "—"}</td>
      <td class="text-center ${diasCls}">${diasTxt}</td>
      <td class="small text-end text-nowrap">${costo}</td>
      <td style="min-width:80px">
        <div class="progress mb-1" style="height:5px">
          <div class="progress-bar bg-success" style="width:${pct}%"></div>
        </div>
        <div class="text-end text-muted" style="font-size:.7rem">${pct}%</div>
      </td>
    </tr>`;
  }).join("");

  document.getElementById("tablaOTs").innerHTML = `
    <div style="overflow-x:auto">
      <table class="table table-sm table-hover small mb-0">
        <thead class="table-dark">
          <tr>
            ${_thSort("folio",  "Folio")}
            ${_thSort("activo", "Activo / Tarea")}
            ${_thSort("tipo",   "Tipo")}
            ${_thSort("asig",   "Asignado")}
            ${_thSort("fecha",  "Creada")}
            ${_thSort("dias",   "Días",      "text-center")}
            ${_thSort("costo",  "Costo est.","text-end")}
            ${_thSort("avance", "Avance")}
          </tr>
        </thead>
        <tbody>${filas}</tbody>
      </table>
    </div>`;
}

function renderPagOTs() {
  const totalPags = Math.ceil((otsData.total || 0) / OTS_LIM);
  const el = document.getElementById("pagOTs");
  if (totalPags <= 1) { el.innerHTML = ""; return; }
  el.innerHTML = `
    <button class="btn btn-outline-secondary btn-sm" onclick="irPagOTs(${otsPage-1})"
            ${otsPage === 0 ? "disabled" : ""}>
      <i class="bi bi-chevron-left"></i> Anterior
    </button>
    <span class="align-self-center small text-muted">${otsPage+1} / ${totalPags}</span>
    <button class="btn btn-outline-secondary btn-sm" onclick="irPagOTs(${otsPage+1})"
            ${otsPage >= totalPags-1 ? "disabled" : ""}>
      Siguiente <i class="bi bi-chevron-right"></i>
    </button>`;
}

function irPagOTs(pag) { otsPage = pag; cargarPaginaOTs(); }
function cambiarEstadoOTs() {
  if (otsModoRango) { renderTablaOTs(); return; }
  otsPage = 0; otsData = { total:0, items:[] }; cargarPaginaOTs();
}
function filtrarOTs() { renderTablaOTs(); }

function onOTFechaChange() {
  const ini = document.getElementById("otFechaIni").value;
  const fin = document.getElementById("otFechaFin").value;
  const hay = ini && fin;
  document.getElementById("btnBuscarRango").style.display  = hay ? "" : "none";
  document.getElementById("btnLimpiarRango").style.display = hay ? "" : "none";
}

function limpiarRangoOTs() {
  document.getElementById("otFechaIni").value = "";
  document.getElementById("otFechaFin").value = "";
  document.getElementById("btnBuscarRango").style.display  = "none";
  document.getElementById("btnLimpiarRango").style.display = "none";
  otsModoRango = false;
  otsEKFiltro  = null;
  const elKpi = document.getElementById("kpisEK");
  if (elKpi) elKpi.style.display = "none";
  otsPage = 0; otsData = { total:0, items:[] };
  cargarOTs(true);
}

async function buscarOTsRango() {
  const ini    = document.getElementById("otFechaIni").value;
  const fin    = document.getElementById("otFechaFin").value;
  const status = document.getElementById("filtOTEstatus")?.value || "1";
  if (!ini || !fin) return;

  const ini_d = new Date(ini + "T12:00:00");
  const fin_d = new Date(fin + "T12:00:00");
  const dias  = Math.round((fin_d - ini_d) / 86400000) + 1;
  if (dias > 31) {
    toast("El rango máximo es 31 días", "warn"); return;
  }
  if (dias < 1) {
    toast("La fecha de fin debe ser mayor o igual a la de inicio", "warn"); return;
  }

  document.getElementById("tablaOTs").innerHTML =
    `<div class="text-center text-muted py-5">
       <div class="spinner-border spinner-border-sm me-2"></div>
       Consultando ${dias} día${dias > 1 ? "s" : ""} en paralelo…
     </div>`;
  document.getElementById("pagOTs").innerHTML = "";

  try {
    const res = await api(`/api/fracttal/ots/rango?fecha_inicio=${ini}&fecha_fin=${fin}`);
    otsData = res.data;
    otsModoRango = true;
    renderKpisFromItems(otsData.items);
    renderTablaOTs();
    document.getElementById("pagOTs").innerHTML = "";
    calcularSalidasEK(otsData.items);
  } catch(e) {
    document.getElementById("tablaOTs").innerHTML =
      `<div class="alert alert-danger small m-0">${e.message}</div>`;
  }
}

// ─── KPIs Salida EK (integrados en la vista de OTs) ──────────────────────────
let otsEKFiltro  = null;  // "completo" | "parcial" | "sin_movimientos" | "sin_recursos" | null
let otsEKLoading = false;

function clasificarSalidaOT(ft, ekInsumos) {
  const codigos = deduplicarRecursos(parseRecursos(ft?.resources_inventory || "")).filter(r => r.code);
  if (!codigos.length) return "sin_recursos";
  const hayAlguna = codigos.some(r => (ekInsumos?.[r.code] || 0) > 0);
  if (!hayAlguna) return "sin_movimientos";
  return codigos.some(r => (ekInsumos?.[r.code] || 0) < (parseFloat(r.qty) || 0)) ? "parcial" : "completo";
}

function filtrarSalidaEK(key) {
  otsEKFiltro = otsEKFiltro === key ? null : key;
  renderKpisEK(otsData.items || []);
  renderTablaOTs();
}

function renderKpisEK(items) {
  const elKpi = document.getElementById("kpisEK");
  if (!elKpi) return;
  const counts = { completo:0, parcial:0, sin_movimientos:0, sin_recursos:0 };
  (items || []).forEach(o => {
    const s = o.salidaStatus || "sin_recursos";
    if (counts[s] !== undefined) counts[s]++;
  });
  const kpis = [
    { key:"completo",        lbl:"Salida completa",   cls:"success",   icon:"check-circle-fill"          },
    { key:"parcial",         lbl:"Salida parcial",     cls:"warning",   icon:"exclamation-triangle-fill"  },
    { key:"sin_movimientos", lbl:"Sin movimientos EK", cls:"danger",    icon:"x-circle-fill"              },
    { key:"sin_recursos",    lbl:"Sin datos Fracttal", cls:"secondary", icon:"dash-circle"                },
  ];
  elKpi.innerHTML = kpis.map(k => {
    const activo = otsEKFiltro === k.key;
    return `
      <div class="col-6 col-md-3">
        <div class="card text-center py-2 px-1 border-${k.cls} border-2${activo ? " bg-"+k.cls+" bg-opacity-10" : ""}"
             style="cursor:pointer" onclick="filtrarSalidaEK('${k.key}')">
          <div class="small text-muted fw-semibold">
            <i class="bi bi-${k.icon} me-1 text-${k.cls}"></i>${k.lbl}
          </div>
          <div class="fw-bold fs-3 text-${k.cls}">${counts[k.key].toLocaleString("es-MX")}</div>
          ${activo ? `<div class="small text-${k.cls}" style="font-size:.7rem">Filtro activo ×</div>` : ""}
        </div>
      </div>`;
  }).join("");
  elKpi.style.display = "";
}

async function calcularSalidasEK(items) {
  if (otsEKLoading) return;
  otsEKLoading = true;
  otsEKFiltro  = null;
  const elKpi  = document.getElementById("kpisEK");
  if (elKpi) {
    elKpi.style.display = "";
    elKpi.innerHTML = `<div class="col-12 text-center text-muted py-2">
      <div class="spinner-border spinner-border-sm me-2"></div>Calculando salidas en EK…
      <div class="progress mt-2" style="height:4px;max-width:300px;margin:6px auto 0">
        <div class="progress-bar bg-success" id="progEK" style="width:0%;transition:width .4s"></div>
      </div></div>`;
  }

  const conInv   = (items || []).filter(o => parseRecursos(o.resources_inventory || "").some(r => r.code));
  const ekBatch  = {};
  const EK_CHUNK = 30;

  for (let bi = 0; bi < conInv.length; bi += EK_CHUNK) {
    const chunk = conInv.slice(bi, bi + EK_CHUNK).map(o => o.wo_folio);
    let part = {};
    for (let attempt = 0; attempt < 2; attempt++) {
      try { part = await api(`/api/enkontrol/insumos_batch?folios=${chunk.join(",")}`); break; }
      catch(_) { if (attempt === 0) await new Promise(r => setTimeout(r, 500)); }
    }
    Object.assign(ekBatch, part);
    const pct = Math.min(Math.round(((bi + EK_CHUNK) / conInv.length) * 100), 100);
    const pb  = document.getElementById("progEK");
    if (pb) pb.style.width = pct + "%";
  }

  (items || []).forEach(o => { o.salidaStatus = clasificarSalidaOT(o, ekBatch[o.wo_folio] || {}); });
  renderKpisEK(items);
  renderTablaOTs();
  otsEKLoading = false;
}



function parseRecursos(txt) {
  if (!txt) return [];
  return txt.split(/;\s*/).map(s => {
    const m = s.match(/^\(([^)]+)\)\s+(.+?)\s+\{\s*(.+?)\s*\}/);
    if (m) return { qty: m[1].trim(), desc: m[2].trim(), code: m[3].trim() };
    return { qty: "", desc: s.trim(), code: "" };
  }).filter(r => r.desc);
}

function deduplicarRecursos(arr) {
  const seen = new Map();
  arr.forEach(r => {
    const key = r.code || ("__" + r.desc);
    const q   = parseFloat(r.qty) || 0;
    if (seen.has(key)) { seen.get(key).qtyNum += q; }
    else               { seen.set(key, { ...r, qtyNum: q }); }
  });
  return [...seen.values()].map(r => ({
    ...r, qty: r.qtyNum % 1 === 0 ? String(r.qtyNum) : r.qtyNum.toFixed(2)
  }));
}

function toggleEkMov(movId) {
  const rows  = document.querySelectorAll(`.ekd-${movId}`);
  const chev  = document.getElementById(`chev-${movId}`);
  const isOpen = rows.length > 0 && rows[0].style.display !== "none";
  rows.forEach(r => r.style.display = isOpen ? "none" : "");
  if (chev) chev.style.transform = isOpen ? "" : "rotate(90deg)";
}

function renderKpisFromItems(items) {
  const c = { 1:0, 2:0, 3:0, 4:0 };
  (items || []).forEach(o => { const s = o.id_status_work_order; if (c[s] !== undefined) c[s]++; });
  renderKpisOTs({ abiertas: c[1], en_proceso: c[2], cerradas: c[3], canceladas: c[4] });
}

async function abrirModalOT(idxOrObj) {
  const myGen = ++modalOTGen;
  const o = (idxOrObj !== null && typeof idxOrObj === "object") ? idxOrObj : otsDisplayed[idxOrObj];
  if (!o) return;
  const stMap = { 1:{lbl:"Abierta",cls:"danger"}, 2:{lbl:"En Proceso",cls:"warning"}, 3:{lbl:"Cerrada",cls:"success"}, 4:{lbl:"Cancelada",cls:"secondary"} };
  const st     = stMap[o.id_status_work_order] || { lbl:"Desconocido", cls:"secondary" };
  const pct    = o.completed_percentage ?? 0;
  const fCrea  = o.event_date       ? new Date(o.event_date).toLocaleDateString("es-MX")       : "—";
  const fMant  = o.date_maintenance ? new Date(o.date_maintenance).toLocaleDateString("es-MX") : "—";
  const grupos = [o.groups_description, o.groups_1_description, o.groups_2_description].filter(Boolean).join(" › ");
  const costo  = o.total_cost_task  ? `$${Number(o.total_cost_task).toLocaleString("es-MX",{minimumFractionDigits:2})}` : "—";

  document.getElementById("otDetalleTitulo").innerHTML =
    `${_esc(o.wo_folio || "OT")} <span class="badge bg-${st.cls} ms-2 fs-6">${st.lbl}</span>`;

  const invItems = parseRecursos(o.resources_inventory);
  const hrItems  = parseRecursos(o.resources_hours);
  const hrHuman  = parseRecursos(o.resources_human_resources);
  const hrSrv    = parseRecursos(o.resources_services);
  const invDed   = deduplicarRecursos(invItems);
  const hayRec   = invDed.length || hrItems.length || hrHuman.length || hrSrv.length;

  const ekqId  = code => `ekq-${(code || "").replace(/[^a-zA-Z0-9]/g, "_")}`;
  const filaRec = (tipo, arr, ekSpinner) => arr.map(r => {
    const ekCell = ekSpinner && r.code
      ? `<td class="text-center small" id="${ekqId(r.code)}"><span class="text-muted" style="font-size:.7rem">…</span></td>`
      : `<td class="text-center text-muted small">—</td>`;
    return `<tr>
      <td class="text-nowrap text-muted">${tipo}</td>
      <td class="text-center fw-semibold">${_esc(r.qty)}</td>
      <td>${_esc(r.desc)}</td>
      <td class="text-muted text-nowrap small">${_esc(r.code)}</td>
      ${ekCell}
    </tr>`;
  }).join("");

  document.getElementById("otDetalleBody").innerHTML = `
    <div class="row g-3 p-3">
      <div class="col-12">
        <div class="text-muted small fw-semibold mb-1">ACTIVO / EQUIPO</div>
        <div class="fw-medium">${_esc(o.items_log_description || "—")}</div>
        ${grupos ? `<div class="text-muted small mt-1"><i class="bi bi-diagram-3 me-1"></i>${_esc(grupos)}</div>` : ""}
      </div>
      <div class="col-md-6">
        <div class="text-muted small fw-semibold mb-1">TIPO</div>
        <div>${_esc(o.tasks_log_task_type_main || "—")}</div>
      </div>
      <div class="col-md-6">
        <div class="text-muted small fw-semibold mb-1">FECHA CREACIÓN</div>
        <div>${fCrea}</div>
      </div>
      ${o.description ? `
      <div class="col-12">
        <div class="text-muted small fw-semibold mb-1">DESCRIPCIÓN / SOLICITUD</div>
        <div class="bg-light rounded p-2 small">${_esc(o.description)}</div>
      </div>` : ""}
      <div class="col-md-6">
        <div class="text-muted small fw-semibold mb-1">RESPONSABLE</div>
        <div>${_esc(o.personnel_description || "—")}</div>
      </div>
      <div class="col-md-6">
        <div class="text-muted small fw-semibold mb-1">TÉCNICO ASIGNADO</div>
        <div>${_esc(o.user_assigned || "—")}</div>
      </div>
      <div class="col-md-6">
        <div class="text-muted small fw-semibold mb-1">FECHA PROGRAMADA</div>
        <div>${fMant}</div>
      </div>
      <div class="col-md-6">
        <div class="text-muted small fw-semibold mb-1">COSTO ESTIMADO</div>
        <div>${costo}</div>
      </div>
      <div class="col-12">
        <div class="text-muted small fw-semibold mb-1">AVANCE</div>
        <div class="progress" style="height:12px">
          <div class="progress-bar bg-success" role="progressbar" style="width:${pct}%"></div>
        </div>
        <div class="text-end small text-muted mt-1">${pct}%</div>
      </div>
      ${hayRec ? `
      <div class="col-12">
        <div class="text-muted small fw-semibold mb-2">RECURSOS SOLICITADOS</div>
        <div style="overflow-x:auto">
          <table class="table table-sm table-bordered small mb-0">
            <thead class="table-light">
              <tr>
                <th class="text-nowrap">Tipo</th>
                <th class="text-center">Cant.</th>
                <th>Descripción</th>
                <th>Código</th>
                <th class="text-center text-nowrap">Salida EK</th>
              </tr>
            </thead>
            <tbody>
              ${filaRec("Inventario", invDed,   true)}
              ${filaRec("Horas",      hrItems,  false)}
              ${filaRec("Personal",   hrHuman,  false)}
              ${filaRec("Servicio",   hrSrv,    false)}
            </tbody>
          </table>
        </div>
      </div>` : ""}
      <div class="col-12" id="otEkSec">
        <div class="text-muted small fw-semibold mb-1">MOVIMIENTOS EN ENKONTROL</div>
        <div class="text-muted small">
          <div class="spinner-border spinner-border-sm me-1"></div>Consultando…
        </div>
      </div>
    </div>`;

  new bootstrap.Modal(document.getElementById("modalOTDetalle")).show();

  // Carga asíncrona de movimientos Enkontrol
  try {
    const folio  = o.wo_folio;
    const ekData = await api(`/api/ot_enkontrol?folio=${encodeURIComponent(folio)}`);
    if (modalOTGen !== myGen) return;   // modal replaced while fetching
    const ekEl = document.getElementById("otEkSec");
    if (!ekEl) return;

    if (!ekData || !ekData.length) {
      ekEl.innerHTML = `
        <div class="text-muted small fw-semibold mb-1">MOVIMIENTOS EN ENKONTROL</div>
        <div class="alert alert-warning py-2 px-3 small mb-0">
          <i class="bi bi-exclamation-triangle-fill me-1"></i>
          Sin salidas registradas en Enkontrol para ${_esc(folio)}
        </div>`;
    } else {
      const filas = ekData.map((m, idx) => {
        const movId  = `m${idx}`;
        const total  = m.total ? `$${Number(m.total).toLocaleString("es-MX",{minimumFractionDigits:2})}` : "—";
        const insArr = [].concat(m.insumos || []);
        const hasIns = insArr.length > 0;
        const insRows = insArr.map(ins => {
          const cant = Number(ins.cantidad || 0);
          const imp  = ins.importe ? `$${Number(ins.importe).toLocaleString("es-MX",{minimumFractionDigits:2})}` : "—";
          return `<tr class="table-light ekd-${movId}" style="display:none">
            <td class="text-muted ps-4" style="font-size:.75rem">${_esc(ins.insumo)}</td>
            <td colspan="2" style="font-size:.75rem">${_esc(ins.descripcion)}</td>
            <td class="text-center" style="font-size:.75rem">${cant % 1 === 0 ? cant : cant.toFixed(2)} ${_esc(ins.unidad)}</td>
            <td class="text-end" style="font-size:.75rem">${imp}</td>
          </tr>`;
        }).join("");
        return `<tr class="fw-semibold${hasIns ? " table-hover" : ""}"${hasIns ? ` style="cursor:pointer" onclick="toggleEkMov('${movId}')"` : ""}>
          <td class="text-nowrap small">${hasIns ? `<i class="bi bi-chevron-right me-1" id="chev-${movId}" style="font-size:.7rem;transition:transform .2s"></i>` : ""}${_esc(m.fecha)}</td>
          <td class="text-center small">${_esc(m.almacen)}</td>
          <td class="text-center small text-muted">${_esc(m.tipo_mov)}</td>
          <td class="text-end small">${total}</td>
          <td class="small text-muted">${_esc(m.comentarios)}</td>
        </tr>${insRows}`;
      }).join("");
      ekEl.innerHTML = `
        <div class="text-muted small fw-semibold mb-2">MOVIMIENTOS EN ENKONTROL</div>
        <div class="alert alert-success py-2 px-3 small mb-2">
          <i class="bi bi-check-circle-fill me-1"></i>
          ${ekData.length} salida${ekData.length > 1 ? "s" : ""} registrada${ekData.length > 1 ? "s" : ""} en Enkontrol
          <span class="text-muted ms-1" style="font-size:.75rem">(clic en cada fila para ver insumos)</span>
        </div>
        <div style="overflow-x:auto">
          <table class="table table-sm table-bordered small mb-0">
            <thead class="table-dark">
              <tr>
                <th>Fecha</th><th class="text-center">Almacén</th>
                <th class="text-center">Tipo</th><th class="text-end">Total</th>
                <th>Comentarios</th>
              </tr>
            </thead>
            <tbody>${filas}</tbody>
          </table>
        </div>`;
    }

    // Actualizar columna "Salida EK" en tabla de recursos solicitados
    const ekByCode = {};
    (ekData || []).forEach(m => {
      [].concat(m.insumos || []).forEach(ins => {
        if (ins.insumo) ekByCode[ins.insumo] = (ekByCode[ins.insumo] || 0) + Number(ins.cantidad || 0);
      });
    });
    invDed.forEach(r => {
      if (!r.code) return;
      const el = document.getElementById(ekqId(r.code));
      if (!el) return;
      const reqQty = parseFloat(r.qty) || 0;
      const q      = ekByCode[r.code] || 0;
      const qStr   = q % 1 === 0 ? String(q) : q.toFixed(2);
      el.innerHTML = q <= 0
        ? `<span class="text-muted">0</span>`
        : q < reqQty
          ? `<span class="fw-semibold text-danger">${qStr}</span>`
          : `<span class="fw-semibold text-success">${qStr}</span>`;
    });
  } catch(e) {
    if (modalOTGen !== myGen) return;
    const ekEl = document.getElementById("otEkSec");
    if (ekEl) ekEl.innerHTML = `
      <div class="text-muted small fw-semibold mb-1">MOVIMIENTOS EN ENKONTROL</div>
      <div class="text-muted small text-danger"><i class="bi bi-x-circle me-1"></i>${_esc(e.message)}</div>`;
  }
}

async function toggleInsumosMov(numero, almacen, tipoMov, clickedRow) {
  const uid       = `${numero}_${almacen}`;
  const expandRow = document.getElementById(`insumosMovRow${uid}`);
  const contentEl = document.getElementById(`insumosMovContent${uid}`);
  const chevron   = document.getElementById(`chevMov${uid}`);
  const isOpen    = expandRow.style.display !== "none";

  if (isOpen) {
    expandRow.style.display = "none";
    chevron.className = "bi bi-chevron-down ms-1 text-muted";
    return;
  }

  expandRow.style.display = "";
  chevron.className = "bi bi-chevron-up ms-1 text-muted";

  if (contentEl.dataset.loaded) return;
  contentEl.dataset.loaded = "1";
  contentEl.innerHTML = `<div class="text-center text-muted py-2">
    <div class="spinner-border spinner-border-sm"></div> Cargando insumos…</div>`;

  try {
    const data    = await api(`/api/movimientos/insumos?numero=${numero}&almacen=${almacen}&tipo_mov=${tipoMov}`);
    const insumos = data.insumos || [];
    if (!insumos.length) {
      contentEl.innerHTML = `<div class="text-muted small text-center py-2">Sin insumos registrados.</div>`;
      return;
    }
    contentEl.innerHTML = `
      <table class="table table-sm table-bordered small mb-0" style="font-size:.78rem">
        <thead class="table-secondary">
          <tr>
            <th style="width:70px">Insumo</th>
            <th>Descripción</th>
            <th style="width:55px">Unidad</th>
            <th class="text-end" style="width:90px">Cantidad</th>
            <th class="text-end" style="width:95px">Precio</th>
            <th class="text-end" style="width:100px">Importe</th>
          </tr>
        </thead>
        <tbody>
          ${insumos.map(i => `<tr>
            <td class="text-muted">${i.insumo}</td>
            <td>${_esc(i.descripcion)}</td>
            <td class="text-muted text-center">${_esc(i.unidad)}</td>
            <td class="text-end">${(i.cantidad ?? 0).toLocaleString("es-MX",
              {minimumFractionDigits:2, maximumFractionDigits:4})}</td>
            <td class="text-end">${(i.precio ?? 0).toLocaleString("es-MX",
              {minimumFractionDigits:2, maximumFractionDigits:6})}</td>
            <td class="text-end">${fmtM(i.importe)}</td>
          </tr>`).join("")}
        </tbody>
      </table>`;
  } catch(e) {
    contentEl.innerHTML = `<div class="text-danger small p-2">${e.message}</div>`;
  }
}

// ─── Cambiar contraseña ───────────────────────────────────────────────────────
function abrirModalCambiarPwd() {
  ["inpPwdActual","inpPwdNueva","inpPwdConfirm"].forEach(id =>
    document.getElementById(id).value = "");
  document.getElementById("cambiarPwdError").style.display = "none";
  new bootstrap.Modal(document.getElementById("modalCambiarPwd")).show();
}

async function confirmarCambiarPwd() {
  const actual   = document.getElementById("inpPwdActual").value;
  const nueva    = document.getElementById("inpPwdNueva").value;
  const confirma = document.getElementById("inpPwdConfirm").value;
  const errEl    = document.getElementById("cambiarPwdError");
  errEl.style.display = "none";
  if (!nueva) { errEl.textContent = "La nueva contraseña no puede estar vacía."; errEl.style.display=""; return; }
  if (nueva !== confirma) { errEl.textContent = "Las contraseñas no coinciden."; errEl.style.display=""; return; }
  try {
    await api("/api/config/password", { method:"PUT", body: JSON.stringify({actual, nueva}) });
    bootstrap.Modal.getInstance(document.getElementById("modalCambiarPwd")).hide();
    toast("Contraseña actualizada");
  } catch(e) {
    errEl.textContent = e.message;
    errEl.style.display = "";
  }
}
