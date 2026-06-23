# OUTLIERSAPP deploy

## Cloudflare Pages

Publica esta carpeta como raiz del proyecto en Cloudflare Pages.

Variables de entorno requeridas:

- `HISTORY_SHEETS_URL`: URL del Web App de Google Apps Script que viene en `apps-script/code.gs`.
- `AUTH_SECRET`: secreto largo para firmar sesiones. Usa un valor aleatorio de 32+ caracteres.

## Google Apps Script

1. Crea un Google Sheet nuevo.
2. Abre Extensiones > Apps Script.
3. Pega el contenido de `apps-script/code.gs`.
4. Despliega como Web App.
5. Configura acceso como "cualquiera" y ejecucion como propietario.
6. Copia la URL `/exec` en `HISTORY_SHEETS_URL`.

## Cuentas

Las cuentas se crean desde la app. Cada historial queda guardado con la clave interna `history:<userId>`, por lo que un usuario solo recupera su historial despues de iniciar sesion.
