"""
Dashboard Almacenes — API Flask + servidor de archivos estáticos.
Los datos vienen del cache (JSON/SQLite) poblado por RefrescarDatos.ps1.
"""
import json, os, re, subprocess, traceback, urllib.request, uuid
from flask import Flask, jsonify, request, send_from_directory, send_file

import db
import queries

app = Flask(__name__, static_folder="static", static_url_path="")

BASE_DIR       = os.path.abspath(os.path.dirname(__file__) or ".")
JSON_CACHE     = os.path.join(BASE_DIR, "cache_datos.json")
PS1_REFRESH    = os.path.join(BASE_DIR, "RefrescarDatos.ps1")
EVIDENCIAS_DIR = os.path.join(BASE_DIR, "evidencias")
os.makedirs(EVIDENCIAS_DIR, exist_ok=True)
FRACTAAL_URL   = "http://127.0.0.1:5002"

db.init_db()


# ─── Helpers ────────────────────────────────────────────────────────────────

def _cargar_cache_json():
    """Al arrancar, si existe cache_datos.json y SQLite está vacío, importa el JSON."""
    if not os.path.exists(JSON_CACHE):
        return
    try:
        with open(JSON_CACHE, encoding="utf-8-sig") as f:
            data = json.load(f)
        for clave, valor in data.items():
            db.cache_set(clave, valor)
        print(f"[cache] Importado JSON: {list(data.keys())}")
    except Exception as e:
        print(f"[cache] Aviso al cargar JSON: {e}")


_cargar_cache_json()


def _parse_evidencias(val):
    """Convierte el campo evidencia (string o JSON array) en lista de nombres."""
    if not val:
        return []
    s = str(val).strip()
    if s.startswith("["):
        try:
            return [n for n in json.loads(s) if n]
        except Exception:
            pass
    return [s] if s else []


def err(msg, code=400):
    return jsonify({"error": msg}), code

def ok(data):
    return jsonify(data)


# ─── Frontend ───────────────────────────────────────────────────────────────

@app.route("/")
def index():
    return send_from_directory("static", "index.html")


# ─── Estado del cache ───────────────────────────────────────────────────────

@app.route("/api/cache/info")
def api_cache_info():
    try:
        return ok(db.cache_info())
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/cache/refrescar", methods=["POST"])
def api_refrescar():
    """Ejecuta RefrescarDatos.ps1 en PowerShell 32-bit (sincrónico) y recarga el cache."""
    try:
        ps32 = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        result = subprocess.run(
            [ps32, "-NonInteractive", "-File", PS1_REFRESH,
             "-DBPath", os.path.join(BASE_DIR, "almacenes.db")],
            cwd=BASE_DIR, capture_output=True, text=True, timeout=180
        )
        _cargar_cache_json()   # importa el JSON recién generado a SQLite
        salida = result.stdout[-800:] if result.stdout else ""
        return ok({"mensaje": "Datos actualizados desde Enkontrol", "detalle": salida})
    except subprocess.TimeoutExpired:
        return err("El refresco tardó demasiado (>3 min). Intenta de nuevo.", 504)
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Catálogo de almacenes ──────────────────────────────────────────────────

@app.route("/api/almacenes")
def api_almacenes():
    try:
        return ok(queries.get_almacenes())
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Datos en tiempo real (desde cache) ────────────────────────────────────

@app.route("/api/realtime/general")
def rt_general():
    try:
        reg_param = request.args.get("region")
        if reg_param:
            regiones = [int(x) for x in reg_param.split(",")]
            return ok(queries.resumen_general_filtrado(regiones))
        return ok(queries.clasificar_inventario("general"))
    except Exception:
        return err(traceback.format_exc(), 500)

@app.route("/api/realtime/maquinaria")
def rt_maquinaria():
    try:
        return ok(queries.clasificar_inventario("maquinaria"))
    except Exception:
        return err(traceback.format_exc(), 500)

