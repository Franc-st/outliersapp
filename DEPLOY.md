# OUTLIERSAPP deploy

## Cloudflare Pages

Publica esta carpeta como raiz del proyecto en Cloudflare Pages.

Variables de entorno requeridas:

- `AUTH_SECRET`: secreto largo para firmar sesiones. Usa un valor aleatorio de 32+ caracteres.

## Google Apps Script

1. Crea un Google Sheet nuevo.
2. Abre Extensiones > Apps Script.
3. Pega el contenido de `apps-script/code.gs`.
4. Despliega como Web App.
5. Configura acceso como "cualquiera" y ejecucion como propietario.
6. Copia la URL `/exec` en la pantalla de Ajustes de la app, en el campo `URL de Sheets / Apps Script`.

## Ajustes de la app

Cada usuario configura desde la interfaz:

- `URL de Sheets / Apps Script`: la URL `/exec` de su propio Web App.
- `YouTube Data API v3 Key`: su propia clave para ejecutar búsquedas.

## Cuentas

Las cuentas se crean desde la app. Cada historial queda guardado con la clave interna `history:<userId>`, por lo que un usuario solo recupera su historial despues de iniciar sesion.
