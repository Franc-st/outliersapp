# OUTLIERSAPP deploy

## Cloudflare Pages

Publica esta carpeta como raiz del proyecto en Cloudflare Pages.

Variables de entorno requeridas:

- `AUTH_SECRET`: secreto largo para firmar sesiones. Usa un valor aleatorio de 32+ caracteres.
- `CRON_SECRET`: secreto largo (32+ caracteres) que comparte el Apps Script para lanzar la corrida diaria.

El proyecto tiene dependencias npm (`@anthropic-ai/sdk`). Antes de `npm run deploy` ejecuta `npm install`; si Pages está conectado a Git, Cloudflare las instala solo.

## Google Apps Script

1. Crea un Google Sheet nuevo.
2. Abre Extensiones > Apps Script.
3. Pega el contenido de `apps-script/code.gs`.
4. Despliega como Web App.
5. Configura acceso como "cualquiera" y ejecucion como propietario.
6. Copia la URL `/exec` en la pantalla de Ajustes de la app, en el campo `URL de Sheets / Apps Script`.

Si ya tenías el Apps Script desplegado: pega el `code.gs` nuevo y haz **Implementar > Gestionar implementaciones > Editar > Nueva versión** para que la URL `/exec` sirva el código nuevo.

## Corrida diaria automática

1. En la app, **Ajustes**: guarda la YouTube API Key, la Claude API Key (opcional, para el topical map) y la sección *Corrida diaria* (presupuesto, sectores, filtros). Copia el `USER_ID` que aparece ahí.
2. En el editor de Apps Script: **Configuración del proyecto > Propiedades del script**, añade:
   - `APP_URL`: la URL de la app en Cloudflare (ej. `https://outliersapp.pages.dev`).
   - `CRON_SECRET`: el mismo valor que pusiste en Cloudflare.
   - `USER_ID`: el del paso 1.
3. Ejecuta una vez `installDailyTrigger` desde el editor (acepta los permisos). Queda programado `runDaily` cada día a las 06:00 (zona del proyecto).
4. Para probar ya: baja temporalmente el presupuesto en Ajustes (ej. 300) y ejecuta `runDaily` a mano. Revisa las hojas `queries`, `daily` y la pestaña **Diario** de la app.

Cómo funciona:

- La pestaña **Queries** llena la hoja `queries` desde tres fuentes: topical map generado por Claude por sector, títulos importados (hoja `titles`) y añadidos manuales. Al final de cada corrida, los mejores títulos outlier (hojas `daily` y `results`) vuelven a la cola como queries nuevas (bola de nieve).
- `runDaily` toma las queries activas no ejecutadas hoy, prioriza las nunca ejecutadas y las de mejor tasa de hits, las reparte en round-robin por sector y llama a `/api/cron/run-query` una vez por query (1 página = ~105 unidades) hasta agotar el presupuesto.
- Si se acerca al límite de 6 min de Apps Script, se reprograma sola (`continueDaily`) un minuto después.
- Una query con 3 corridas sin ningún outlier nuevo pasa a estado `done`.
- El consumo se guarda como `cronQuota:<fecha Pacífico>` en la hoja `cache` y la app lo suma al contador de cuota.

## Ajustes de la app

Cada usuario configura desde la interfaz:

- `URL de Sheets / Apps Script`: la URL `/exec` de su propio Web App.
- `YouTube Data API v3 Key`: su propia clave para ejecutar búsquedas.
- `Claude API Key`: opcional, para generar queries con el topical map. Se guarda en el Sheet del usuario (igual que la de YouTube) y el navegador solo ve los últimos 4 caracteres.
- `Prompt de topical map`: variables `{sector}`, `{idioma}`, `{semilla}`, `{n}`.

## Cuentas

Las cuentas se crean desde la app. Cada historial queda guardado con la clave interna `history:<userId>`, por lo que un usuario solo recupera su historial despues de iniciar sesion.
