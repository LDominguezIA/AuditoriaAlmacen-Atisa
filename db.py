"""
SQLite: cache de datos Sybase + semanas de auditoría.
"""
import sqlite3, json, os, hashlib
from datetime import datetime

DB_PATH = os.path.join(os.path.abspath(os.path.dirname(__file__) or "."), "almacenes.db")


def _connect():
    cn = sqlite3.connect(DB_PATH)
    cn.row_factory = sqlite3.Row
    return cn


def _hash_pwd(pwd: str) -> str:
    return hashlib.sha256(pwd.encode()).hexdigest()


def init_db():
    with _connect() as cn:
        cn.executescript("""
            -- Cache de datos Sybase (poblado por RefrescarDatos.ps1)
            CREATE TABLE IF NOT EXISTS cache (
                clave       TEXT PRIMARY KEY,
                valor_json  TEXT,
                actualizado TEXT
            );

            -- Semanas de auditoría
            CREATE TABLE IF NOT EXISTS semanas (
                id              INTEGER PRIMARY KEY AUTOINCREMENT,
                numero_semana   INTEGER NOT NULL,
                fecha_inicio    TEXT NOT NULL,
                fecha_fin       TEXT NOT NULL,
                fecha_apertura  TEXT DEFAULT (datetime('now','localtime')),
                usuario         TEXT DEFAULT 'auditor'
            );

            -- Snapshot de Almacén General / Maquinaria al abrir semana
            CREATE TABLE IF NOT EXISTS semana_almacen (
                id           INTEGER PRIMARY KEY AUTOINCREMENT,
                semana_id    INTEGER NOT NULL,
                tipo         TEXT NOT NULL,
                mov_normal   REAL DEFAULT 0,
                lento        REAL DEFAULT 0,
                obsoleto     REAL DEFAULT 0,
                sobrante     REAL DEFAULT 0,
                total        REAL DEFAULT 0,
                pct_normal   REAL DEFAULT 0,
                pct_lento    REAL DEFAULT 0,
                pct_obsoleto REAL DEFAULT 0,
                pct_sobrante REAL DEFAULT 0,
                FOREIGN KEY (semana_id) REFERENCES semanas(id)
            );

            -- Datos extra por semana en JSON (p.ej. maquinaria_agg para filtrado histórico)
            CREATE TABLE IF NOT EXISTS semana_datos_extra (
                semana_id  INTEGER NOT NULL,
                tipo       TEXT NOT NULL,
                datos_json TEXT,
                PRIMARY KEY (semana_id, tipo),
                FOREIGN KEY (semana_id) REFERENCES semanas(id)
            );

            -- Obras por semana (snapshot EK + captura del auditor)
            CREATE TABLE IF NOT EXISTS semana_obras (
                id                INTEGER PRIMARY KEY AUTOINCREMENT,
                semana_id         INTEGER NOT NULL,
                almacen           INTEGER NOT NULL,
                descripcion       TEXT,
                cc                TEXT,
                valor_ek          REAL DEFAULT 0,
                num_total_alm     INTEGER DEFAULT 0,
                num_auditados     INTEGER DEFAULT 0,
                valor_ek_auditado REAL DEFAULT 0,
                valor_fisico      REAL DEFAULT 0,
                estatus           TEXT DEFAULT 'pendiente',
                FOREIGN KEY (semana_id) REFERENCES semanas(id)
            );

            -- Almacenes seleccionados por semana (nuevo flujo)
            CREATE TABLE IF NOT EXISTS semana_config (
                semana_id  INTEGER NOT NULL,
                almacenes  TEXT,
                PRIMARY KEY (semana_id),
                FOREIGN KEY (semana_id) REFERENCES semanas(id)
            );

            -- Snapshot por insumo al crear semana (nuevo flujo)
            CREATE TABLE IF NOT EXISTS semana_insumos (
                id                INTEGER PRIMARY KEY AUTOINCREMENT,
                semana_id         INTEGER NOT NULL,
                almacen           INTEGER NOT NULL,
                cc                TEXT,
                cc_nombre         TEXT,
                insumo            INTEGER,
                descripcion       TEXT,
                unidad            TEXT,
                cantidad          REAL DEFAULT 0,
                valor             REAL DEFAULT 0,
                categoria         TEXT,
                ultimo_movimiento TEXT,
                num_region        INTEGER DEFAULT 0,
                FOREIGN KEY (semana_id) REFERENCES semanas(id)
            );

            -- Configuración general (p.ej. contraseña de eliminación)
            CREATE TABLE IF NOT EXISTS config (
                clave TEXT PRIMARY KEY,
                valor TEXT
            );
        """)
        # Contraseña default si no existe
        cn.execute("INSERT OR IGNORE INTO config (clave, valor) VALUES (?,?)",
                   ("pass_eliminar", _hash_pwd("1111")))
        try:
            cn.execute("ALTER TABLE semana_obras ADD COLUMN evidencia TEXT")
        except Exception:
            pass


