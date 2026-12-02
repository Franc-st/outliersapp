# Despliegue de Outliersapp v2 (Cloudflare, plan gratuito)

La app son dos piezas que comparten una base de datos D1:

| Pieza | Qué hace | Config |
|---|---|---|
| **Pages** `outliersapp` | Interfaz (`public/`) + API (`functions/api/`) | `wrangler.toml` |
| **Worker** `outliersapp-cron` | Cada 2 min planifica el día de cada cliente y procesa la cola (búsquedas, radar, populares, líneas base, ideas) | `workers/cron/wrangler.toml` |
| **D1** `outliersapp` | Usuarios, clientes, keys cifradas, outliers, ideas, queries… | `migrations/` |

Ya no hace falta Google Sheets ni Apps Script.

## 1. Crear la base de datos (una vez)

```powershell
npx wrangler login
npx wrangler d1 create outliersapp
```

Copia el `database_id` que imprime y pégalo en **los dos** archivos:
`wrangler.toml` y `workers/cron/wrangler.toml` (sustituye `00000000-0000-0000-0000-000000000000`).

```powershell
npx wrangler d1 migrations apply outliersapp --remote
```

## 2. Secretos

| Secreto | Dónde | Para qué |
|---|---|---|
| `AUTH_SECRET` | Pages (ya existe en v1) | Firma de sesiones. Mantener el mismo valor. |
| `ENC_KEY` | Pages **y** Worker cron (mismo valor) | Cifra las API keys de YouTube y Claude en D1. Si cambia, las keys guardadas dejan de poder leerse y hay que volver a añadirlas. |

Genera un valor largo y aleatorio para `ENC_KEY` y guárdalo en tu gestor de contraseñas:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

```powershell
npx wrangler pages secret put ENC_KEY --project-name outliersapp
```

```powershell
npx wrangler secret put ENC_KEY --config workers/cron/wrangler.toml
```

La variable `HISTORY_SHEETS_URL` de v1 ya no se usa; puedes borrarla después de importar tu cuenta.

## 3. Desplegar

- **Pages**: al hacer push de la rama, Cloudflare crea un *preview* (URL propia). El binding D1 sale de `wrangler.toml`. Valida ahí antes de fusionar a `main`.
- **Worker cron**:

```powershell
npx wrangler deploy --config workers/cron/wrangler.toml
```

## 4. Primer uso

1. En la pantalla de acceso abre “¿Vienes de la versión con Google Sheets?” y pega la URL `/exec` del Apps Script, tu email y tu contraseña. Copia usuario, API key de YouTube, Claude key, prompt de topical map e historial. Después ya puedes apagar el Apps Script.
2. **Configuración** → añade las API keys de YouTube de cada cliente (una por cuenta; se validan al añadirlas), marca los sectores activos, escribe el nicho y elige el modelo de Claude.
3. Importa tus **títulos aprobados** (pegar o CSV con columna `title`/`titulo` y opcional `sector`).
4. **Queries** → genera un topical map por sector o añade queries a mano.
5. **Ideas** → “Planificar hoy ya” para no esperar a la hora configurada; el cron procesa la cola cada 2 minutos y 30 minutos después genera las ideas.
6. **Outliers** → “Experimento” para comparar la fórmula vieja con la nueva sobre videos de tu hoja `results`.

## Plan gratuito: límites y consumo

| Límite gratis | Uso estimado |
|---|---|
| Workers: 100.000 peticiones/día | Cron: 720/día + uso de la interfaz |
| 50 subpeticiones por ejecución | El código se corta en 45 (YouTube + D1 + Claude) |
| 10 ms de CPU por ejecución | Esperar a YouTube/D1/Claude no cuenta. **Revisar** en el panel tras el primer día |
| D1: 5 M filas leídas y 100.000 escritas/día, 5 GB | Unos miles de escrituras por cliente y día |
| 5 Cron Triggers por cuenta | Se usa 1 |

Si el panel de Workers muestra errores de “CPU time limit exceeded”, el siguiente escalón es Workers Paid (5 USD/mes). Antes de pagar se puede bajar el lote por ejecución.

Claude se cobra aparte en tu cuenta de Anthropic (Opus 5.5 por defecto; Haiku 5.5 es mucho más barato y se cambia en Configuración).

## Desarrollo local

```powershell
npm install
```

```powershell
npm run db:local
```

Crea `.dev.vars` (no se sube a git) con `AUTH_SECRET=...` y `ENC_KEY=...`, y luego:

```powershell
npm run dev
```

```powershell
npm test
```

`npm test` incluye una prueba de punta a punta con D1 local y YouTube/Claude simulados (no gasta cuota).