@app.route("/api/realtime/obras")
def rt_obras():
    """
    Parámetros opcionales:
      ?region=0,1,2   → filtrar por num_region (0=Default,1=Atisa,2=Unidad Satélite)
      ?almacen=123    → filtrar por almacén específico
      ?cc=CAW         → filtrar por CC (requiere almacen)
    """
    try:
        reg_param = request.args.get("region")
        alm_param = request.args.get("almacen")
        cc_param  = request.args.get("cc")
        regiones  = [int(x) for x in reg_param.split(",")] if reg_param else None
        almacen   = int(alm_param) if alm_param else None
        return ok(queries.resumen_obras(regiones, almacen, cc_param))
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Semanas ────────────────────────────────────────────────────────────────

@app.route("/api/obras/almacenes")
def api_obras_almacenes():
    """Lista de almacenes únicos de obras (para el selector). Filtra por ?region=0,1,2"""
    try:
        reg_param = request.args.get("region")
        regiones  = [int(x) for x in reg_param.split(",")] if reg_param else None
        return ok(queries.lista_almacenes_obras(regiones))
    except Exception:
        return err(traceback.format_exc(), 500)

@app.route("/api/obras/ccs")
def api_obras_ccs():
    """CCs disponibles para un almacén dado. ?almacen=123"""
    try:
        alm = int(request.args.get("almacen", 0))
        obras = queries.resumen_obras(almacen=alm)
        seen: dict[str, dict] = {}
        for o in obras:
            cc = o["cc"]
            if cc not in seen:
                seen[cc] = {"cc": cc, "region": o.get("region", "DEFAULT"), "nombre": o.get("cc_nombre", "")}
        return ok(sorted(seen.values(), key=lambda x: x["cc"]))
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/semanas", methods=["GET"])
def api_listar_semanas():
    return ok(db.listar_semanas())

@app.route("/api/semanas", methods=["POST"])
def api_crear_semana():
    body          = request.get_json(force=True) or {}
    numero        = body.get("numero_semana")
    fecha_ini     = body.get("fecha_inicio")
    fecha_fin     = body.get("fecha_fin")
    usuario       = body.get("usuario", "auditor")
    almacenes_sel = body.get("almacenes_sel", [])

    if not all([numero, fecha_ini, fecha_fin]):
        return err("Faltan: numero_semana, fecha_inicio, fecha_fin")
    if not almacenes_sel:
        return err("Selecciona al menos un almacén")

    try:
        # 1. Ejecutar CapturarSemana.ps1 para los almacenes seleccionados
        alm_str   = ",".join(str(a) for a in almacenes_sel)
        out_file  = os.path.join(BASE_DIR, "captura_temp.json")
        cap_ps1   = os.path.join(BASE_DIR, "CapturarSemana.ps1")
        ps32      = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        result    = subprocess.run(
            [ps32, "-NonInteractive", "-File", cap_ps1,
             "-Almacenes", alm_str, "-OutFile", out_file],
            cwd=BASE_DIR, capture_output=True, text=True, timeout=300
        )
        if not os.path.exists(out_file):
            return err(f"Error en captura PS1:\n{result.stderr[-600:]}", 500)

        with open(out_file, encoding="utf-8-sig") as f:
            captura = json.load(f)
        os.remove(out_file)

        insumos           = captura.get("insumos", [])
        sobrante_general  = captura.get("sobrante_general", 0) or 0

        # 2. Crear semana
        semana_id = db.crear_semana(numero, fecha_ini, fecha_fin, usuario)

        # 3. Guardar configuración de almacenes
        db.guardar_semana_config(semana_id, almacenes_sel)

        # 4. Guardar snapshot por insumo
        db.guardar_semana_insumos(semana_id, insumos)

        # 5. Agregar snapshots de resumen por tipo (compatibilidad con vistas antiguas)
        ALM_GEN = {1}
        ALM_MAQ = {200, 368, 378}
        for tipo, alm_set in [("general", ALM_GEN), ("maquinaria", ALM_MAQ)]:
            alms_tipo = [a for a in almacenes_sel if a in alm_set]
            if alms_tipo:
                snap = db.resumen_semana_insumos(semana_id, almacenes=alms_tipo)
                if tipo == "general":
                    snap["sobrante"] = round(sobrante_general, 2)
                    t = snap.get("total", 0)
                    snap["pct_sobrante"] = round(sobrante_general / t * 100, 2) if t > 0 else 0
                else:
                    snap["sobrante"] = 0; snap["pct_sobrante"] = 0
                db.guardar_snapshot_almacen(semana_id, tipo, snap)

        # 6. Guardar snapshot obras (almacenes que no son General ni Maquinaria)
        alm_obras = [a for a in almacenes_sel if a not in ALM_GEN | ALM_MAQ]
        if alm_obras:
            vistos: dict[tuple, dict] = {}
            for ins in insumos:
                if ins["almacen"] in alm_obras:
                    key = (ins["almacen"], ins.get("cc","").strip())
                    if key not in vistos:
                        vistos[key] = {"almacen": ins["almacen"],
                                       "descripcion": "", "cc": key[1], "valor_ek": 0}
                    vistos[key]["valor_ek"] = round(vistos[key]["valor_ek"] + ins.get("valor",0), 2)
            db.guardar_snapshot_obras(semana_id, list(vistos.values()))

        return ok({"semana_id": semana_id,
                   "mensaje": "Semana creada con datos frescos de Enkontrol",
                   "n_insumos": len(insumos)})
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/semanas/<int:sid>")
def api_semana(sid):
    sem = db.obtener_semana(sid)
    if not sem:
        return err("Semana no encontrada", 404)
    config = db.obtener_semana_config(sid)
    alms_detalle = db.almacenes_en_semana(sid)
    return ok({
        "semana":          sem,
        "config":          config,
        "tiene_insumos":   len(alms_detalle) > 0,
        "almacenes_detalle": alms_detalle,
        "general":         db.obtener_snapshot_almacen(sid, "general"),
        "maquinaria":      db.obtener_snapshot_almacen(sid, "maquinaria"),
        "maquinaria_agg":  db.obtener_snapshot_json(sid, "maquinaria_agg") or [],
        "obras":           db.listar_obras_semana(sid),
        "obras_resumen":   db.resumen_obras_semana(sid),
    })


