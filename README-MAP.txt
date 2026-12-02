/
|-- index.html
|-- styles.css
|-- app.js
|-- _headers
|-- package.json
|-- DEPLOY.md
|-- functions/
|   `-- api/
|       |-- _auth.js
|       |-- _youtube.js
|       |-- search.js
|       |-- related.js
|       |-- history.js
|       |-- settings.js
|       |-- categories.js   (sectores = categorias YouTube)
|       |-- queries.js      (cola de queries disparadoras)
|       |-- daily.js        (resultados de la corrida diaria)
|       |-- topicalmap.js   (Claude genera queries por sector)
|       |-- _prompts.js
|       |-- cron/
|       |   `-- run-query.js (llamado por el Apps Script)
|       `-- auth/
|           |-- register.js
|           |-- login.js
|           `-- me.js
`-- apps-script/
    `-- code.gs

Requiere variables privadas en Cloudflare:
- AUTH_SECRET
- CRON_SECRET (corrida diaria)
- URL de Sheets / Apps Script: se configura dentro de la app
