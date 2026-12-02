Outliersapp v2 — mapa del código

/
|-- wrangler.toml              Pages + binding D1
|-- migrations/0001_init.sql   Esquema D1
|-- public/                    Interfaz (sin build)
|   |-- index.html
|   |-- styles.css
|   |-- _headers               CSP y caché
|   `-- js/
|       |-- app.js             Arranque, sesión, pestañas
|       |-- api.js             Llamadas a /api y estado
|       |-- ui.js              Componentes (tarjeta de outlier, chips, toasts…)
|       |-- quota.js
|       `-- tabs/              ideas, search, outliers (+experimento), queries, radar, history, settings
|-- functions/api/             Endpoints (Pages Functions)
|   |-- auth/{register,login,me}.js
|   |-- admin/import-sheets.js Migración única desde v1
|   |-- workspaces/            Clientes
|   |-- keys.js                Pool de keys de YouTube por cliente
|   |-- user.js                Claude key
|   |-- categories.js          Sectores (categorías YouTube)
|   |-- search.js, related.js  Buscador manual
|   |-- outliers.js, experiment.js
|   |-- ideas/{index,run}.js   Ideas y decisiones
|   |-- approved.js            Títulos aprobados
|   |-- queries/{index,topical}.js
|   |-- channels.js            Radar
|   |-- status.js, run.js      Estado y ejecución manual de la corrida
|   `-- history.js
|-- lib/                       Lógica compartida por Pages y el cron
|   |-- classify.js            Fórmula: línea base, z robusto, 3 clases (funciones puras)
|   |-- engine.js              Descubrimiento y evaluación
|   |-- jobs.js                Planificador diario + cola
|   |-- ideas.js, claude.js    Ideas con Claude
|   |-- youtube.js             Cliente con pool de keys
|   |-- workspace.js, core.js, http.js
|-- workers/cron/              Worker con Cron Trigger (*/2 * * * *)
`-- test/                      node --test (fórmula + punta a punta con D1 local)

Secretos: AUTH_SECRET (Pages), ENC_KEY (Pages y cron). Ver DEPLOY.md.  # pragma: allow-secret