# ─── Almacenes activos (st_ppto <> 'T') ────────────────────────────────────

@app.route("/api/almacenes/activos")
def api_almacenes_activos():
    """CCs activos desde cache. Fallback a obras cache si ccs_activos aún no existe."""
    try:
        data = db.cache_get("ccs_activos")
        if not data:
            excl = {1, 200, 368, 378}
            obras = db.cache_get("obras") or []
            seen: dict[int, dict] = {}
            for o in obras:
                alm = o["almacen"]
                if alm not in excl and alm not in seen:
                    seen[alm] = {
                        "almacen":    alm,
                        "alm_desc":   o["descripcion"],
                        "cc":         o.get("cc", ""),
                        "cc_nombre":  o.get("cc_nombre", ""),
                        "num_region": o.get("num_region", 0),
                        "region":     o.get("region", "DEFAULT"),
                    }
            data = sorted(seen.values(), key=lambda x: x["alm_desc"])
        return ok(data)
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Insumos por semana (nuevo flujo) ───────────────────────────────────────

@app.route("/api/semanas/<int:sid>/insumos")
def api_semana_insumos(sid):
    """
    Insumos snapshot de una semana.
    ?almacen=ID  ?cc=CC  ?categoria=normal|lento|obsoleto
    """
    try:
        alm      = request.args.get("almacen")
        alms_str = request.args.get("almacenes")
        cc       = request.args.get("cc")
        cat      = request.args.get("categoria")
        almacen  = int(alm) if alm else None
        almacenes = [int(x) for x in alms_str.split(",") if x.strip().isdigit()] if alms_str else None
        insumos  = db.listar_semana_insumos(sid, almacen, cc, cat, almacenes=almacenes)
        resumen  = db.resumen_semana_insumos(sid, almacen, cc, almacenes=almacenes)
        return ok({"insumos": insumos, "resumen": resumen})
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/semanas/<int:sid>/ccs")
def api_semana_ccs(sid):
    """CCs disponibles en un almacén de la semana. ?almacen=ID"""
    try:
        alm = int(request.args.get("almacen", 0))
        return ok(db.ccs_en_semana(sid, alm))
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Maquinaria: resumen filtrado, CCs, Top 20 ──────────────────────────────