# ──────────────────────────────────────────────────────────────────────────────
# Cache Sybase
# ──────────────────────────────────────────────────────────────────────────────

def cache_set(clave: str, valor: object):
    with _connect() as cn:
        cn.execute("""
            INSERT INTO cache (clave, valor_json, actualizado) VALUES (?,?,?)
            ON CONFLICT(clave) DO UPDATE SET valor_json=excluded.valor_json, actualizado=excluded.actualizado
        """, (clave, json.dumps(valor, ensure_ascii=False, default=str),
              datetime.now().strftime("%Y-%m-%d %H:%M:%S")))


def cache_get(clave: str):
    with _connect() as cn:
        row = cn.execute("SELECT valor_json FROM cache WHERE clave=?", (clave,)).fetchone()
    return json.loads(row[0]) if row else None


def cache_info() -> dict:
    """Retorna cuándo se actualizó cada clave del cache."""
    with _connect() as cn:
        rows = cn.execute("SELECT clave, actualizado FROM cache").fetchall()
    return {r[0]: r[1] for r in rows}


# ──────────────────────────────────────────────────────────────────────────────
# Semanas
# ──────────────────────────────────────────────────────────────────────────────

def crear_semana(numero: int, fecha_ini: str, fecha_fin: str, usuario: str) -> int:
    with _connect() as cn:
        cur = cn.execute(
            "INSERT INTO semanas (numero_semana, fecha_inicio, fecha_fin, usuario) VALUES (?,?,?,?)",
            (numero, fecha_ini, fecha_fin, usuario))
        return cur.lastrowid


def obtener_semana(sid: int) -> dict | None:
    with _connect() as cn:
        row = cn.execute("SELECT * FROM semanas WHERE id=?", (sid,)).fetchone()
    return dict(row) if row else None


def semana_editable(sid: int) -> bool:
    """True si hoy <= fecha_fin (el día del fin de semana aún se puede modificar)."""
    sem = obtener_semana(sid)
    if not sem:
        return False
    from datetime import date
    return date.today().isoformat() <= sem["fecha_fin"]


def borrar_datos_semana(sid: int):
    """Elimina snapshots de la semana manteniendo la fila en semanas."""
    with _connect() as cn:
        for tbl in ("semana_datos_extra", "semana_obras", "semana_almacen",
                    "semana_insumos", "semana_config"):
            cn.execute(f"DELETE FROM {tbl} WHERE semana_id=?", (sid,))


# ──────────────────────────────────────────────────────────────────────────────
# Snapshot Almacén General / Maquinaria
# ──────────────────────────────────────────────────────────────────────────────

def guardar_snapshot_almacen(semana_id: int, tipo: str, d: dict):
    with _connect() as cn:
        cn.execute("DELETE FROM semana_almacen WHERE semana_id=? AND tipo=?", (semana_id, tipo))
        cn.execute("""
            INSERT INTO semana_almacen
              (semana_id,tipo,mov_normal,lento,obsoleto,sobrante,total,
               pct_normal,pct_lento,pct_obsoleto,pct_sobrante)
            VALUES (?,?,?,?,?,?,?,?,?,?,?)
        """, (semana_id, tipo,
              d.get("mov_normal",0), d.get("lento",0), d.get("obsoleto",0),
              d.get("sobrante",0),   d.get("total",0),
              d.get("pct_normal",0), d.get("pct_lento",0),
              d.get("pct_obsoleto",0), d.get("pct_sobrante",0)))


