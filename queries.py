"""
Consultas a Sybase/Enkontrol.

El Flask app llama a estas funciones.
Los datos vienen del SQLite cache (populado por RefrescarDatos.ps1),
NO directamente de Sybase — evita el problema 32/64-bit del driver ODBC.
"""
import db


def get_almacenes() -> list[dict]:
    return db.cache_get("almacenes") or []


def clasificar_inventario(tipo: str) -> dict:
    """
    tipo: 'general' | 'maquinaria'
    Retorna el dict con mov_normal, lento, obsoleto, sobrante, total, pcts.
    """
    data = db.cache_get(f"inventario_{tipo}")
    return data or {
        "mov_normal": 0, "lento": 0, "obsoleto": 0, "sobrante": 0, "total": 0,
        "pct_normal": 0, "pct_lento": 0, "pct_obsoleto": 0, "pct_sobrante": 0,
        "ultima_actualizacion": None,
    }


def resumen_general_filtrado(regiones: list[int] | None = None) -> dict:
    """Totales del Almacén General filtrados por región usando detalle_general."""
    detalle = db.cache_get("detalle_general")
    if detalle is None:
        r = clasificar_inventario("general")
        r["tiene_detalle"] = False
        return r
    items = detalle
    if regiones is not None:
        items = [i for i in items if i.get("num_region", 0) in regiones]
    normal   = sum(i["valor"] for i in items if i.get("categoria") == "normal")
    lento    = sum(i["valor"] for i in items if i.get("categoria") == "lento")
    obsoleto = sum(i["valor"] for i in items if i.get("categoria") == "obsoleto")
    total    = normal + lento + obsoleto
    pct      = lambda v: round(v / total * 100, 2) if total > 0 else 0
    cached   = db.cache_get("inventario_general") or {}
    return {
        "mov_normal":   round(normal, 2),
        "lento":        round(lento, 2),
        "obsoleto":     round(obsoleto, 2),
        "sobrante":     0,
        "total":        round(total, 2),
        "pct_normal":   pct(normal),
        "pct_lento":    pct(lento),
        "pct_obsoleto": pct(obsoleto),
        "pct_sobrante": 0,
        "ultima_actualizacion": cached.get("ultima_actualizacion"),
        "tiene_detalle": True,
    }


def resumen_obras(
    regiones: list[int] | None = None,
    almacen: int | None = None,
    cc: str | None = None,
) -> list[dict]:
    obras = db.cache_get("obras") or []
    if regiones is not None:
        obras = [o for o in obras if o.get("num_region", 0) in regiones]
    if almacen is not None:
        obras = [o for o in obras if o["almacen"] == almacen]
    if cc:
        obras = [o for o in obras if o["cc"].strip() == cc.strip()]
    return obras


def lista_almacenes_obras(regiones: list[int] | None = None) -> list[dict]:
    """Almacenes únicos (sin duplicar por CC) para el selector."""
    obras = db.cache_get("obras") or []
    if regiones is not None:
        obras = [o for o in obras if o.get("num_region", 0) in regiones]
    seen, result = set(), []
    for o in obras:
        if o["almacen"] not in seen:
            seen.add(o["almacen"])
            result.append({"almacen": o["almacen"], "descripcion": o["descripcion"],
                           "num_region": o.get("num_region", 0), "region": o.get("region", "DEFAULT")})
    return sorted(result, key=lambda x: x["descripcion"])


ALM_GENERAL    = [1]
ALM_MAQUINARIA = [200, 368, 378]


def resumen_maquinaria(almacenes: list[int] | None = None, ccs: list[str] | None = None, regiones: list[int] | None = None) -> dict:
    """Totales filtrados de maquinaria desde detalle_maquinaria. Fallback a inventario agregado."""
    detalle = db.cache_get("detalle_maquinaria")
    if detalle is None:
        r = clasificar_inventario("maquinaria")
        r["tiene_detalle"] = False
        return r

    items = detalle
    if regiones is not None:
        items = [i for i in items if i.get("num_region", 0) in regiones]
    if almacenes:
        items = [i for i in items if i["almacen"] in almacenes]
    if ccs:
        ccs_norm = {c.strip() for c in ccs}
        items = [i for i in items if i.get("cc", "").strip() in ccs_norm]

    normal   = sum(i["valor"] for i in items if i.get("categoria") == "normal")
    lento    = sum(i["valor"] for i in items if i.get("categoria") == "lento")
    obsoleto = sum(i["valor"] for i in items if i.get("categoria") == "obsoleto")
    total    = normal + lento + obsoleto
    pct      = lambda v: round(v / total * 100, 2) if total > 0 else 0
    cached   = db.cache_get("inventario_maquinaria") or {}
    return {
        "mov_normal":   round(normal, 2),
        "lento":        round(lento, 2),
        "obsoleto":     round(obsoleto, 2),
        "sobrante":     0,
        "total":        round(total, 2),
        "pct_normal":   pct(normal),
        "pct_lento":    pct(lento),
        "pct_obsoleto": pct(obsoleto),
        "pct_sobrante": 0,
        "ultima_actualizacion": cached.get("ultima_actualizacion"),
        "tiene_detalle": True,
    }


def get_maquinaria_ccs(almacenes: list[int] | None = None, regiones: list[int] | None = None) -> list[dict]:
    items = db.cache_get("detalle_maquinaria") or []
    if regiones is not None:
        items = [i for i in items if i.get("num_region", 0) in regiones]
    if almacenes:
        items = [i for i in items if i["almacen"] in almacenes]
    seen, result = set(), []
    for i in items:
        cc = i.get("cc", "").strip()
        if cc and cc not in seen:
            seen.add(cc)
            result.append({"cc": cc, "nombre": i.get("cc_nombre", "")})
    return sorted(result, key=lambda x: x["cc"])


def top20_insumos(
    tipo: str,
    almacenes: list[int] | None = None,
    ccs: list[str] | None = None,
    categoria: str | None = None,
    regiones: list[int] | None = None,
) -> list[dict]:
    items = db.cache_get(f"detalle_{tipo}") or []
    if regiones is not None:
        items = [i for i in items if i.get("num_region", 0) in regiones]
    if almacenes:
        items = [i for i in items if i["almacen"] in almacenes]
    if ccs:
        ccs_norm = {c.strip() for c in ccs}
        items = [i for i in items if i.get("cc", "").strip() in ccs_norm]
    if categoria:
        items = [i for i in items if i.get("categoria") == categoria]
    return sorted(items, key=lambda x: x["valor"], reverse=True)[:20]