@app.route("/api/maquinaria/resumen")
def api_maquinaria_resumen():
    try:
        alm_param = request.args.get("almacenes")
        cc_param  = request.args.get("cc")
        reg_param = request.args.get("region")
        almacenes = [int(x) for x in alm_param.split(",")] if alm_param else None
        ccs       = [x.strip() for x in cc_param.split(",")] if cc_param else None
        regiones  = [int(x) for x in reg_param.split(",")] if reg_param else None
        return ok(queries.resumen_maquinaria(almacenes, ccs, regiones))
    except Exception:
        return err(traceback.format_exc(), 500)

@app.route("/api/maquinaria/ccs")
def api_maquinaria_ccs():
    try:
        alm_param = request.args.get("almacenes")
        reg_param = request.args.get("region")
        almacenes = [int(x) for x in alm_param.split(",")] if alm_param else None
        regiones  = [int(x) for x in reg_param.split(",")] if reg_param else None
        return ok(queries.get_maquinaria_ccs(almacenes, regiones))
    except Exception:
        return err(traceback.format_exc(), 500)

@app.route("/api/movimientos")
def api_movimientos():
    try:
        alm_param = request.args.get("almacenes", "")
        mes       = request.args.get("mes", "0")
        ano       = request.args.get("ano", "0")
        if not alm_param or mes == "0" or ano == "0":
            return err("Faltan parámetros: almacenes, mes, ano")
        ps32 = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        ps1  = os.path.join(BASE_DIR, "MovimientosMes.ps1")
        result = subprocess.run(
            [ps32, "-NonInteractive", "-File", ps1,
             "-Almacenes", alm_param, "-Mes", mes, "-Ano", ano],
            cwd=BASE_DIR, capture_output=True, text=True, timeout=60
        )
        raw = (result.stdout or "").strip().lstrip("﻿")
        if not raw:
            return err(f"Sin datos del script: {result.stderr[-400:]}", 500)
        return ok(json.loads(raw))
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/movimientos/detalle")
def api_movimientos_detalle():
    try:
        alm_param = request.args.get("almacenes", "")
        mes       = request.args.get("mes", "0")
        ano       = request.args.get("ano", "0")
        tipo_mov  = request.args.get("tipo_mov", "-1")
        if not alm_param or mes == "0" or ano == "0" or tipo_mov == "-1":
            return err("Faltan parámetros: almacenes, mes, ano, tipo_mov")
        ps32 = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        ps1  = os.path.join(BASE_DIR, "MovimientosMes.ps1")
        result = subprocess.run(
            [ps32, "-NonInteractive", "-File", ps1,
             "-Almacenes", alm_param, "-Mes", mes, "-Ano", ano, "-TipoMov", tipo_mov],
            cwd=BASE_DIR, capture_output=True, text=True, timeout=60
        )
        raw = (result.stdout or "").strip().lstrip("﻿")
        if not raw:
            return err(f"Sin datos del script: {result.stderr[-400:]}", 500)
        return ok(json.loads(raw))
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/movimientos/insumos")
def api_movimientos_insumos():
    try:
        numero   = request.args.get("numero",   "-1")
        almacen  = request.args.get("almacen",  "-1")
        tipo_mov = request.args.get("tipo_mov", "-1")
        if numero == "-1" or almacen == "-1" or tipo_mov == "-1":
            return err("Faltan parámetros: numero, almacen, tipo_mov")
        ps32 = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        ps1  = os.path.join(BASE_DIR, "MovimientosMes.ps1")
        result = subprocess.run(
            [ps32, "-NonInteractive", "-File", ps1,
             "-Numero", numero, "-AlmDet", almacen, "-TipoMovDet", tipo_mov],
            cwd=BASE_DIR, capture_output=True, text=True, timeout=30
        )
        raw = (result.stdout or "").strip().lstrip("﻿")
        if not raw:
            return err(f"Sin datos del script: {result.stderr[-400:]}", 500)
        return ok(json.loads(raw))
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/top20")
def api_top20():
    try:
        tipo      = request.args.get("tipo", "maquinaria")
        alm_param = request.args.get("almacenes")
        cc_param  = request.args.get("cc")
        cat       = request.args.get("categoria")
        reg_param = request.args.get("region")
        almacenes = [int(x) for x in alm_param.split(",")] if alm_param else None
        ccs       = [x.strip() for x in cc_param.split(",")] if cc_param else None
        regiones  = [int(x) for x in reg_param.split(",")] if reg_param else None
        return ok(queries.top20_insumos(tipo, almacenes, ccs, cat, regiones))
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Eliminar semana ────────────────────────────────────────────────────────