def obtener_snapshot_almacen(semana_id: int, tipo: str) -> dict | None:
    with _connect() as cn:
        row = cn.execute(
            "SELECT * FROM semana_almacen WHERE semana_id=? AND tipo=?",
            (semana_id, tipo)).fetchone()
    return dict(row) if row else None


# ──────────────────────────────────────────────────────────────────────────────
# Snapshot JSON extra (maquinaria_agg, etc.)
# ──────────────────────────────────────────────────────────────────────────────

def guardar_snapshot_json(semana_id: int, tipo: str, datos: object):
    with _connect() as cn:
        cn.execute("""
            INSERT INTO semana_datos_extra (semana_id, tipo, datos_json) VALUES (?,?,?)
            ON CONFLICT(semana_id, tipo) DO UPDATE SET datos_json=excluded.datos_json
        """, (semana_id, tipo, json.dumps(datos, ensure_ascii=False, default=str)))


def obtener_snapshot_json(semana_id: int, tipo: str) -> object | None:
    with _connect() as cn:
        row = cn.execute(
            "SELECT datos_json FROM semana_datos_extra WHERE semana_id=? AND tipo=?",
            (semana_id, tipo)).fetchone()
    return json.loads(row[0]) if row else None


# ──────────────────────────────────────────────────────────────────────────────
# Obras por semana
# ──────────────────────────────────────────────────────────────────────────────

def guardar_snapshot_obras(semana_id: int, obras: list[dict]):
    n_total = len(obras)
    with _connect() as cn:
        cn.execute("DELETE FROM semana_obras WHERE semana_id=?", (semana_id,))
        for o in obras:
            cn.execute("""
                INSERT INTO semana_obras
                  (semana_id,almacen,descripcion,cc,valor_ek,num_total_alm)
                VALUES (?,?,?,?,?,?)
            """, (semana_id, o["almacen"], o["descripcion"], o["cc"],
                  o["valor_ek"], n_total))


def listar_obras_semana(semana_id: int) -> list[dict]:
    with _connect() as cn:
        rows = cn.execute(
            "SELECT * FROM semana_obras WHERE semana_id=? ORDER BY descripcion",
            (semana_id,)).fetchall()
    return [dict(r) for r in rows]


def actualizar_obra_almacen(semana_id: int, almacen: int, datos: dict):
    campos = {k: v for k, v in datos.items()
              if k in ("valor_ek_auditado", "valor_fisico", "estatus", "evidencia")}
    if not campos:
        return
    sets = ", ".join(f"{k}=?" for k in campos)
    vals = list(campos.values()) + [semana_id, almacen]
    with _connect() as cn:
        cn.execute(f"UPDATE semana_obras SET {sets} WHERE semana_id=? AND almacen=?", vals)


def actualizar_obra_auditoria(obra_id: int, datos: dict):
    campos = {k: v for k, v in datos.items()
              if k in ("num_auditados","valor_ek_auditado","valor_fisico","estatus")}
    if not campos:
        return
    sets = ", ".join(f"{k}=?" for k in campos)
    vals = list(campos.values()) + [obra_id]
    with _connect() as cn:
        cn.execute(f"UPDATE semana_obras SET {sets} WHERE id=?", vals)


def eliminar_semana(sid: int):
    with _connect() as cn:
        for tbl in ("semana_datos_extra", "semana_obras", "semana_almacen",
                    "semana_insumos", "semana_config"):
            cn.execute(f"DELETE FROM {tbl} WHERE semana_id=?", (sid,))
        cn.execute("DELETE FROM semanas WHERE id=?", (sid,))


