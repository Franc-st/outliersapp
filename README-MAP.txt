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
|       `-- auth/
|           |-- register.js
|           |-- login.js
|           `-- me.js
`-- apps-script/
    `-- code.gs

Requiere variables privadas en Cloudflare:
- AUTH_SECRET
- URL de Sheets / Apps Script: se configura dentro de la app