@app.route("/api/semanas/<int:sid>", methods=["DELETE"])
def api_eliminar_semana(sid):
    try:
        body = request.get_json(force=True) or {}
        if not db.verify_password(body.get("password", "")):
            return err("Contraseña incorrecta", 403)
        db.eliminar_semana(sid)
        return ok({"mensaje": "Semana eliminada"})
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/semanas/<int:sid>/recalcular", methods=["PUT"])
def api_recalcular_semana(sid):
    sem = db.obtener_semana(sid)
    if not sem:
        return err("Semana no encontrada", 404)
    if not db.semana_editable(sid):
        return err("La semana ya cerró y no puede modificarse", 403)
    body          = request.get_json(force=True) or {}
    almacenes_sel = body.get("almacenes_sel", [])
    if not almacenes_sel:
        return err("Selecciona al menos un almacén")
    try:
        alm_str  = ",".join(str(a) for a in almacenes_sel)
        out_file = os.path.join(BASE_DIR, "captura_temp.json")
        cap_ps1  = os.path.join(BASE_DIR, "CapturarSemana.ps1")
        ps32     = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        result   = subprocess.run(
            [ps32, "-NonInteractive", "-File", cap_ps1,
             "-Almacenes", alm_str, "-OutFile", out_file],
            cwd=BASE_DIR, capture_output=True, text=True, timeout=300
        )
        if not os.path.exists(out_file):
            return err(f"Error en captura PS1:\n{result.stderr[-600:]}", 500)
        with open(out_file, encoding="utf-8-sig") as f:
            captura = json.load(f)
        os.remove(out_file)
        insumos          = captura.get("insumos", [])
        sobrante_general = captura.get("sobrante_general", 0) or 0
        db.borrar_datos_semana(sid)
        db.guardar_semana_config(sid, almacenes_sel)
        db.guardar_semana_insumos(sid, insumos)
        ALM_GEN = {1}
        ALM_MAQ = {200, 368, 378}
        for tipo, alm_set in [("general", ALM_GEN), ("maquinaria", ALM_MAQ)]:
            alms_tipo = [a for a in almacenes_sel if a in alm_set]
            if alms_tipo:
                snap = db.resumen_semana_insumos(sid, almacenes=alms_tipo)
                if tipo == "general":
                    snap["sobrante"] = round(sobrante_general, 2)
                    t = snap.get("total", 0)
                    snap["pct_sobrante"] = round(sobrante_general / t * 100, 2) if t > 0 else 0
                else:
                    snap["sobrante"] = 0; snap["pct_sobrante"] = 0
                db.guardar_snapshot_almacen(sid, tipo, snap)
        alm_obras = [a for a in almacenes_sel if a not in ALM_GEN | ALM_MAQ]
        if alm_obras:
            vistos: dict[tuple, dict] = {}
            for ins in insumos:
                if ins["almacen"] in alm_obras:
                    key = (ins["almacen"], ins.get("cc", "").strip())
                    if key not in vistos:
                        vistos[key] = {"almacen": ins["almacen"],
                                       "descripcion": "", "cc": key[1], "valor_ek": 0}
                    vistos[key]["valor_ek"] = round(vistos[key]["valor_ek"] + ins.get("valor", 0), 2)
            db.guardar_snapshot_obras(sid, list(vistos.values()))
        return ok({"semana_id": sid, "mensaje": "Semana recalculada", "n_insumos": len(insumos)})
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/config/password", methods=["PUT"])
def api_cambiar_password():
    body   = request.get_json(force=True)
    actual = body.get("actual", "")
    nueva  = body.get("nueva", "")
    if not db.verify_password(actual):
        return err("Contraseña actual incorrecta", 403)
    if not nueva:
        return err("La nueva contraseña no puede estar vacía")
    db.change_password(nueva)
    return ok({"mensaje": "Contraseña actualizada"})