def listar_semanas() -> list[dict]:
    with _connect() as cn:
        rows = cn.execute("SELECT * FROM semanas ORDER BY id DESC").fetchall()
        result = []
        for r in rows:
            d = dict(r)
            sid = d["id"]
            # Config almacenes
            cfg = cn.execute("SELECT almacenes FROM semana_config WHERE semana_id=?", (sid,)).fetchone()
            d["almacenes_sel"] = json.loads(cfg[0]) if cfg and cfg[0] else []
            d["n_almacenes"]   = len(d["almacenes_sel"])
            # Insumos count
            cnt = cn.execute("SELECT COUNT(*) as n FROM semana_insumos WHERE semana_id=?", (sid,)).fetchone()
            d["tiene_insumos"] = bool(cnt["n"]) if cnt else False
            # General y Maquinaria: calculados desde semana_insumos para consistencia
            for tipo, alm_ids in [("general", [1]), ("maquinaria", [200, 368, 378])]:
                ph  = ",".join("?" * len(alm_ids))
                cat = cn.execute(f"""
                    SELECT
                      COALESCE(SUM(CASE WHEN categoria='normal'   THEN valor ELSE 0 END),0) AS mov_normal,
                      COALESCE(SUM(CASE WHEN categoria='lento'    THEN valor ELSE 0 END),0) AS lento,
                      COALESCE(SUM(CASE WHEN categoria='obsoleto' THEN valor ELSE 0 END),0) AS obsoleto,
                      COALESCE(SUM(valor),0) AS total
                    FROM semana_insumos
                    WHERE semana_id=? AND almacen IN ({ph})
                """, [sid] + alm_ids).fetchone()
                t = (cat["total"] or 0) if cat else 0
                if t > 0:
                    n = cat["mov_normal"] or 0
                    l = cat["lento"]      or 0
                    o = cat["obsoleto"]   or 0
                    sob_row = cn.execute(
                        "SELECT sobrante FROM semana_almacen WHERE semana_id=? AND tipo=?",
                        (sid, tipo)).fetchone()
                    sob = (sob_row["sobrante"] or 0) if sob_row else 0
                    d[tipo] = {
                        "total":        round(t, 2),
                        "mov_normal":   round(n, 2), "lento":        round(l, 2),
                        "obsoleto":     round(o, 2), "sobrante":     round(sob, 2),
                        "pct_normal":   round(n/t*100, 2), "pct_lento":   round(l/t*100, 2),
                        "pct_obsoleto": round(o/t*100, 2), "pct_sobrante": round(sob/t*100, 2),
                    }
                else:
                    # Semana sin insumos propios → leer snapshot legacy
                    snap = cn.execute(
                        "SELECT * FROM semana_almacen WHERE semana_id=? AND tipo=?",
                        (sid, tipo)).fetchone()
                    d[tipo] = dict(snap) if snap else None
            # Resumen obras
            ob = cn.execute("""
                SELECT COUNT(DISTINCT almacen)                                                      as n_alm,
                       SUM(valor_ek)                                                                as ek_total,
                       COUNT(DISTINCT CASE WHEN estatus='auditado' THEN almacen END)                as n_auditados,
                       SUM(CASE WHEN estatus='auditado' THEN valor_ek    ELSE 0 END)                as ek_auditado,
                       SUM(CASE WHEN estatus='auditado' THEN valor_fisico ELSE 0 END)               as fisico
                FROM semana_obras WHERE semana_id=?
            """, (sid,)).fetchone()
            if ob and ob["n_alm"]:
                ek_a = ob["ek_auditado"] or 0
                fis  = ob["fisico"]      or 0
                ek_t = ob["ek_total"]    or 0
                # Desglose por categoría desde semana_insumos (obras = no General, no Maq.)
                ob_cat = cn.execute("""
                    SELECT
                      COALESCE(SUM(CASE WHEN categoria='normal'   THEN valor ELSE 0 END),0) AS mov_normal,
                      COALESCE(SUM(CASE WHEN categoria='lento'    THEN valor ELSE 0 END),0) AS lento,
                      COALESCE(SUM(CASE WHEN categoria='obsoleto' THEN valor ELSE 0 END),0) AS obsoleto
                    FROM semana_insumos
                    WHERE semana_id=? AND almacen NOT IN (1,200,368,378)
                """, (sid,)).fetchone()
                d["obras_resumen"] = {
                    "n_alm":       ob["n_alm"],
                    "n_auditados": ob["n_auditados"] or 0,
                    "ek_total":    round(ek_t, 2),
                    "ek_auditado": round(ek_a, 2),
                    "fisico":      round(fis,  2),
                    "diferencia":  round(ek_a - fis, 2),
                    "pct_alm":     round((ob["n_auditados"] or 0) / ob["n_alm"] * 100, 1) if ob["n_alm"] else 0,
                    "pct_monto":   round(ek_a / ek_t * 100, 1) if ek_t else 0,
                    "mov_normal":  round(ob_cat["mov_normal"] or 0, 2) if ob_cat else 0,
                    "lento":       round(ob_cat["lento"]      or 0, 2) if ob_cat else 0,
                    "obsoleto":    round(ob_cat["obsoleto"]   or 0, 2) if ob_cat else 0,
                }
            else:
                d["obras_resumen"] = None
            result.append(d)
    return result


