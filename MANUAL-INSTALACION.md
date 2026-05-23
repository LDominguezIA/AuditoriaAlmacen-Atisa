# Manual de Instalación — Dashboard Almacenes
**Servidor destino:** `10.10.5.126`  
**Puerto:** `5001`  
**URL de acceso:** `http://10.10.5.126:5001`

---

## Prerrequisitos del servidor

Antes de comenzar, verifica que el servidor tenga:

| Requisito | Detalle |
|---|---|
| Windows Server 2016 o superior | (o Windows 10/11 Pro) |
| Python 3.12 (64-bit) | Instalado en `C:\Python312\` |
| Driver ODBC Sybase ASA **32-bit** | Necesario para conectar a Enkontrol |
| DSN ODBC configurado | Nombre: `EK_ADM43_11` |
| Acceso a internet (solo primera vez) | Para descargar dependencias pip |
| PowerShell 5.1 | Incluido en Windows Server |

---

## Paso 1 — Copiar los archivos al servidor

Copia la carpeta completa `DashboardAlmacenes` al servidor en la ruta:

```
C:\DashboardAlmacenes\
```

La estructura debe quedar así:

```
C:\DashboardAlmacenes\
  app.py
  db.py
  queries.py
  config.py
  almacenes.db              ← si ya tienes datos históricos, cópialo también
  cache_datos.json          ← opcional, se regenera con Actualizar EK
  Instalar-Dependencias.ps1
  Instalar-Servicio-Windows.ps1
  Iniciar-Servidor.ps1
  RefrescarDatos.ps1
  CapturarSemana.ps1
  static\
    index.html
    style.css
    app.js
