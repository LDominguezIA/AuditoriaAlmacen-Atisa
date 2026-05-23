"""
Configuración de conexión a Sybase/Enkontrol.

OPCION A (default): DSN ODBC con subprocess 32-bit
  - No requiere driver 64-bit
  - Funciona igual que el DashboardPresupuestal existente

OPCION B: DSN ODBC directo (requiere driver 64-bit en el servidor)
  - Cambiar MODO = "direct"
  - Asegurarse de crear el DSN con odbcad32.exe de 64 bits en el servidor
"""

# "subprocess32"  → usa Python 32-bit interno (siempre funciona con Sybase)
# "direct"        → pyodbc normal (requiere DSN 64-bit)
MODO = "subprocess32"

# Cadena de conexión ODBC
DSN_STR = "DSN=EK_ADM43_11;UID=user_read;PWD=lectura"

# Ruta al Python 32-bit en el servidor (ajustar si es diferente)
PYTHON32 = r"C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe"