def guardar_semana_config(semana_id: int, almacenes: list):
    with _connect() as cn:
        cn.execute("""
            INSERT INTO semana_config (semana_id, almacenes) VALUES (?,?)
            ON CONFLICT(semana_id) DO UPDATE SET almacenes=excluded.almacenes
        """, (semana_id, json.dumps(almacenes)))


def obtener_semana_config(semana_id: int) -> dict:
    with _connect() as cn:
        row = cn.execute("SELECT almacenes FROM semana_config WHERE semana_id=?", (semana_id,)).fetchone()
    return {"almacenes": json.loads(row[0]) if row and row[0] else []}


def guardar_semana_insumos(semana_id: int, insumos: list[dict]):
    with _connect() as cn:
        cn.execute("DELETE FROM semana_insumos WHERE semana_id=?", (semana_id,))
        for i in insumos:
            cn.execute("""
                INSERT INTO semana_insumos
                  (semana_id, almacen, cc, cc_nombre, insumo, descripcion, unidad,
                   cantidad, valor, categoria, ultimo_movimiento, num_region)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
            """, (semana_id, i.get("almacen"), i.get("cc",""), i.get("cc_nombre",""),
                  i.get("insumo"), i.get("descripcion",""), i.get("unidad",""),
                  i.get("cantidad",0), i.get("valor",0), i.get("categoria",""),
                  i.get("ultimo_movimiento"), i.get("num_region",0)))


def listar_semana_insumos(semana_id: int, almacen: int = None,
                           cc: str = None, categoria: str = None,
                           almacenes: list = None) -> list[dict]:
    with _connect() as cn:
        q = "SELECT * FROM semana_insumos WHERE semana_id=?"
        params: list = [semana_id]
        if almacen is not None:
            q += " AND almacen=?"; params.append(almacen)
        elif almacenes:
            ph = ",".join("?" * len(almacenes))
            q += f" AND almacen IN ({ph})"; params.extend(almacenes)
        if cc:
            q += " AND TRIM(cc)=?"; params.append(cc.strip())
        if categoria:
            q += " AND categoria=?"; params.append(categoria)
        rows = cn.execute(q + " ORDER BY valor DESC", params).fetchall()
    items = [dict(r) for r in rows]
    if not cc:
        merged = {}
        for item in items:
            key = (item["almacen"], item["insumo"])
            if key not in merged:
                merged[key] = {**item, "valor": 0.0, "cantidad": 0.0}
            merged[key]["valor"]    = round((merged[key]["valor"] or 0.0) + (item.get("valor") or 0.0), 2)
            merged[key]["cantidad"] = round((merged[key]["cantidad"] or 0.0) + (item.get("cantidad") or 0.0), 4)
        result = sorted(merged.values(), key=lambda x: x["valor"], reverse=True)
        for item in result:
            item["cc"] = ""
            item["cc_nombre"] = ""
        return result
    return items