```

> **Importante:** Si copias `almacenes.db` desde tu equipo, conservarás todas las semanas de auditoría ya capturadas.

---

## Paso 2 — Instalar Python 3.12 en el servidor

1. Descarga Python 3.12 desde `https://www.python.org/downloads/`
2. Ejecuta el instalador como **Administrador**
3. Marca **"Add Python to PATH"**
4. En "Customize installation" → cambia la ruta destino a: `C:\Python312\`
5. Finaliza la instalación

Verifica en PowerShell:
```powershell
C:\Python312\python.exe --version
# Debe mostrar: Python 3.12.x
```

---

## Paso 3 — Verificar el DSN ODBC 32-bit

El script de datos usa el driver ODBC de 32-bit para conectarse a Sybase (Enkontrol).

1. Abre el **Administrador de orígenes de datos ODBC 32-bit**:
   ```
   C:\Windows\SysWOW64\odbcad32.exe
   ```
2. Ve a la pestaña **"DSN de sistema"**
3. Verifica que exista un DSN llamado **`EK_ADM43_11`**
   - Si no existe, agrégalo con el driver Sybase ASA apuntando al servidor de Enkontrol
4. Prueba la conexión con:
   - Usuario: `user_read`
   - Contraseña: `lectura`

> Si el nombre del DSN, usuario o contraseña son diferentes en el servidor, edita las primeras líneas de `RefrescarDatos.ps1` y `CapturarSemana.ps1`:
> ```powershell
> param(
>     [string]$DSN      = "EK_ADM43_11",   # ← cambiar si es distinto
>     [string]$Usuario  = "user_read",      # ← cambiar si es distinto
>     [string]$Password = "lectura",        # ← cambiar si es distinto
> ```

---

## Paso 4 — Instalar dependencias Python

Abre PowerShell como **Administrador** y ejecuta:

```powershell
cd C:\DashboardAlmacenes
.\Instalar-Dependencias.ps1
```

Esto instala: `flask`, `pyodbc`, `waitress`

Si da error de ruta Python, ejecuta directamente:
```powershell
C:\Python312\python.exe -m pip install flask pyodbc waitress
```

---

## Paso 5 — Probar el servidor manualmente

Antes de instalar como servicio, prueba que levanta correctamente:

```powershell
cd C:\DashboardAlmacenes
C:\Python312\python.exe app.py
```

Debes ver en consola:
```
==================================================
  Dashboard Almacenes
  http://0.0.0.0:5001
==================================================
```

Abre un navegador en el mismo servidor y entra a:
```
http://localhost:5001
```

Si carga el dashboard → todo correcto. Detén el servidor con `Ctrl+C`.

---

## Paso 6 — Instalar como servicio de Windows (NSSM)

Para que el dashboard inicie automáticamente con el servidor y no dependa de una sesión abierta.

### 6.1 Descargar NSSM

1. Descarga NSSM desde `https://nssm.cc/download`
2. Extrae y copia **`nssm.exe`** (versión 64-bit) a:
   ```
   C:\DashboardAlmacenes\nssm.exe
   ```

### 6.2 Registrar el servicio

Abre PowerShell como **Administrador**:

```powershell
cd C:\DashboardAlmacenes
.\Instalar-Servicio-Windows.ps1
```

El script:
- Registra el servicio `DashboardAlmacenes`
- Lo configura para **inicio automático**
- Redirige los logs a `dashboard_almacenes.log` y `dashboard_almacenes_err.log`
- Inicia el servicio inmediatamente

Verifica el estado:
```powershell
Get-Service DashboardAlmacenes
```

Debe mostrar: `Status: Running`

---

## Paso 7 — Abrir el puerto en el Firewall

Ejecuta en PowerShell como **Administrador**:

```powershell
netsh advfirewall firewall add rule name="Dashboard Almacenes" dir=in action=allow protocol=TCP localport=5001
```

---

## Paso 8 — Verificar acceso desde la red

Desde cualquier equipo en la red, abre el navegador y entra a:

```
http://10.10.5.126:5001
```

Si carga el dashboard → la instalación está completa.

---

## Paso 9 — Primera carga de datos desde Enkontrol

Una vez que el dashboard esté corriendo:

1. Entra a `http://10.10.5.126:5001`
2. Haz clic en **"Actualizar EK"** en la barra superior
3. Espera ~30 segundos mientras consulta Enkontrol
4. Cuando aparezca la fecha junto a "EK:" en la barra → datos listos

---

## Comandos de mantenimiento del servicio

```powershell
# Ver estado
Get-Service DashboardAlmacenes

# Reiniciar
Restart-Service DashboardAlmacenes

# Detener
Stop-Service DashboardAlmacenes

# Iniciar
Start-Service DashboardAlmacenes

# Ver logs en tiempo real
Get-Content C:\DashboardAlmacenes\dashboard_almacenes.log -Wait -Tail 20
```

---

## Respaldo de datos

El único archivo que contiene todos los datos históricos es:

```
C:\DashboardAlmacenes\almacenes.db
```

**Recomendación:** programa una tarea en el servidor para copiar este archivo a una ruta de red cada noche:

```powershell
# Ejemplo de respaldo diario (guardar como BackupDB.ps1 y programar en Tareas)
$fecha    = Get-Date -Format "yyyy-MM-dd"
$destino  = "\\servidor-archivos\respaldos\DashboardAlmacenes\almacenes_$fecha.db"
Copy-Item "C:\DashboardAlmacenes\almacenes.db" $destino -Force
```

---

## Solución de problemas comunes

| Problema | Causa probable | Solución |
|---|---|---|
| La página no carga | Servicio detenido o firewall | Verificar `Get-Service DashboardAlmacenes` y la regla de firewall |
| "Error conectando a Sybase" | DSN incorrecto o driver no instalado | Verificar `odbcad32.exe` (32-bit) y credenciales en `RefrescarDatos.ps1` |
| "Actualizar EK" tarda más de 3 min | Timeout de Enkontrol | Revisar conectividad al servidor Sybase desde el servidor `10.10.5.126` |
| Python no encontrado | Ruta de instalación distinta | Editar `Instalar-Servicio-Windows.ps1` línea `$python = "C:\Python312\python.exe"` |
| Puerto 5001 ocupado | Otro proceso usa el puerto | Cambiar el puerto en `app.py` última línea: `serve(app, host="0.0.0.0", port=5001, ...)` |