# ─── Auditoría de obras ─────────────────────────────────────────────────────

@app.route("/api/semanas/<int:sid>/obras/<int:obra_id>", methods=["PUT"])
def api_actualizar_obra(sid, obra_id):
    body = request.get_json(force=True)
    try:
        db.actualizar_obra_auditoria(obra_id, body)
        return ok({"mensaje": "Guardado", "resumen": db.resumen_obras_semana(sid)})
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/semanas/<int:sid>/obras/almacen/<int:alm_id>", methods=["PUT"])
def api_actualizar_obra_almacen(sid, alm_id):
    try:
        body = request.get_json(force=True) or {}
        db.actualizar_obra_almacen(sid, alm_id, body)
        return ok({"mensaje": "Guardado"})
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/semanas/<int:sid>/obras/<int:alm_id>/evidencia", methods=["POST"])
def subir_evidencia_obra(sid, alm_id):
    try:
        files = request.files.getlist("archivos") or (
            [request.files["archivo"]] if "archivo" in request.files else []
        )
        files = [f for f in files if f and f.filename]
        if not files:
            return err("No se recibió archivo", 400)

        obras      = db.listar_obras_semana(sid)
        obra       = next((o for o in obras if o["almacen"] == alm_id), None)
        existentes = _parse_evidencias(obra.get("evidencia") if obra else None)

        nuevos = []
        for archivo in files:
            ext = os.path.splitext(archivo.filename)[1].lower()
            if ext not in (".pdf", ".jpg", ".jpeg", ".png"):
                return err(f"Tipo no permitido: {archivo.filename}. Usa PDF, JPG o PNG.", 400)
            nombre = f"{sid}_{alm_id}_{uuid.uuid4().hex[:8]}{ext}"
            archivo.save(os.path.join(EVIDENCIAS_DIR, nombre))
            nuevos.append(nombre)

        todos = existentes + nuevos
        db.actualizar_obra_almacen(sid, alm_id, {"evidencia": json.dumps(todos)})
        return ok({"mensaje": f"{len(nuevos)} archivo(s) guardado(s)", "evidencias": todos})
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/semanas/<int:sid>/obras/<int:alm_id>/evidencia", methods=["GET"])
def ver_evidencia_obra(sid, alm_id):
    """Sirve el primer archivo (compatibilidad con enlaces existentes)."""
    try:
        obras = db.listar_obras_semana(sid)
        obra  = next((o for o in obras if o["almacen"] == alm_id), None)
        if not obra or not obra.get("evidencia"):
            return err("Sin evidencia registrada", 404)
        archivos = _parse_evidencias(obra["evidencia"])
        if not archivos:
            return err("Sin evidencia registrada", 404)
        ruta = os.path.join(EVIDENCIAS_DIR, archivos[0])
        if not os.path.isfile(ruta):
            return err("Archivo no encontrado en servidor", 404)
        return send_file(ruta)
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/evidencias/<nombre>")
def ver_evidencia_archivo(nombre):
    """Sirve un archivo de evidencia por nombre."""
    nombre = os.path.basename(nombre)
    ruta   = os.path.join(EVIDENCIAS_DIR, nombre)
    if not os.path.isfile(ruta):
        return err("Archivo no encontrado", 404)
    return send_file(ruta)