def resumen_semana_insumos(semana_id: int, almacen: int = None,
                            cc: str = None, almacenes: list = None) -> dict:
    items = listar_semana_insumos(semana_id, almacen, cc, almacenes=almacenes)
    def s(cat): return sum(i["valor"] for i in items if i["categoria"] == cat)
    n, l, o = s("normal"), s("lento"), s("obsoleto")
    t = n + l + o
    pct = lambda v: round(v / t * 100, 2) if t > 0 else 0
    return {
        "mov_normal": round(n,2), "lento": round(l,2), "obsoleto": round(o,2),
        "total": round(t,2),
        "pct_normal": pct(n), "pct_lento": pct(l), "pct_obsoleto": pct(o),
        "n_insumos": len(items),
    }


def almacenes_en_semana(semana_id: int) -> list[dict]:
    """Almacenes únicos con descripción y resumen presentes en semana_insumos."""
    with _connect() as cn:
        rows = cn.execute("""
            SELECT almacen, MAX(num_region) as num_region,
                   SUM(valor) as total_valor, COUNT(DISTINCT cc) as n_ccs
            FROM semana_insumos WHERE semana_id=?
            GROUP BY almacen ORDER BY almacen
        """, (semana_id,)).fetchall()
    catalogo = cache_get("almacenes") or []
    cat_map  = {a["almacen"]: a["descripcion"] for a in catalogo}
    result   = []
    for r in rows:
        d = dict(r)
        d["descripcion"] = cat_map.get(d["almacen"], f"Almacén {d['almacen']}")
        result.append(d)
    return result


def ccs_en_semana(semana_id: int, almacen: int) -> list[dict]:
    """CCs únicos para un almacén dentro de semana_insumos."""
    with _connect() as cn:
        rows = cn.execute("""
            SELECT TRIM(cc) as cc, MAX(cc_nombre) as cc_nombre,
                   SUM(valor) as total_valor
            FROM semana_insumos WHERE semana_id=? AND almacen=?
            GROUP BY TRIM(cc) ORDER BY TRIM(cc)
        """, (semana_id, almacen)).fetchall()
    return [dict(r) for r in rows]


def verify_password(pwd: str) -> bool:
    with _connect() as cn:
        row = cn.execute("SELECT valor FROM config WHERE clave='pass_eliminar'").fetchone()
    stored = row[0] if row else _hash_pwd("1111")
    return stored == _hash_pwd(pwd)


def change_password(nueva: str):
    with _connect() as cn:
        cn.execute("INSERT INTO config (clave,valor) VALUES (?,?) ON CONFLICT(clave) DO UPDATE SET valor=excluded.valor",
                   ("pass_eliminar", _hash_pwd(nueva)))


def resumen_obras_semana(semana_id: int) -> dict:
    rows = listar_obras_semana(semana_id)
    n_total  = len(rows)
    n_audit  = sum(1 for r in rows if r.get("estatus") == "auditado")
    ek_total = sum(r["valor_ek"] for r in rows)
    ek_audit = sum(r["valor_ek"] for r in rows if r.get("estatus") == "auditado")
    fisico   = sum((r["valor_fisico"] or 0) for r in rows if r.get("estatus") == "auditado")
    dif      = fisico - ek_audit

    pct_alm   = round(n_audit / n_total * 100, 2)  if n_total  > 0 else 0
    pct_monto = round(fisico / ek_audit * 100, 2)  if ek_audit > 0 else 0
    pct_dif   = round(abs(dif) / ek_audit * 100, 2) if ek_audit > 0 else 0

    return {
        "n_total": n_total, "n_auditados": n_audit,
        "ek_total": round(ek_total,2), "ek_auditado": round(ek_audit,2),
        "valor_fisico": round(fisico,2), "diferencia": round(dif,2),
        "pct_cobertura_alm": pct_alm, "pct_cobertura_monto": pct_monto,
        "pct_diferencia": pct_dif,
    }