@app.route("/api/semanas/<int:sid>/obras/<int:alm_id>/evidencia/<nombre>", methods=["DELETE"])
def eliminar_evidencia_archivo(sid, alm_id, nombre):
    """Elimina un archivo específico de la lista de evidencias."""
    try:
        nombre = os.path.basename(nombre)
        obras  = db.listar_obras_semana(sid)
        obra   = next((o for o in obras if o["almacen"] == alm_id), None)
        actuales = _parse_evidencias(obra.get("evidencia") if obra else None)

        ruta = os.path.join(EVIDENCIAS_DIR, nombre)
        if os.path.isfile(ruta):
            os.remove(ruta)

        restantes = [n for n in actuales if n != nombre]
        db.actualizar_obra_almacen(sid, alm_id, {
            "evidencia": json.dumps(restantes) if restantes else None
        })
        return ok({"mensaje": "Eliminado", "restantes": restantes})
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/semanas/<int:sid>/obras/<int:alm_id>/evidencia", methods=["DELETE"])
def eliminar_evidencia_obra(sid, alm_id):
    """Elimina TODOS los archivos de evidencia del almacén."""
    try:
        obras = db.listar_obras_semana(sid)
        obra  = next((o for o in obras if o["almacen"] == alm_id), None)
        for nombre in _parse_evidencias(obra.get("evidencia") if obra else None):
            ruta = os.path.join(EVIDENCIAS_DIR, nombre)
            if os.path.isfile(ruta):
                os.remove(ruta)
        db.actualizar_obra_almacen(sid, alm_id, {"evidencia": None})
        return ok({"mensaje": "Eliminado"})
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Cruce OT Fracttal ↔ Enkontrol ─────────────────────────────────────────

@app.route("/api/enkontrol/ots_con_salida")
def api_enkontrol_ots_con_salida():
    """Devuelve folios OT de si_movimientos agrupados con totales, filtrado por periodo."""
    meses = request.args.get("meses", "3")
    try:
        meses = str(max(1, min(24, int(meses))))
    except Exception:
        meses = "3"
    try:
        ps32   = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        ps1    = os.path.join(BASE_DIR, "ReporteOTsEnkontrol.ps1")
        result = subprocess.run(
            [ps32, "-NonInteractive", "-File", ps1, "-Meses", meses],
            cwd=BASE_DIR, capture_output=True, text=True, timeout=90
        )
        data = json.loads(result.stdout.strip() or "[]")
        if isinstance(data, dict):
            data = [data]
        return ok(data)
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/ot_enkontrol")
def api_ot_enkontrol():
    folio = request.args.get("folio", "").strip()
    if not re.match(r'^OT\d+[A-Za-z]?$', folio):
        return err("Folio inválido")
    try:
        ps32   = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        ps1    = os.path.join(BASE_DIR, "BuscarOTEnkontrol.ps1")
        result = subprocess.run(
            [ps32, "-NonInteractive", "-File", ps1, "-Folio", folio],
            cwd=BASE_DIR, capture_output=True, text=True, timeout=30
        )
        data = json.loads(result.stdout.strip() or "[]")
        if isinstance(data, dict):
            data = [data]
        return ok(data)
    except Exception:
        return err(traceback.format_exc(), 500)


@app.route("/api/enkontrol/insumos_batch")
def api_enkontrol_insumos_batch():
    folios = request.args.get("folios", "").strip()
    if not folios:
        return ok({})
    valid = [f.strip() for f in folios.split(",") if re.match(r'^OT\d+[A-Za-z]?$', f.strip())]
    if not valid:
        return ok({})
    try:
        ps32   = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
        ps1    = os.path.join(BASE_DIR, "BuscarInsumosBatch.ps1")
        result = subprocess.run(
            [ps32, "-NonInteractive", "-File", ps1, "-Folios", ",".join(valid)],
            cwd=BASE_DIR, capture_output=True, timeout=90
        )
        raw  = result.stdout.decode("utf-8-sig", errors="replace")
        data = json.loads(raw.strip() or "{}")
        return ok(data)
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Proxy Fractaal ─────────────────────────────────────────────────────────

@app.route("/api/fracttal/<path:subpath>")
def proxy_fracttal(subpath):
    try:
        qs  = request.query_string.decode()
        url = f"{FRACTAAL_URL}/api/{subpath}" + (f"?{qs}" if qs else "")
        with urllib.request.urlopen(url, timeout=15) as r:
            return app.response_class(r.read(), mimetype="application/json")
    except Exception:
        return err(traceback.format_exc(), 500)


# ─── Arranque ───────────────────────────────────────────────────────────────

if __name__ == "__main__":
    from waitress import serve
    print("=" * 50)
    print("  Dashboard Almacenes")
    print("  http://0.0.0.0:5001")
    print("=" * 50)
    serve(app, host="0.0.0.0", port=5001, threads=4)
